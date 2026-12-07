import { parse } from 'tldts';
import { collectPricing } from '../collect/pricing';
import type { DnsFacts, DelegationFacts, DelegatedHostFacts, RegistrationFacts } from '../facts';
import { isAtOrUnder } from '../hostname';
import { presenceRequirementFor } from './presence-required-suffixes';
import { matchProviderSuffix } from './provider-suffixes';

/**
 * Suffix economics of the external authoritative nameservers a domain delegates its DNS to.
 *
 * Buying a mainstream `.com` avoids the suffix-price penalty on the domain itself, while bulk farms
 * routinely stand up the authoritative nameservers serving the batch under a single throwaway
 * registration. Recording the suffix pricing of those delegated hosts here keeps `score` free of
 * suffix-parsing and price-table lookups, and leaves the thresholds themselves in
 * `lib/scoring/weights.ts` where every other number in the model lives.
 *
 * Unrecognised mail exchangers were measured alongside nameservers and excluded: one legitimate domain
 * in the holdout (`saiphblack.com`) pointed mail at a steeply renewing suffix while sitting at 50 and
 * `unclear`, so extending the check to MX cost 0.0003 of AUC to move a single abuse verdict.
 * Authoritative nameservers alone matched 23 abuse families and no legitimate ones.
 */
function inspectHost(host: string): DelegatedHostFacts {
  const provider = matchProviderSuffix(host);
  if (provider?.kind === 'free_subdomain') {
    return { host, suffix: provider.suffix, freeSubdomain: provider.suffix };
  }

  const parsed = parse(host, { allowPrivateDomains: false, detectIp: false });
  const suffix = parsed.publicSuffix;
  if (!suffix || presenceRequirementFor(suffix)) {
    return { host, suffix: suffix ?? host };
  }

  const { facts } = collectPricing(suffix);
  if (facts.unpriced || facts.registration === undefined) {
    return { host, suffix };
  }

  return {
    host,
    suffix,
    registration: facts.registration,
    renewalRatio: facts.renewalRatio,
  };
}

function externalGroup(
  hosts: readonly string[] | undefined,
  domain: string,
): DelegatedHostFacts[] | undefined {
  if (!hosts || hosts.length === 0) return undefined;
  // An in-zone host shares the domain's own suffix, which `economics` already prices.
  if (hosts.some((host) => isAtOrUnder(host, domain))) return undefined;
  return hosts.map(inspectHost);
}

export function inspectDelegation(
  domain: string,
  registration: RegistrationFacts | undefined,
  dns: DnsFacts | undefined,
): DelegationFacts | undefined {
  const zoneNs = externalGroup(dns?.ns, domain);
  const registryNs = externalGroup(registration?.nameservers, domain);

  if (!zoneNs && !registryNs) return undefined;
  return { zoneNs, registryNs };
}
