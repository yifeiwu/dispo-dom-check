import { BUDGET, USER_AGENT } from './budget';
import { BlockedHostError, HttpError, RateLimitedError, TimeoutError } from './errors';
import { isIpLiteral, isReservedName } from './domain-syntax';
import { currentDeadline } from './deadline';
import { capture } from './record';
import { pinnedHttpRequest, type PinnedHttpResponse } from './pinned-http';
import { safeLookup, type SafeLookupFn } from './ip-safety';
import { activeTransport } from './transport';

/**
 * Every outbound HTTP request goes through here so that timeouts, body caps, redirect handling, SSRF
 * protection, the User-Agent and 429 handling are uniform.
 *
 * On live requests, outbound sockets pass through `pinnedHttpRequest` + `safeLookup`, which validates
 * every resolved IPv4/IPv6 address before connecting and pins the validated IP onto the socket —
 * closing both private-IP resolution and DNS rebinding. When an explicit `Transport` is active (via
 * `analyze(input, { transport })`), requests route directly to it; when `globalThis.fetch` has been
 * stubbed in unit tests, requests use the stub so existing network doubles work seamlessly.
 */

export type FetchOptions = {
  timeoutMs?: number;
  headers?: Record<string, string>;
  /** Follow redirects. The site probe wants this; API calls generally do not. */
  redirect?: RequestRedirect;
  maxBytes?: number;
  /** Defaults to GET. Only the Check-Mail collector sends anything else. */
  method?: string;
  /** Request body, sent verbatim. The caller supplies its own `content-type`. */
  body?: string;
  /** Optional custom lookup hook for SSRF-pinned requests (defaults to `safeLookup`). */
  lookup?: SafeLookupFn;
};

/** Captured at module load so live traffic uses SSRF-pinned sockets while test stubs keep working. */
const NATIVE_FETCH = globalThis.fetch;

/** Retry once on a 429 that advertises a short `Retry-After`, otherwise degrade immediately. */
const MAX_RETRY_AFTER_MS = 1_500;

function jitter(ms: number): number {
  return ms + Math.random() * 250;
}

function parseRetryAfter(header: string | null): number | undefined {
  if (!header) return undefined;
  const seconds = Number(header);
  if (Number.isFinite(seconds)) return seconds * 1000;
  const date = Date.parse(header);
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : undefined;
}

async function readWebCapped(response: Response, maxBytes: number): Promise<string> {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const chunks: string[] = [];
  let total = 0;

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        chunks.push(decoder.decode(value.slice(0, Math.max(0, maxBytes - (total - value.byteLength)))));
        break;
      }
      chunks.push(decoder.decode(value, { stream: true }));
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }

  return chunks.join('');
}

/** One request, with no redirect handling of its own. */
async function once(
  url: string,
  options: FetchOptions,
  redirect: RequestRedirect,
  signal: AbortSignal,
): Promise<PinnedHttpResponse> {
  const timeoutMs = options.timeoutMs ?? BUDGET.perSourceMs;

  // Use SSRF-pinned Node HTTP/HTTPS on live traffic (or whenever a caller explicitly injects a lookup
  // hook). Fall back to `globalThis.fetch` only when tests have stubbed `globalThis.fetch` directly.
  const usePinned = Boolean(options.lookup) || globalThis.fetch === NATIVE_FETCH;

  if (usePinned) {
    return pinnedHttpRequest(url, {
      method: options.method,
      headers: options.headers,
      body: options.body,
      timeoutMs,
      maxBytes: options.maxBytes,
      signal,
      lookup: options.lookup ?? safeLookup,
    });
  }

  try {
    const response = await globalThis.fetch(url, {
      signal,
      redirect,
      method: options.method,
      body: options.body,
      headers: { 'user-agent': USER_AGENT, ...options.headers },
    });
    return {
      status: response.status,
      ok: response.ok,
      headers: response.headers,
      readBody: (limit = options.maxBytes ?? BUDGET.maxBodyBytes) => readWebCapped(response, limit),
      discard: () => {
        void response.body?.cancel().catch(() => undefined);
      },
    };
  } catch (error) {
    // An abort raises a `DOMException`, which would otherwise be classified as a generic failure and
    // reported to the user as the source being broken rather than slow. The distinction matters: one is
    // worth retrying and the other is not.
    if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
      throw new TimeoutError(timeoutMs);
    }
    throw error;
  }
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/**
 * The request's own deadline, and the analysis-wide one where there is one.
 *
 * Both have to be able to end a request, and they answer different questions. The per-source timeout is
 * what reports a slow source as slow; the analysis deadline is what stops a source still working after
 * the analysis has stopped waiting for it. Composed rather than chosen between, because the shorter of
 * the two is not knowable in advance: a source started early is bounded by its own deadline, and one
 * started late by what is left of the analysis.
 */
function boundedByAnalysis(own: AbortSignal): AbortSignal {
  const analysis = currentDeadline();
  return analysis ? AbortSignal.any([own, analysis]) : own;
}

/**
 * Why this URL will not be requested based on syntax alone, or `null` if it passes string validation.
 *
 * Resolved IP addresses are checked separately inside `safeLookup` at socket-connect time so public
 * hostnames resolving to private, loopback or link-local addresses are also refused.
 */
function refusalReason(target: URL): string | null {
  if (target.protocol !== 'https:' && target.protocol !== 'http:') {
    return `Refused to request a ${target.protocol} URL: only http and https are fetched`;
  }
  const host = target.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase();
  if (isIpLiteral(host)) return `Refused to request ${host}: an address literal is not a public host`;
  if (isReservedName(host)) return `Refused to request ${host}: a reserved name is not a public host`;
  return null;
}

