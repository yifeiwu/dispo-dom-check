import http from 'node:http';
import https from 'node:https';
import type { IncomingMessage } from 'node:http';
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';
import type { Readable } from 'node:stream';
import { BUDGET, USER_AGENT } from './budget';
import { BlockedHostError, TimeoutError } from './errors';
import { safeLookup, type SafeLookupFn } from './ip-safety';

/**
 * SSRF-hardened HTTP/HTTPS requester built on Node's core `http` and `https` modules.
 *
 * Every outbound socket passes through `safeLookup`, which resolves DNS once, rejects any non-public
 * IPv4/IPv6 address (including IPv4-mapped IPv6, NAT64, link-local, loopback and RFC 1918 space), and
 * pins the validated address onto the socket so DNS rebinding cannot redirect a validated hostname
 * onto an internal address.
 *
 * Redirects are never followed here — `lib/fetch.ts` owns the hop loop so every hop receives both the
 * hostname guard and the resolved-IP guard under a single shared deadline.
 */

export type PinnedHttpOptions = {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
  maxBytes?: number;
  signal: AbortSignal;
  lookup?: SafeLookupFn;
};

export type PinnedHttpResponse = {
  status: number;
  ok: boolean;
  headers: Headers;
  /** Reads the body up to `maxBytes` (decompressed if `content-encoding` is set), then closes the stream. */
  readBody: (maxBytes?: number) => Promise<string>;
  /** Discards the body and closes the socket immediately, used between redirect hops. */
  discard: () => void;
};

function toWebHeaders(raw: http.IncomingHttpHeaders): Headers {
  const headers = new Headers();
  for (const [key, value] of Object.entries(raw)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      for (const item of value) headers.append(key, item);
    } else {
      headers.set(key, value);
    }
  }
  return headers;
}

function decodeStream(res: IncomingMessage): Readable {
  const encoding = res.headers['content-encoding']?.toLowerCase().trim();
  if (encoding === 'gzip' || encoding === 'x-gzip') {
    const gunzip = createGunzip();
    res.pipe(gunzip);
    return gunzip;
  }
  if (encoding === 'deflate') {
    const inflate = createInflate();
    res.pipe(inflate);
    return inflate;
  }
  if (encoding === 'br') {
    const brotli = createBrotliDecompress();
    res.pipe(brotli);
    return brotli;
  }
  return res;
}

/**
 * Reads a Node stream up to `maxBytes`, aborting immediately if the budget or signal trips.
 *
 * Capping after decompression stops a small gzipped body from expanding past `maxBodyBytes` in memory.
 */
function readStreamCapped(
  res: IncomingMessage,
  maxBytes: number,
  signal: AbortSignal,
  timeoutMs: number,
): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const stream = decodeStream(res);
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;

    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', onAbort);
      if (stream !== res) stream.destroy();
      res.destroy();
      if (err) reject(err);
      else resolve(Buffer.concat(chunks).toString('utf8'));
    };

    const onAbort = () => finish(new TimeoutError(timeoutMs));
    if (signal.aborted) {
      finish(new TimeoutError(timeoutMs));
      return;
    }
    signal.addEventListener('abort', onAbort, { once: true });

    stream.on('data', (chunk: Buffer | string) => {
      const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
      const remaining = maxBytes - total;
      if (remaining <= 0) {
        finish();
        return;
      }
      if (buf.byteLength > remaining) {
        chunks.push(buf.subarray(0, remaining));
        total += remaining;
        finish();
        return;
      }
      chunks.push(buf);
      total += buf.byteLength;
    });

    stream.on('end', () => finish());
    stream.on('error', (err) => finish(err));
    if (stream !== res) {
      res.on('error', (err) => finish(err));
    }
  });
}

export function pinnedHttpRequest(
  url: string,
  options: PinnedHttpOptions,
): Promise<PinnedHttpResponse> {
  const timeoutMs = options.timeoutMs ?? BUDGET.perSourceMs;
  const maxBytes = options.maxBytes ?? BUDGET.maxBodyBytes;
  const target = new URL(url);
  const isHttps = target.protocol === 'https:';
  const lookup = options.lookup ?? safeLookup;

  return new Promise<PinnedHttpResponse>((resolve, reject) => {
    if (options.signal.aborted) {
      reject(new TimeoutError(timeoutMs));
      return;
    }

    const headers: Record<string, string> = {
      'user-agent': USER_AGENT,
      'accept-encoding': 'gzip, deflate, br',
      ...options.headers,
    };
    if (options.body !== undefined && !('content-length' in headers)) {
      headers['content-length'] = String(Buffer.byteLength(options.body, 'utf8'));
    }

    const requestOptions: https.RequestOptions = {
      protocol: target.protocol,
      hostname: target.hostname,
      port: target.port || undefined,
      path: `${target.pathname}${target.search}`,
      method: options.method ?? 'GET',
      headers,
      lookup: lookup as unknown as http.RequestOptions['lookup'],
      ...(isHttps ? { servername: target.hostname } : {}),
    };

    const req = (isHttps ? https : http).request(requestOptions);

    let settled = false;
    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      options.signal.removeEventListener('abort', onAbort);
      req.destroy();
      reject(error);
    };

    const onAbort = () => fail(new TimeoutError(timeoutMs));
    options.signal.addEventListener('abort', onAbort, { once: true });

    req.on('error', (error) => {
      if (error instanceof BlockedHostError) {
        fail(error);
        return;
      }
      if (options.signal.aborted) {
        fail(new TimeoutError(timeoutMs));
        return;
      }
      fail(error);
    });

    req.on('response', (res) => {
      if (settled) {
        res.destroy();
        return;
      }
      settled = true;
      options.signal.removeEventListener('abort', onAbort);

      const status = res.statusCode ?? 0;
      const webHeaders = toWebHeaders(res.headers);
      let consumed = false;

      resolve({
        status,
        ok: status >= 200 && status < 300,
        headers: webHeaders,
        readBody: (limit = maxBytes) => {
          consumed = true;
          return readStreamCapped(res, limit, options.signal, timeoutMs);
        },
        discard: () => {
          if (!consumed) {
            consumed = true;
            res.resume();
            res.destroy();
          }
        },
      });
    });

    if (options.body !== undefined) {
      req.write(options.body);
    }
    req.end();
  });
}
