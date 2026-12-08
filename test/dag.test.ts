import { describe, expect, it } from 'vitest';
import { analyze } from '@/lib/analyze';
import { SOURCE_ORDER } from '@/lib/api-types';
import { runCollectorDag, type CollectorNode } from '@/lib/dag';
import { normaliseInput } from '@/lib/domain';
import type { Transport } from '@/lib/transport';

function okInput(domain: string) {
  const input = normaliseInput(domain);
  if (input.kind !== 'ok') throw new Error(`${domain} did not normalise to an analysable input`);
  return input;
}

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('collector DAG scheduling', () => {
  it('does not let a slow RDAP server delay pricing, site, mail, or signup', async () => {
    const settledOrder: string[] = [];

    const transport: Transport = {
      skipMetered: true,
      async fetchText(url) {
        if (url.includes('data.iana.org')) {
          return JSON.stringify({ services: [[['com'], ['https://rdap.example.test/']]] });
        }
        if (url.includes('rdap.example.test')) {
          await delay(120);
          return JSON.stringify({
            events: [{ eventAction: 'registration', eventDate: '2018-01-01T00:00:00Z' }],
          });
        }
        if (url.includes('dns.google') || url.includes('cloudflare-dns')) {
          if (url.includes('type=A&') || url.endsWith('type=A')) {
            return JSON.stringify({
              Status: 0,
              Answer: [{ name: 'fast.com.', type: 1, TTL: 300, data: '93.184.216.34' }],
            });
          }
          return JSON.stringify({ Status: 0, Answer: [] });
        }
        return '{}';
      },
      async probe(url) {
        return {
          status: 200,
          finalUrl: url,
          body: '<html><head><title>Fast</title></head><body><a href="/about">About</a></body></html>',
          headers: new Headers({ 'content-type': 'text/html' }),
        };
      },
      async whois() {
        return '';
      },
    };

    const result = await analyze(okInput('fast.com'), {
      transport,
      onSource: (status) => settledOrder.push(status.source),
    });

    // Under the old 3-wave barrier, site/mail/pricing/signup all waited for RDAP to finish.
    const rdapAt = settledOrder.indexOf('rdap');
    expect(settledOrder.indexOf('pricing')).toBeLessThan(rdapAt);
    expect(settledOrder.indexOf('dns')).toBeLessThan(rdapAt);
    expect(settledOrder.indexOf('site')).toBeLessThan(rdapAt);
    expect(settledOrder.indexOf('mail')).toBeLessThan(rdapAt);
    expect(settledOrder.indexOf('signup')).toBeLessThan(rdapAt);
    // `whois` still waits for `rdap` because it depends on RDAP's outcome.
    expect(settledOrder.indexOf('whois')).toBeGreaterThan(rdapAt);

    // Canonical source order is preserved in `facts.sources` regardless of completion timing.
    expect(result.facts.sources.map((s) => s.source)).toEqual(SOURCE_ORDER);
  });

  it('runs signup immediately after dns without waiting for a slow site probe', async () => {
    const settledOrder: string[] = [];

    const transport: Transport = {
      skipMetered: true,
      async fetchText(url) {
        if (url.includes('data.iana.org')) {
          return JSON.stringify({ services: [[['com'], ['https://rdap.example.test/']]] });
        }
        if (url.includes('rdap.example.test')) {
          return JSON.stringify({ events: [] });
        }
        if (url.includes('type=MX')) {
          return JSON.stringify({
            Status: 0,
            Answer: [{ name: 'shop.com.', type: 15, TTL: 300, data: '10 aspmx.l.google.com.' }],
          });
        }
        if (url.includes('type=A')) {
          return JSON.stringify({
            Status: 0,
            Answer: [{ name: 'shop.com.', type: 1, TTL: 300, data: '93.184.216.34' }],
          });
        }
        if (url.includes('type=TXT')) {
          return JSON.stringify({
            Status: 0,
            Answer: [
              {
                name: 'shop.com.',
                type: 16,
                TTL: 300,
                data: '"v=spf1 include:_spf.google.com -all"',
              },
            ],
          });
        }
        return JSON.stringify({ Status: 0, Answer: [] });
      },
      async probe(url) {
        await delay(120);
        return {
          status: 200,
          finalUrl: url,
          body: '<html><head><title>Slow Site</title></head><body>ok</body></html>',
          headers: new Headers({ 'content-type': 'text/html' }),
        };
      },
      async whois() {
        return '';
      },
    };

    const result = await analyze(okInput('shop.com'), {
      transport,
      onSource: (status) => settledOrder.push(status.source),
    });

    expect(settledOrder.indexOf('signup')).toBeLessThan(settledOrder.indexOf('site'));
    expect(result.facts.signup?.class).toBe('paid_tenant');
    expect(result.facts.signup?.provider).toBe('Google Workspace');
  });

  it('rejects cyclic dependency declarations immediately', async () => {
    const cyclic: CollectorNode[] = [
      { source: 'dns', dependsOn: ['mail'], run: async () => ({ facts: {} }) },
      { source: 'mail', dependsOn: ['dns'], run: async () => ({ facts: {} }) },
    ];

    await expect(runCollectorDag(cyclic, { order: ['dns', 'mail'] })).rejects.toThrow(/Cycle/);
  });

  it('rejects unknown dependency references', async () => {
    const broken: CollectorNode[] = [
      { source: 'whois', dependsOn: ['rdap'], run: async () => ({ facts: {} }) },
    ];

    await expect(runCollectorDag(broken, { order: ['whois'] })).rejects.toThrow(
      /unknown dependency/,
    );
  });
});
