import { ageDays, daysUntil } from '../../facts';
import { fixed, spanning, type ScoredHeuristic } from '../registry';
import { registrationApplies, registrationSourceUrl } from './helpers';

/**
 * Age and registration lifecycle.
 */
export const AGE_SIGNALS: readonly ScoredHeuristic[] = [
  {
    kind: 'scored',
    id: 'age.first_seen',
    dimension: 'age',
    axis: 'establishment',
    sources: ['rdap', 'whois'],
    label: 'Age of the domain',
    rationale:
      'Age is the anchor signal, because a domain that has existed for years has survived the abuse lifecycle: farm domains are used and abandoned quickly. It comes from the registration record alone, read over RDAP where the registry publishes one and over WHOIS where it does not. A registry that publishes neither yields no age at all rather than an approximation.',
    weight: (cfg) => spanning(cfg.age.tiers.map((tier) => tier.points), 'by age'),
    evaluate(facts, cfg) {
      const age = ageDays(facts);
      if (age === null) return null;
      const tier = cfg.age.tiers.find((entry) => age < entry.underDays);
      if (!tier) return null;

      const years = age / 365;
      const readable = age < 60 ? `${age} days old` : `about ${years.toFixed(1)} years old`;
      return {
        points: tier.points,
        evidence: `First seen ${readable}`,
        sourceUrl: registrationSourceUrl(facts),
      };
    },
  },
  {
    kind: 'scored',
    id: 'age.single_year_term',
    dimension: 'age',
    axis: 'establishment',
    sources: ['rdap', 'whois'],
    label: 'Registered for the minimum one-year term',
    rationale:
      'The minimum term is the cheapest way to hold a domain and the default for a single-use registration. It is weak on its own, since most legitimate registrations are also annual, and it is only observable while the domain is inside its first period.',
    weight: (cfg) => fixed(cfg.age.singleYearTerm),
    evaluate(facts, cfg) {
      if (!registrationApplies(facts)) return null;
      const term = facts.registration?.termYears;
      if (term === undefined || term > 1.2) return null;
      return {
        points: cfg.age.singleYearTerm,
        evidence: 'Registered for a single-year term',
        sourceUrl: registrationSourceUrl(facts),
      };
    },
  },
  {
    kind: 'scored',
    id: 'age.expiring_unrenewed',
    dimension: 'age',
    axis: 'establishment',
    sources: ['rdap', 'whois'],
    label: 'Inside its first term and about to expire unrenewed',
    rationale:
      'A domain in its first term, days from expiry and never renewed, is about to be dropped. That is the economic signature of a registration bought for one purpose and abandoned.',
    weight: (cfg) => fixed(cfg.age.expiringUnrenewed.points),
    evaluate(facts, cfg) {
      if (!registrationApplies(facts)) return null;
      const age = ageDays(facts);
      const until = daysUntil(facts.registration?.expiry, facts.meta.analysedAt);
      const term = facts.registration?.termYears;
      if (age === null || until === null || term === undefined) return null;
      if (term > 1.2 || age > 366) return null;
      if (until < 0 || until > cfg.age.expiringUnrenewed.withinDays) return null;
      return {
        points: cfg.age.expiringUnrenewed.points,
        evidence: `Expires in ${until} days, still inside its first registration term`,
        sourceUrl: registrationSourceUrl(facts),
      };
    },
  },
  {
    kind: 'scored',
    id: 'age.registry_hold',
    dimension: 'age',
    axis: 'establishment',
    sources: ['rdap', 'whois'],
    label: 'Suspended by the registry',
    rationale:
      'A registry or registrar hold means the domain has already been suspended, usually for abuse or a contractual failure. It is the one near-conclusive negative available from the registration record.',
    weight: (cfg) => fixed(cfg.age.registryHold),
    evaluate(facts, cfg) {
      const statuses = facts.registration?.statuses ?? [];
      const hold = statuses.find((status) => status === 'serverhold' || status === 'clienthold');
      if (!hold) return null;
      return {
        points: cfg.age.registryHold,
        evidence: `Registration carries the ${hold} status`,
        sourceUrl: registrationSourceUrl(facts),
      };
    },
  },
  {
    kind: 'scored',
    id: 'age.pending_delete',
    dimension: 'age',
    axis: 'establishment',
    sources: ['rdap', 'whois'],
    label: 'Pending deletion or in redemption',
    rationale:
      'A domain in the deletion or redemption lifecycle has lapsed. Whatever it was used for is ending, and it may be about to change hands entirely.',
    weight: (cfg) => fixed(cfg.age.pendingDelete),
    evaluate(facts, cfg) {
      const statuses = facts.registration?.statuses ?? [];
      const status = statuses.find(
        (entry) => entry === 'pendingdelete' || entry === 'redemptionperiod',
      );
      if (!status) return null;
      return {
        points: cfg.age.pendingDelete,
        evidence: `Registration carries the ${status} status`,
        sourceUrl: registrationSourceUrl(facts),
      };
    },
  },
];
