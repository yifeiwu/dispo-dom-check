import { DEFAULT_CONFIG, type ScoringConfig } from '../../lib/scoring/weights';

/**
 * Tunable scalars, swept out-of-fold.
 *
 * Each knob uses a pure, typed config transformer `(cfg, value) => ScoringConfig` rather than
 * mutating `ScoringConfig` through `any` casts, so renamed or restructured config keys become compile
 * errors here immediately.
 */
export type Knob = {
  id: string;
  current: number;
  values: number[];
  reason: string;
  apply(cfg: ScoringConfig, value: number): ScoringConfig;
};

export const KNOBS: readonly Knob[] = [
  {
    id: 'configuration.recordBreadthPerClass',
    current: DEFAULT_CONFIG.configuration.recordBreadthPerClass,
    values: [1, 2, 3],
    reason:
      'the credit fires on most of the abuse group and its removal moves a large number of abuse domains out of a legitimate band, so it may simply be priced too high',
    apply: (cfg, value) => ({
      ...cfg,
      configuration: { ...cfg.configuration, recordBreadthPerClass: value },
    }),
  },
  {
    id: 'clamps.configuration.max',
    current: DEFAULT_CONFIG.clamps.configuration.max,
    values: [4, 6, 8, 10, 12],
    reason: 'the same credit again, bounded rather than repriced',
    apply: (cfg, value) => ({
      ...cfg,
      clamps: {
        ...cfg.clamps,
        configuration: { ...cfg.clamps.configuration, max: value },
      },
    }),
  },
  {
    id: 'age.oldestTierPoints',
    current: DEFAULT_CONFIG.age.tiers[DEFAULT_CONFIG.age.tiers.length - 1].points,
    values: [8, 12, 16, 20],
    reason: 'age is the strongest dimension, and the top of its positive range is the least evidenced part',
    apply: (cfg, value) => ({
      ...cfg,
      age: {
        ...cfg.age,
        tiers: cfg.age.tiers.map((tier, index) =>
          index === cfg.age.tiers.length - 1 ? { ...tier, points: value } : tier,
        ),
      },
    }),
  },
  {
    id: 'combinations.totalCap',
    current: DEFAULT_CONFIG.combinations.totalCap,
    values: [20, 30, 40, 50, 60],
    reason: 'bounds how much the conjunctions may say in total, and was never measured',
    apply: (cfg, value) => ({
      ...cfg,
      combinations: { ...cfg.combinations, totalCap: value },
    }),
  },
  {
    id: 'signup.freeRouting',
    current: DEFAULT_CONFIG.signup.freeRouting,
    values: [-27, -24, -21, -18, -15, -12],
    reason: 'the largest single contributor to band-level recall, previously swept only in-sample',
    apply: (cfg, value) => ({
      ...cfg,
      signup: { ...cfg.signup, freeRouting: value },
    }),
  },
  {
    id: 'site.hostedPlatform',
    current: DEFAULT_CONFIG.site.hostedPlatform,
    values: [0, 2, 4, 6],
    reason:
      'a reinstated credit entered at zero so shipping nothing is among the candidates, and capped low because clamps.site.max is 6 and substantiveContent alone reaches it',
    apply: (cfg, value) => ({
      ...cfg,
      site: { ...cfg.site, hostedPlatform: value },
    }),
  },
  {
    id: 'site.parked',
    current: DEFAULT_CONFIG.site.parked,
    values: [-18, -15, -12, -9, -6],
    reason: 'the signal where ranking and bands disagree most sharply',
    apply: (cfg, value) => ({
      ...cfg,
      site: { ...cfg.site, parked: value },
    }),
  },
  {
    id: 'signup.wildcardMx',
    current: DEFAULT_CONFIG.signup.wildcardMx,
    values: [0, -3, -6, -9, -12, -15],
    reason:
      'a new signal, and the only one that observes unlimited addressing directly rather than inferring it from a provider class',
    apply: (cfg, value) => ({
      ...cfg,
      signup: { ...cfg.signup, wildcardMx: value },
    }),
  },
  {
    id: 'signup.forwarder',
    current: DEFAULT_CONFIG.signup.forwarder,
    values: [0, -3, -6, -9, -12, -15],
    reason:
      'its population changed with the Burner Mail move, and the model states elsewhere that alias capability is flagged rather than penalised, which a non-zero weight contradicts',
    apply: (cfg, value) => ({
      ...cfg,
      signup: { ...cfg.signup, forwarder: value },
    }),
  },
  {
    id: 'signup.paidTenant',
    current: DEFAULT_CONFIG.signup.paidTenant,
    values: [0, 2, 4, 6, 8],
    reason:
      'the only credit in the primary dimension, and its membership now extends past the business suites it was set for, so what it is worth is a different question',
    apply: (cfg, value) => ({
      ...cfg,
      signup: { ...cfg.signup, paidTenant: value },
    }),
  },
  {
    id: 'mail.receiveOnlySpf',
    current: DEFAULT_CONFIG.mail.receiveOnlySpf,
    values: [0, -2, -4, -6],
    reason:
      'inbound MX paired with a zero-mechanism SPF forbidding all outbound sending on a domain with no website, entered at zero so the sweep decides whether it earns a weight',
    apply: (cfg, value) => ({
      ...cfg,
      mail: { ...cfg.mail, receiveOnlySpf: value },
    }),
  },
  {
    id: 'configuration.unbackedInZoneNs',
    current: DEFAULT_CONFIG.configuration.unbackedInZoneNs,
    values: [0, -4, -6, -8, -10],
    reason:
      'zone apex NS claims to be in-zone while the registry delegation is external, entered at zero so every candidate competes against shipping nothing',
    apply: (cfg, value) => ({
      ...cfg,
      configuration: { ...cfg.configuration, unbackedInZoneNs: value },
    }),
  },
  {
    id: 'economics.disposableDelegation',
    current: DEFAULT_CONFIG.economics.disposableDelegation,
    values: [0, -4, -6, -8, -10],
    reason:
      'every authoritative nameserver sits on a throwaway-priced suffix, closing the loophole where a mainstream domain fronts bulk infrastructure',
    apply: (cfg, value) => ({
      ...cfg,
      economics: { ...cfg.economics, disposableDelegation: value },
    }),
  },
];
