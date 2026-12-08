import { sourceUrlFor, type DelegatedHostFacts, type DomainFacts, type NameFacts } from '../../facts';
import type { ScoringConfig } from '../weights';

/**
 * Shared pure predicates used across dimension modules.
 */

/**
 * Registration-derived signals are meaningless for a platform-issued name, because the age, price and
 * registrar all belong to the provider.
 */
export function registrationApplies(facts: DomainFacts): boolean {
  return !facts.meta.providerSuffix;
}

/**
 * The registration record can arrive over either protocol, so the evidence link follows whichever one
 * answered rather than naming RDAP and being wrong for every ccTLD that has none.
 */
export function registrationSourceUrl(facts: DomainFacts): string | undefined {
  return facts.registration ? sourceUrlFor(facts, facts.registration.via) : undefined;
}

/**
 * Whether the zone under analysis was published by the platform that issued the name (e.g.
 * `<tenant>.onmicrosoft.com`).
 */
export function zoneBelongsToPlatform(facts: DomainFacts): boolean {
  return facts.meta.providerSuffix?.kind === 'tenant';
}

/**
 * Whether an SPF record affirmatively declares that no host is authorised to send for this domain.
 */
export function isReceiveOnlySpf(spf: string | undefined): boolean {
  if (!spf) return false;
  const tokens = spf.trim().split(/\s+/).slice(1);
  if (tokens.length === 0) return false;
  if (tokens.some((token) => token.toLowerCase() === '+all')) return false;
  const hasMechanism = tokens.some((token) => {
    const clean = token.replace(/^[+~?-]/, '').toLowerCase();
    return (
      clean === 'a' ||
      clean.startsWith('a:') ||
      clean.startsWith('a/') ||
      clean === 'mx' ||
      clean.startsWith('mx:') ||
      clean.startsWith('mx/') ||
      clean.startsWith('ip4:') ||
      clean.startsWith('ip6:') ||
      clean.startsWith('include:') ||
      clean.startsWith('redirect=') ||
      clean.startsWith('exists:') ||
      clean === 'ptr' ||
      clean.startsWith('ptr:')
    );
  });
  return !hasMechanism && tokens.some((token) => /^[~?-]all$/i.test(token));
}

export function isDisposableDelegatedHost(host: DelegatedHostFacts, cfg: ScoringConfig): boolean {
  if (host.freeSubdomain) return true;
  const deepest = cfg.economics.priceTiers.reduce((worst, tier) =>
    tier.points < worst.points ? tier : worst,
  );
  if (host.registration !== undefined && host.registration < deepest.under) return true;
  if (
    host.renewalRatio !== undefined &&
    host.renewalRatio >= cfg.economics.renewalRatioHigh.threshold
  ) {
    return true;
  }
  return false;
}

/** Record classes breadth is counted over (only classes established by something resolving). */
export const RECORD_CLASSES: readonly { label: string; present(facts: DomainFacts): boolean }[] = [
  {
    label: 'web host',
    present: (facts) => (facts.dns?.a.length ?? 0) > 0 || (facts.dns?.aaaa.length ?? 0) > 0,
  },
  { label: 'www', present: (facts) => Boolean(facts.dns?.wwwExists) },
  { label: 'mail host', present: (facts) => Boolean(facts.dns?.mailHostExists) },
  { label: 'MX', present: (facts) => (facts.dns?.mx.length ?? 0) > 0 },
];

/** Computed locally, with no network, so it is always available. */
export function nameFacts(label: string): NameFacts {
  return {
    templateDigits: /^[a-z][a-z-]{2,}\d{3,6}$/.test(label),
  };
}
