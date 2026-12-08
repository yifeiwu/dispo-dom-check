import { AsyncLocalStorage } from 'node:async_hooks';
import type { Exchange, Transcript } from './record';
import {
  TranscriptMissError,
  exchangeKey,
  reviveRecordedError,
  toRecordedError,
} from './record';

/**
 * Explicit transport abstraction for every outbound call an analysis makes.
 *
 * Passing a `Transport` into `analyze(input, { transport })` replaces implicit global monkey-patching
 * of `globalThis.fetch` and module-scoped `AsyncLocalStorage` recording hooks with a single explicit
 * boundary: live SSRF-pinned sockets, recording, offline replay, or unit-test doubles all implement
 * the exact same three-method interface (`fetchText`, `probe`, `whois`).
 */

export type TransportFetchOptions = {
  timeoutMs?: number;
  headers?: Record<string, string>;
  redirect?: RequestRedirect;
  maxBytes?: number;
  method?: string;
  body?: string;
};

export type TransportProbeResult = {
  status: number;
  finalUrl: string;
  body: string;
  headers: Headers;
};

export type Transport = {
  fetchText(url: string, options?: TransportFetchOptions): Promise<string>;
  probe(url: string, options?: TransportFetchOptions): Promise<TransportProbeResult>;
  whois(server: string, term: string, timeoutMs: number): Promise<string>;
  /**
   * When true, metered third-party sources (Check-Mail) are skipped by construction, matching the
   * guarantee that recorded or replayed calibration runs never spend monthly API quota.
   */
  skipMetered?: boolean;
};

const TRANSPORT_KEY = Symbol.for('domain-legitimacy-scorer.active-transport');
const globals = globalThis as unknown as Record<
  symbol,
  AsyncLocalStorage<Transport | undefined> | undefined
>;
const transportStorage: AsyncLocalStorage<Transport | undefined> = (globals[TRANSPORT_KEY] ??=
  new AsyncLocalStorage<Transport | undefined>());

export function activeTransport(): Transport | undefined {
  return transportStorage.getStore();
}

export function withTransport<T>(transport: Transport | undefined, fn: () => Promise<T>): Promise<T> {
  return transportStorage.run(transport, fn);
}

function descriptorFor(
  call: 'fetchText' | 'probe',
  url: string,
  options: TransportFetchOptions = {},
) {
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
 * Wraps any `Transport` so every call is recorded into an explicit transcript without relying on
 * ambient recording globals.
 */
export function createRecordingTransport(inner: Transport): {
  transport: Transport;
  exchanges: Exchange[];
  toTranscript: () => Transcript;
} {
  const exchanges: Exchange[] = [];

  const transport: Transport = {
    skipMetered: true,
    async fetchText(url, options) {
      const descriptor = descriptorFor('fetchText', url, options);
      const startedAt = Date.now();
      try {
        const body = await inner.fetchText(url, options);
        exchanges.push({ ...descriptor, elapsedMs: Date.now() - startedAt, body });
        return body;
      } catch (error) {
        exchanges.push({
          ...descriptor,
          elapsedMs: Date.now() - startedAt,
          error: toRecordedError(error),
        });
        throw error;
      }
    },
    async probe(url, options) {
      const descriptor = descriptorFor('probe', url, options);
      const startedAt = Date.now();
      try {
        const result = await inner.probe(url, options);
        exchanges.push({
          ...descriptor,
          elapsedMs: Date.now() - startedAt,
          status: result.status,
          finalUrl: result.finalUrl,
          body: result.body,
          headers: Object.fromEntries(result.headers),
        });
        return result;
      } catch (error) {
        exchanges.push({
          ...descriptor,
          elapsedMs: Date.now() - startedAt,
          error: toRecordedError(error),
        });
        throw error;
      }
    },
    async whois(server, term, timeoutMs) {
      const descriptor = { call: 'whois' as const, url: `whois://${server}/${term}` };
      const startedAt = Date.now();
      try {
        const body = await inner.whois(server, term, timeoutMs);
        exchanges.push({ ...descriptor, elapsedMs: Date.now() - startedAt, body });
        return body;
      } catch (error) {
        exchanges.push({
          ...descriptor,
          elapsedMs: Date.now() - startedAt,
          error: toRecordedError(error),
        });
        throw error;
      }
    },
  };

  return {
    transport,
    exchanges,
    toTranscript: () => ({ recordedAt: new Date().toISOString(), exchanges: [...exchanges] }),
  };
}

/**
 * Replays stored transcripts through the `Transport` interface with zero network access and zero
 * ambient global state.
 */
export function createReplayTransport(
  transcripts: readonly (Transcript | null | undefined)[],
): {
  transport: Transport;
  misses: string[];
} {
  const byKey = new Map<string, Exchange[]>();
  for (const transcript of transcripts) {
    for (const exchange of transcript?.exchanges ?? []) {
      const key = exchangeKey(exchange);
      const existing = byKey.get(key);
      if (existing) existing.push(exchange);
      else byKey.set(key, [exchange]);
    }
  }

  const cursor = new Map<string, number>();
  const misses: string[] = [];

  function nextExchange(descriptor: Parameters<typeof exchangeKey>[0]): Exchange {
    const key = exchangeKey(descriptor);
    const recorded = byKey.get(key);
    if (!recorded || recorded.length === 0) {
      misses.push(key);
      throw new TranscriptMissError(descriptor.url);
    }
    const index = cursor.get(key) ?? 0;
    cursor.set(key, index + 1);
    const exchange = recorded[Math.min(index, recorded.length - 1)];
    if (exchange.error) throw reviveRecordedError(exchange.error, descriptor.url);
    return exchange;
  }

  const transport: Transport = {
    skipMetered: true,
    async fetchText(url, options) {
      const exchange = nextExchange(descriptorFor('fetchText', url, options));
      return exchange.body ?? '';
    },
    async probe(url, options) {
      const exchange = nextExchange(descriptorFor('probe', url, options));
      return {
        status: exchange.status ?? 0,
        finalUrl: exchange.finalUrl ?? url,
        body: exchange.body ?? '',
        headers: new Headers(exchange.headers ?? {}),
      };
    },
    async whois(server, term) {
      const exchange = nextExchange({ call: 'whois', url: `whois://${server}/${term}` });
      return exchange.body ?? '';
    },
  };

  return { transport, misses };
}
