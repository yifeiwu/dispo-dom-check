import { ageDays, sourceUrlFor } from '../../facts';
import { presenceRequirementFor } from '../../data/presence-required-suffixes';
import { fixed, spanning, type ScoredHeuristic } from '../registry';
import { isDisposableDelegatedHost, registrationApplies } from './helpers';

/**
 * Registration economics.
 */
export const ECONOMICS_SIGNALS: readonly ScoredHeuristic[] = [
  {
    kind: 'scored',
    id: 'economics.first_year_price',
    dimension: 'economics',
    axis: 'establishment',
    sources: ['pricing'],
    label: 'First-year registration price of the suffix',
    rationale:
      'Bulk abuse is a unit-cost problem. At the bottom of the price range an operator buys seven domains for the price of one mainstream registration, so a very cheap suffix lowers the cost of disposing of a domain after a single use. The figure is the suffix\u2019s list price, not what this particular name sold for: a premium or resold name can cost far more, and paying more than list is not evidence of abuse. The inference also needs the price to be the whole barrier, so a registry that demands an enforced presence in its territory is charged nothing however cheaply it lists: what stood between an operator and ten thousand names there was never the money.',
    weight: (cfg) => spanning(cfg.economics.priceTiers.map((tier) => tier.points), 'by price tier'),
    evaluate(facts, cfg) {
      if (!registrationApplies(facts)) return null;
      const price = facts.pricing?.registration;
      if (price === undefined) return null;
      const suffix = facts.pricing?.suffix;

      const presence = presenceRequirementFor(facts.meta.suffix);
      if (presence) {
        return {
          points: 0,
          evidence: `A first-year registration under .${suffix} lists at about $${price.toFixed(2)}, but ${presence.registry} requires ${presence.requirement}, so the price is not what stands between an operator and holding one`,
          sourceUrl: sourceUrlFor(facts, 'pricing'),
        };
      }

      const tier = cfg.economics.priceTiers.find((entry) => price < entry.under);
      if (!tier || tier.points === 0) {
        return {
          points: 0,
          evidence: `A first-year registration under .${suffix} lists at about $${price.toFixed(2)}, which is mainstream pricing`,
          sourceUrl: sourceUrlFor(facts, 'pricing'),
        };
      }
      return {
        points: tier.points,
        evidence: `A first-year registration under .${suffix} lists at about $${price.toFixed(2)}`,
        sourceUrl: sourceUrlFor(facts, 'pricing'),
      };
    },
  },
  {
    kind: 'scored',
    id: 'economics.renewal_ratio',
    dimension: 'economics',
    axis: 'establishment',
    sources: ['pricing', 'rdap', 'whois'],
    label: 'Renewal price far above first-year price',
    rationale:
      'An abuser only ever pays the first year, so a registry discounting year one by a large factor is selling disposability. This is scored only while the domain is inside its first term, because a renewed domain has already paid the real price and the discount no longer describes it.',
    weight: (cfg) =>
      spanning(
        [cfg.economics.renewalRatioHigh.points, cfg.economics.renewalRatioModerate.points],
        'by discount depth',
      ),
    evaluate(facts, cfg) {
      if (!registrationApplies(facts)) return null;
      const ratio = facts.pricing?.renewalRatio;
      if (ratio === undefined) return null;

      const age = ageDays(facts);
      const term = facts.registration?.termYears;
      const insideFirstTerm =
        age !== null && term !== undefined ? age <= term * 366 : age !== null && age < 366;
      if (!insideFirstTerm) return null;

      if (ratio >= cfg.economics.renewalRatioHigh.threshold) {
        return {
          points: cfg.economics.renewalRatioHigh.points,
          evidence: `Renewal costs about ${ratio.toFixed(1)}x the first-year price, and the domain is still inside its first term`,
          sourceUrl: sourceUrlFor(facts, 'pricing'),
        };
      }
      if (ratio >= cfg.economics.renewalRatioModerate.threshold) {
        return {
          points: cfg.economics.renewalRatioModerate.points,
          evidence: `Renewal costs about ${ratio.toFixed(1)}x the first-year price, and the domain is still inside its first term`,
          sourceUrl: sourceUrlFor(facts, 'pricing'),
        };
      }
      return null;
    },
  },
  {
    kind: 'scored',
    id: 'economics.disposable_delegation',
    dimension: 'economics',
    axis: 'capability',
    sources: ['dns', 'rdap', 'whois', 'pricing'],
    label: 'Authoritative nameservers live on a throwaway suffix',
    rationale:
      'Buying a mainstream `.com` avoids the suffix-price penalty on the domain itself, while bulk farms routinely stand up the authoritative nameservers serving the batch under a single throwaway registration. Requiring every nameserver in the delegation set to sit on a free subdomain, a bottom-tier priced suffix or a steeply discounted one spares diversified enterprise DNS — which spreads glue across `.com`, `.net`, `.org` and `.info` — while catching batches backed by a disposable control domain.',
    weight: (cfg) => fixed(cfg.economics.disposableDelegation),
    evaluate(facts, cfg) {
      if (!registrationApplies(facts) || !facts.delegation) return null;
      const { zoneNs, registryNs } = facts.delegation;
      const matchedNs =
        (zoneNs && zoneNs.length > 0 && zoneNs.every((host) => isDisposableDelegatedHost(host, cfg))
          ? zoneNs[0]
          : undefined) ??
        (registryNs &&
        registryNs.length > 0 &&
        registryNs.every((host) => isDisposableDelegatedHost(host, cfg))
          ? registryNs[0]
          : undefined);

      if (!matchedNs) return null;

      const why = matchedNs.freeSubdomain
        ? `under the free .${matchedNs.freeSubdomain} subdomain suffix`
        : `under .${matchedNs.suffix}`;
      return {
        points: cfg.economics.disposableDelegation,
        evidence: `Every authoritative nameserver (${matchedNs.host}) sits ${why}, which carries throwaway registration economics`,
        sourceUrl: sourceUrlFor(facts, 'dns'),
      };
    },
  },
];
