import { describe, expect, it } from 'vitest';
import { GET, POST } from '@/app/api/analyze/route';
import { score } from '@/lib/scoring/score';
import { HEURISTICS, SIGNAL_BY_ID, SIGNAL_SOURCES, SIGNALS } from '@/lib/scoring/signals';
import { OBSERVATIONS } from '@/lib/scoring/observations';
import { POLICIES } from '@/lib/scoring/policies';
import { DEFAULT_CONFIG } from '@/lib/scoring/weights';
import {
  establishedSmallBusiness,
  farmProfileDomain,
  forwarderDomain,
  modestNewBusiness,
  nothingObserved,
  tempMailDomain,
  zohoMailDomain,
} from './fixtures';

describe('unified heuristic registry', () => {
  it('combines all scored signals and observations with unique ids', () => {
    expect(HEURISTICS.length).toBe(SIGNALS.length + OBSERVATIONS.length);
    const ids = HEURISTICS.map((entry) => entry.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('derives SIGNAL_SOURCES directly from each signal definition', () => {
    for (const signal of SIGNALS) {
      expect(SIGNAL_SOURCES[signal.id]).toEqual(signal.sources);
      expect(SIGNAL_BY_ID.get(signal.id)).toBe(signal);
    }
  });

  it('marks dispositive disposable signals directly on the registry entries', () => {
    const dispositives = SIGNALS.filter((signal) => signal.dispositiveDisposable).map((s) => s.id);
    expect(dispositives.sort()).toEqual([
      'signup.disposable_declared',
      'signup.disposable_token',
      'signup.temp_mail',
      'signup.temp_mail_endpoint',
    ]);
  });
});

describe('two-axis scoring (establishment vs disposability)', () => {
  it('separates an established throwaway-mail provider from a brand-new startup', () => {
    const agedTempMail = establishedSmallBusiness();
    agedTempMail.site = {
      ...agedTempMail.site!,
      title: 'Temp Mail',
      declaredDisposable: 'temp mail',
    };

    const providerResult = score(agedTempMail);
    const startupResult = score(modestNewBusiness());

    // The temp-mail provider really is an established operation, AND conclusively disposable.
    expect(providerResult.axes.establishment).toBeGreaterThanOrEqual(75);
    expect(providerResult.axes.disposability).toBe(100);
    expect(providerResult.axes.disposabilityLevel).toBe('conclusive');
    expect(providerResult.legitimacy).toBeLessThanOrEqual(DEFAULT_CONFIG.overrides.disposableCap);
    expect(providerResult.verdict).toBe('high_risk');

    // A modest new business has zero disposability evidence and moderate establishment.
    expect(startupResult.axes.disposability).toBe(0);
    expect(startupResult.axes.disposabilityLevel).toBe('none');
    expect(startupResult.axes.establishment).toBe(startupResult.legitimacy);
  });

  it('rates alias forwarders as elevated capability rather than conclusive disposable', () => {
    const forwarder = score(forwarderDomain());
    const disposable = score(tempMailDomain());

    expect(forwarder.axes.disposabilityLevel).toBe('elevated');
    expect(forwarder.axes.disposability).toBeGreaterThan(0);
    expect(forwarder.axes.disposability).toBeLessThan(disposable.axes.disposability);
    expect(disposable.axes.disposabilityLevel).toBe('conclusive');
  });

  it('scores farm profiles as both low establishment and elevated disposability', () => {
    const farm = score(farmProfileDomain());
    expect(farm.axes.establishment).toBeLessThan(40);
    expect(farm.axes.disposability).toBeGreaterThanOrEqual(75);
    expect(farm.axes.disposabilityLevel).toBe('elevated');
  });

  it('keeps neutral establishment and zero disposability when nothing was observed', () => {
    const empty = score(nothingObserved());
    expect(empty.axes.establishment).toBe(DEFAULT_CONFIG.neutralBase);
    expect(empty.axes.disposability).toBe(0);
    expect(empty.axes.disposabilityLevel).toBe('none');
  });
});

describe('policy profiles', () => {
  it('matches DEFAULT_CONFIG exactly on the balanced policy', () => {
    const profile = forwarderDomain();
    expect(score(profile, 'balanced').legitimacy).toBe(score(profile, DEFAULT_CONFIG).legitimacy);
    expect(score(profile, 'balanced').policy).toBe('balanced');
    expect(POLICIES.balanced.config).toBe(DEFAULT_CONFIG);
  });

  it('treats alias forwarders as flag-only under the lenient policy', () => {
    const profile = forwarderDomain();
    const lenient = score(profile, 'lenient');
    const balanced = score(profile, 'balanced');
    const strict = score(profile, 'strict');

    expect(lenient.flags).toContain('forwarder');
    expect(lenient.signals.find((s) => s.id === 'signup.forwarder')?.points).toBe(0);
    expect(lenient.legitimacy).toBeGreaterThan(balanced.legitimacy);
    expect(strict.legitimacy).toBeLessThan(balanced.legitimacy);
  });

  it('orders strict <= balanced <= lenient legitimacy on ambiguous free/paid routing', () => {
    const zoho = zohoMailDomain();
    expect(score(zoho, 'strict').legitimacy).toBeLessThanOrEqual(
      score(zoho, 'balanced').legitimacy,
    );
    expect(score(zoho, 'balanced').legitimacy).toBeLessThanOrEqual(
      score(zoho, 'lenient').legitimacy,
    );
  });

  it('rejects unknown policies on /api/analyze with 400 invalid_policy', async () => {
    const postRes = await POST(
      new Request('https://scorer.test/api/analyze', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ domain: 'example.com', policy: 'paranoid' }),
      }),
    );
    expect(postRes.status).toBe(400);
    expect(await postRes.json()).toMatchObject({ error: 'invalid_policy' });

    const getRes = await GET(
      new Request('https://scorer.test/api/analyze?domain=example.com&policy=unknown'),
    );
    expect(getRes.status).toBe(400);
    expect(await getRes.json()).toMatchObject({ error: 'invalid_policy' });
  });
});
