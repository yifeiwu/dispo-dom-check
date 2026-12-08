import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { analyze } from '@/lib/analyze';
import { normaliseInput } from '@/lib/domain';
import { BlockedHostError } from '@/lib/errors';
import { fetchText, probe } from '@/lib/fetch';
import { createSafeLookup, isPublicIp, refusalReasonForIp } from '@/lib/ip-safety';
import { createInMemoryRateLimiter } from '@/lib/rate-limit';
import {
  createRecordingTransport,
  createReplayTransport,
  type Transport,
} from '@/lib/transport';

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

describe('IP safety classification', () => {
  it.each([
    '0.0.0.0',
    '10.0.0.1',
    '100.64.0.1',
    '127.0.0.1',
    '127.255.255.254',
    '169.254.169.254',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.1.1',
    '198.18.0.1',
    '224.0.0.1',
    '240.0.0.1',
    '255.255.255.255',
    '::',
    '::1',
    'fe80::1',
    'fc00::1',
    'fd12:3456:789a::1',
    'ff02::1',
    '::ffff:127.0.0.1',
    '::ffff:169.254.169.254',
    '::ffff:10.0.0.5',
    '64:ff9b::169.254.169.254',
    '2002:7f00:0001::1',
    '2001:db8::1',
  ])('refuses non-public address %s', (ip) => {
    expect(isPublicIp(ip)).toBe(false);
    expect(refusalReasonForIp(ip)).toMatch(/Refused to connect/);
  });

  it.each(['1.1.1.1', '8.8.8.8', '93.184.216.34', '2606:4700:4700::1111', '::ffff:1.1.1.1'])(
    'allows globally routable public address %s',
    (ip) => {
      expect(isPublicIp(ip)).toBe(true);
      expect(refusalReasonForIp(ip)).toBeNull();
    },
  );
});

describe('DNS-pinned SSRF protection', () => {
  it('refuses a hostname resolving to a private or link-local IP before any socket connects', async () => {
    const lookup = createSafeLookup(async () => [{ address: '169.254.169.254', family: 4 }]);

    await expect(
      fetchText('https://rebind.example.com/secret', { lookup, timeoutMs: 2_000 }),
    ).rejects.toBeInstanceOf(BlockedHostError);
  });

  it('refuses when a hostname mixes one public IP and one private IP', async () => {
    const lookup = createSafeLookup(async () => [
      { address: '93.184.216.34', family: 4 },
      { address: '10.0.0.42', family: 4 },
    ]);

    await expect(
      probe('http://split.example.com/', { lookup, timeoutMs: 2_000 }),
    ).rejects.toBeInstanceOf(BlockedHostError);
  });

  it('refuses a redirect whose public target resolves to loopback and never dials the internal server', async () => {
    let internalHits = 0;
    const internalServer = http.createServer((_req, res) => {
      internalHits += 1;
      res.writeHead(200);
      res.end('INTERNAL SECRET');
    });

    const redirectServer = http.createServer((_req, res) => {
      const internalPort = (internalServer.address() as AddressInfo).port;
      res.writeHead(302, { location: `http://internal-target.example.com:${internalPort}/meta` });
      res.end();
    });

    await new Promise<void>((resolve) => internalServer.listen(0, '127.0.0.1', resolve));
    await new Promise<void>((resolve) => redirectServer.listen(0, '127.0.0.1', resolve));

    try {
      const redirectPort = (redirectServer.address() as AddressInfo).port;

      // First hop (`public.example.com`) resolves to our local test redirector; we bypass the IP check
      // ONLY for that host by letting `safeLookup` guard the second hop (`internal-target.example.com`).
      const guardedSecondHop = createSafeLookup(async () => [{ address: '127.0.0.1', family: 4 }]);
      const testLookup: typeof guardedSecondHop = (hostname, options, cb) => {
        if (hostname === 'public.example.com') {
          if (typeof options === 'object' && options?.all) {
            cb(null, [{ address: '127.0.0.1', family: 4 }]);
          } else {
            cb(null, '127.0.0.1', 4);
          }
          return;
        }
        guardedSecondHop(hostname, options, cb);
      };

      const result = await probe(`http://public.example.com:${redirectPort}/`, {
        redirect: 'follow',
        lookup: testLookup,
        timeoutMs: 2_000,
      });

      expect(result.status).toBe(302);
      expect(result.finalUrl).toBe(`http://public.example.com:${redirectPort}/`);
      expect(result.body).toBe('');
      expect(internalHits).toBe(0);
    } finally {
      await new Promise<void>((resolve) => redirectServer.close(() => resolve()));
      await new Promise<void>((resolve) => internalServer.close(() => resolve()));
    }
  });
});

describe('explicit Transport injection and recording/replay', () => {
  const asOk = (domain: string) => {
    const input = normaliseInput(domain);
    if (input.kind !== 'ok') throw new Error(`unexpected ${input.kind}`);
    return input;
  };

  it('drives analyze() end-to-end without touching globalThis.fetch and round-trips recording/replay', async () => {
    globalThis.fetch = vi.fn(() => {
      throw new Error('globalThis.fetch must not be called when an explicit transport is injected');
    }) as unknown as typeof fetch;

    const fakeUpstream: Transport = {
      async fetchText(url) {
        if (url.includes('data.iana.org')) {
          return JSON.stringify({ services: [[['com'], ['https://rdap.example.test/']]] });
        }
        if (url.includes('rdap.example.test')) {
          return JSON.stringify({
            events: [{ eventAction: 'registration', eventDate: '2016-04-01T00:00:00Z' }],
            status: ['client transfer prohibited'],
          });
        }
        if (url.includes('type=A')) {
          return JSON.stringify({
            Status: 0,
            Answer: [{ name: 'acme.com.', type: 1, TTL: 300, data: '93.184.216.34' }],
          });
        }
        return JSON.stringify({ Status: 0, Answer: [] });
      },
      async probe(url) {
        return {
          status: 200,
          finalUrl: url,
          body: `<html><head><title>Acme</title></head><body><a href="/about">About</a>${'content '.repeat(120)}</body></html>`,
          headers: new Headers({ 'content-type': 'text/html' }),
        };
      },
      async whois() {
        return '';
      },
    };

    const recorder = createRecordingTransport(fakeUpstream);
    const live = await analyze(asOk('acme.com'), {
      transport: recorder.transport,
      analysedAt: '2026-08-01T00:00:00Z',
    });

    expect(live.facts.sources.find((s) => s.source === 'checkmail')?.status).toBe('skipped');
    expect(recorder.exchanges.length).toBeGreaterThan(0);

    const replay = createReplayTransport([recorder.toTranscript()]);
    const replayed = await analyze(asOk('acme.com'), {
      transport: replay.transport,
      analysedAt: '2026-08-01T00:00:00Z',
    });

    expect(replay.misses).toEqual([]);
    expect(replayed.score.legitimacy).toBe(live.score.legitimacy);
    expect(replayed.score.axes).toEqual(live.score.axes);
    expect(replayed.score.verdict).toBe(live.score.verdict);
  });
});

describe('pluggable rate limiter', () => {
  it('enforces sliding-window limits per client key', () => {
    const limiter = createInMemoryRateLimiter({ windowMs: 60_000, maxRequests: 2 });
    expect(limiter.check('client-a')).toMatchObject({ limited: false });
    expect(limiter.check('client-a')).toMatchObject({ limited: false });
    expect(limiter.check('client-a')).toMatchObject({ limited: true });
    expect(limiter.check('client-b')).toMatchObject({ limited: false });
  });
});