/**
 * One request and its redirect chain, followed under our own rules rather than the runtime's.
 *
 * Every hop receives both `refusalReason` (string/scheme check) and `safeLookup` (resolved-IP check),
 * all under one shared `AbortSignal`. A refused or over-long hop returns the last response reached
 * (the redirect itself), while a refused initial URL throws `BlockedHostError`.
 */
async function request(
  url: string,
  options: FetchOptions,
): Promise<{ response: PinnedHttpResponse; finalUrl: string }> {
  const mode = options.redirect ?? 'follow';
  const signal = boundedByAnalysis(AbortSignal.timeout(options.timeoutMs ?? BUDGET.perSourceMs));

  let target: URL;
  try {
    target = new URL(url);
  } catch {
    throw new BlockedHostError(`Refused to request ${url}: not a valid URL`);
  }
  const refusal = refusalReason(target);
  if (refusal) throw new BlockedHostError(refusal);

  if (mode !== 'follow') {
    return { response: await once(url, options, mode, signal), finalUrl: url };
  }

  let current = url;
  let response = await once(current, options, 'manual', signal);

  for (let hop = 0; hop < BUDGET.maxRedirects; hop += 1) {
    const location = response.headers.get('location');
    if (!REDIRECT_STATUSES.has(response.status) || !location) break;

    let next: URL;
    try {
      next = new URL(location, current);
    } catch {
      break;
    }
    if (refusalReason(next)) break;

    // Discard the redirect response body so the previous connection does not stay open, while keeping
    // its status and headers in case the next hop resolves to a blocked IP and must be refused.
    const previousStatus = response.status;
    const previousOk = response.ok;
    const previousHeaders = response.headers;
    response.discard();

    const nextUrl = next.toString();
    try {
      response = await once(nextUrl, options, 'manual', signal);
      current = nextUrl;
    } catch (error) {
      if (error instanceof BlockedHostError) {
        return {
          response: {
            status: previousStatus,
            ok: previousOk,
            headers: previousHeaders,
            readBody: async () => '',
            discard: () => {},
          },
          finalUrl: current,
        };
      }
      throw error;
    }
  }

  return { response, finalUrl: current };
}

/**
 * The request properties that can change the response, and so have to identify it on replay.
 *
 * `method` and `requestBody` are here because the Check-Mail collector sends every domain to one
 * URL and distinguishes them only by the form body.
 */
function descriptorFor(call: 'fetchText' | 'probe', url: string, options: FetchOptions) {
  const headers = Object.fromEntries(
    Object.entries(options.headers ?? {}).map(([name, value]) => [name.toLowerCase(), value]),
  );
  return {
    call,
    url,
    accept: headers.accept,
    redirect: options.redirect,
    method: options.method,
    requestBody: options.body,
  } as const;
}

/**
 * Fetches text, throwing typed errors that `runCollector` knows how to classify.
 * A 429 or 403 becomes `RateLimitedError`; any other non-2xx becomes `HttpError`.
 */
export async function fetchText(url: string, options: FetchOptions = {}): Promise<string> {
  const injected = activeTransport();
  if (injected) return injected.fetchText(url, options);

  return capture(
    descriptorFor('fetchText', url, options),
    { encode: (body) => ({ body }), decode: (exchange) => exchange.body ?? '' },
    async () => {
      let { response } = await request(url, options);

      if (response.status === 429) {
        const retryAfter = parseRetryAfter(response.headers.get('retry-after'));
        response.discard();
        if (retryAfter !== undefined && retryAfter <= MAX_RETRY_AFTER_MS) {
          await new Promise((resolve) => setTimeout(resolve, jitter(retryAfter)));
          ({ response } = await request(url, options));
        }
        if (response.status === 429) {
          response.discard();
          throw new RateLimitedError(`Rate limited by ${new URL(url).host}`, retryAfter);
        }
      }

      if (!response.ok) {
        response.discard();
        throw new HttpError(response.status, url);
      }

      return response.readBody(options.maxBytes ?? BUDGET.maxBodyBytes);
    },
  );
}

export async function fetchJson<T>(url: string, options: FetchOptions = {}): Promise<T> {
  const body = await fetchText(url, {
    ...options,
    headers: { accept: 'application/json', ...options.headers },
  });
  return JSON.parse(body) as T;
}

/**
 * Result of a probe where a non-2xx response is information rather than failure: the site collector
 * needs to distinguish a 404 from a connection refusal, and a soft 404 from a real page.
 */
export type ProbeResult = {
  status: number;
  finalUrl: string;
  body: string;
  headers: Headers;
};

export async function probe(url: string, options: FetchOptions = {}): Promise<ProbeResult> {
  const injected = activeTransport();
  if (injected) return injected.probe(url, options);

  return capture(
    descriptorFor('probe', url, options),
    {
      encode: (result) => ({
        status: result.status,
        finalUrl: result.finalUrl,
        body: result.body,
        headers: Object.fromEntries(result.headers),
      }),
      decode: (exchange) => ({
        status: exchange.status ?? 0,
        finalUrl: exchange.finalUrl ?? url,
        body: exchange.body ?? '',
        headers: new Headers(exchange.headers ?? {}),
      }),
    },
    async () => {
      const { response, finalUrl } = await request(url, options);
      return {
        status: response.status,
        finalUrl,
        body: await response.readBody(options.maxBytes ?? BUDGET.maxBodyBytes),
        headers: response.headers,
      };
    },
  );
}
