import { ageDays, firstSeen, type DomainFacts } from '../facts';
import { SIGNAL_BY_ID, SIGNALS, type SignalResult } from './signals';
import { observe, type ObservationResult } from './observations';
import { evaluateCombinations, type CombinationResult } from './combinations';
import { resolveScoringConfig, type PolicyName } from './policies';
import { clamp, DEFAULT_CONFIG, type Dimension, type ScoringConfig, type Verdict } from './weights';
import { verdictFor } from './verdict';
import { narrate } from './narrative';

/**
 * Scoring is a pure function of facts plus config (or policy), with no I/O.
 *
 * Evaluation order is fixed and documented: signals, then combinations (discounts, bonuses, overrides),
 * then per-dimension clamps, then hard caps/floors, then bands.
 *
 * Alongside the composite `legitimacy` score (0-100), every result also reports the two orthogonal
 * axes the model reasons over:
 * - `axes.establishment` (0-100): real-world history, paid infrastructure, site and DNS effort,
 *   computed *before* disposable caps so an established throwaway-mail service is not confused with a
 *   brand-new startup.
 * - `axes.disposability` (0-100): evidence of disposable or unlimited-alias mailbox capability
 *   (`none`, `low`, `elevated`, `conclusive`).
 */

/**
 * Whether anything established disposable addressing conclusively, which caps the verdict and sets
 * `axes.disposabilityLevel = 'conclusive'`.
 *
 * Dispositive membership is declared directly on each signal definition (`dispositiveDisposable: true`)
 * rather than duplicated in a separate string list. `signup.checkmail` is checked via the fact because
 * that signal also fires as a +1 credit on a clean vendor reply.
 */
function dispositivelyDisposable(facts: DomainFacts, signals: SignalResult[]): boolean {
  if (facts.checkmail?.disposable) return true;
  return signals.some((signal) => SIGNAL_BY_ID.get(signal.id)?.dispositiveDisposable === true);
}

export type DisposabilityLevel = 'none' | 'low' | 'elevated' | 'conclusive';

export type AxisScores = {
  /** 0-100 evidence of real-world operation and investment, before disposable overrides. */
  establishment: number;
  /** 0-100 evidence of disposable or unlimited-alias mailbox capability. */
  disposability: number;
  disposabilityLevel: DisposabilityLevel;
};

export type ReasonFlag =
  | 'disposable'
  | 'forwarder'
  | 'catch_all_capable'
  | 'no_mx'
  | 'too_new'
  | 'provider_subdomain'
  | 'free_subdomain'
  | 'parked'
  | 'farm_profile'
  | 'registrar_default'
  | 'registry_hold';

/**
 * A signal that did not apply, which renders differently from one that applied and scored zero. It
 * carries the definition's fixed text and no evidence, because there was nothing to observe.
 */
export type InapplicableSignal = {
  id: string;
  label: string;
  rationale: string;
};

export type DimensionSubtotal = {
  dimension: Dimension;
  raw: number;
  clamped: number;
  clamp: { min: number; max: number };
  /** True when the clamp actually bound, which is worth showing rather than hiding. */
  clampApplied: boolean;
};

export type ScoreResult = {
  modelVersion: string;
  policy?: PolicyName;
  legitimacy: number;
  risk: number;
  confidence: number;
  axes: AxisScores;
  verdict: Verdict;
  flags: ReasonFlag[];
  narrative: string;
  dimensions: DimensionSubtotal[];
  signals: SignalResult[];
  inapplicableSignals: InapplicableSignal[];
  /** Facts collected and reported beside the verdict that move no score by construction. */
  observations: ObservationResult[];
  combinations: CombinationResult[];
  firstSeen?: { date: string; source: string };
  ageDays?: number;
};

/**
 * `exclude` suppresses named signals as if they had not applied, which is how the audit measures what a
 * signal is worth: a signal is only justified if removing it makes the model measurably worse. Removal
 * propagates through the combinations, since those key off which signals fired.
 */
export function score(
  facts: DomainFacts,
  cfgOrPolicy: ScoringConfig | PolicyName = DEFAULT_CONFIG,
  exclude?: ReadonlySet<string>,
): ScoreResult {
  const { policy, config: cfg } = resolveScoringConfig(cfgOrPolicy);

  // 1. Signals.
  const signals: SignalResult[] = [];
  const inapplicable: InapplicableSignal[] = [];

  for (const definition of SIGNALS) {
    const outcome = exclude?.has(definition.id) ? null : definition.evaluate(facts, cfg);
    if (outcome === null) {
      inapplicable.push({
        id: definition.id,
        label: definition.label,
        rationale: definition.rationale,
      });
      continue;
    }
    signals.push({
      id: definition.id,
      dimension: definition.dimension,
      axis: definition.axis,
      label: definition.label,
      rationale: definition.rationale,
      points: outcome.points,
      evidence: outcome.evidence,
      sourceUrl: outcome.sourceUrl,
    });
  }

  // 2-4. Discounts, bonuses and overrides, all produced by one pass so their interaction is visible.
  const combos = evaluateCombinations(facts, signals, cfg, exclude);

  // 5. Per-dimension summation and clamping.
  const dimensions: DimensionSubtotal[] = [];
  const dimensionKeys = Object.keys(cfg.clamps) as Dimension[];

  for (const dimension of dimensionKeys) {
    const raw = signals
      .filter((signal) => signal.dimension === dimension)
      .reduce((total, signal) => total + signal.points, 0);

    const limits = cfg.clamps[dimension];
    const clamped = clamp(raw, limits.min, limits.max);

    dimensions.push({
      dimension,
      raw: round(raw),
      clamped: round(clamped),
      clamp: limits,
      clampApplied: Math.abs(raw - clamped) > 0.01,
    });
  }

  const dimensionTotal = dimensions.reduce((total, entry) => total + entry.clamped, 0);

  // Combination points sit outside the dimension clamps by design, bounded by their own total cap.
  const comboTotal = clamp(
    combos.results.reduce((total, entry) => total + entry.points, 0),
    -cfg.combinations.totalCap,
    cfg.combinations.totalCap,
  );

  let legitimacy = cfg.neutralBase + dimensionTotal + comboTotal;

  // 6. Overrides that bound the result, applied last so nothing can climb back past them.
  const statuses = facts.registration?.statuses ?? [];
  const onHold = statuses.some((status) => status === 'serverhold' || status === 'clienthold');
  const isDispositive = dispositivelyDisposable(facts, signals);

  if (onHold) {
    legitimacy = Math.min(legitimacy, cfg.overrides.registryHoldCap);
  }
  if (isDispositive) {
    legitimacy = Math.min(legitimacy, cfg.overrides.disposableCap);
  }
  if (combos.floor !== undefined) {
    legitimacy = Math.max(legitimacy, combos.floor);
  }

  legitimacy = Math.round(clamp(legitimacy, 0, 100));

  const axes = computeAxes(signals, combos.results, combos.floor, onHold, isDispositive, cfg);
  const confidence = computeConfidence(facts, cfg);
  const age = ageDays(facts);
  const seen = firstSeen(facts);

  const result: ScoreResult = {
    modelVersion: cfg.modelVersion,
    ...(policy ? { policy } : {}),
    legitimacy,
    risk: 100 - legitimacy,
    confidence,
    axes,
    verdict: verdictFor(legitimacy, confidence, cfg, isSharedMailProvider(facts)),
    flags: deriveFlags(facts, signals, combos.results, age, isDispositive),
    narrative: '',
    dimensions,
    signals,
    inapplicableSignals: inapplicable,
    observations: observe(facts),
    combinations: combos.results,
    firstSeen: seen ?? undefined,
    ageDays: age ?? undefined,
  };

  result.narrative = narrate(result, facts);
  return result;
}

/**
 * Separates the two orthogonal questions the additive composite combines:
 * - `establishment`: how much real-world operation and investment is observed (neutral 50 baseline,
 *   establishment signals clamped per dimension, plus registry hold cap and positive legitimacy floor).
 * - `disposability`: how strongly disposable / unlimited-alias capability is established (0-100).
 */
function computeAxes(
  signals: SignalResult[],
  combinations: CombinationResult[],
  floor: number | undefined,
  onHold: boolean,
  isDispositive: boolean,
  cfg: ScoringConfig,
): AxisScores {
  const dimensionKeys = Object.keys(cfg.clamps) as Dimension[];
  let establishmentDelta = 0;

  for (const dimension of dimensionKeys) {
    const raw = signals
      .filter((signal) => signal.dimension === dimension && signal.axis === 'establishment')
      .reduce((total, signal) => total + signal.points, 0);
    const limits = cfg.clamps[dimension];
    establishmentDelta += clamp(raw, limits.min, limits.max);
  }

  const establishmentCombos = clamp(
    combinations
      .filter((combo) => combo.axis === 'establishment')
      .reduce((total, combo) => total + combo.points, 0),
    -cfg.combinations.totalCap,
    cfg.combinations.totalCap,
  );

  let establishment = cfg.neutralBase + establishmentDelta + establishmentCombos;
  if (onHold) establishment = Math.min(establishment, cfg.overrides.registryHoldCap);
  if (floor !== undefined) establishment = Math.max(establishment, floor);
  establishment = Math.round(clamp(establishment, 0, 100));

  if (isDispositive) {
    return {
      establishment,
      disposability: 100,
      disposabilityLevel: 'conclusive',
    };
  }

  const capabilitySignalPenalty = signals
    .filter((signal) => signal.axis === 'capability' && signal.points < 0)
    .reduce((total, signal) => total + Math.abs(signal.points), 0);
  const capabilityComboPenalty = combinations
    .filter((combo) => combo.axis === 'capability' && combo.points < 0)
    .reduce((total, combo) => total + Math.abs(combo.points), 0);

  const anchor = Math.max(1, Math.abs(cfg.signup.tempMail));
  const rawDisposability = Math.round(((capabilitySignalPenalty + capabilityComboPenalty) / anchor) * 100);
  const disposability = Math.min(95, Math.max(0, rawDisposability));

  const disposabilityLevel: DisposabilityLevel =
    disposability >= 30 ? 'elevated' : disposability > 0 ? 'low' : 'none';

  return {
    establishment,
    disposability,
    disposabilityLevel,
  };
}

/**
 * Confidence is coverage: the weighted share of dimension groups that actually returned data.
 */
function computeConfidence(facts: DomainFacts, cfg: ScoringConfig): number {
  const weights = cfg.confidence.weights;
  let earned = 0;
  let available = 0;

  const groups: { weight: number; present: boolean; applicable: boolean }[] = [
    {
      weight: weights.registration,
      present: Boolean(facts.registration?.creation),
      applicable: !facts.meta.providerSuffix,
    },
    { weight: weights.dnsAndMail, present: Boolean(facts.dns), applicable: true },
    { weight: weights.signup, present: Boolean(facts.signup), applicable: true },
    { weight: weights.site, present: Boolean(facts.site), applicable: true },
    {
      weight: weights.pricing,
      present: Boolean(facts.pricing && !facts.pricing.unpriced),
      applicable: !facts.meta.providerSuffix,
    },
  ];

  for (const group of groups) {
    if (!group.applicable) continue;
    available += group.weight;
    if (group.present) earned += group.weight;
  }

  let confidence = available > 0 ? (earned / available) * 100 : 0;

  // A long-established domain whose mail is handled by a throwaway-inbox service is a contradiction, not
  // an average.
  const age = ageDays(facts);
  if (age !== null && age > 3650 && facts.signup?.class === 'temp_mail') {
    confidence -= cfg.confidence.conflictPenalty;
  }

  return Math.round(clamp(confidence, 0, 100));
}

function isSharedMailProvider(facts: DomainFacts): boolean {
  return facts.signup?.class === 'consumer_infrastructure';
}

function deriveFlags(
  facts: DomainFacts,
  signals: SignalResult[],
  combinations: CombinationResult[],
  age: number | null,
  isDispositive: boolean,
): ReasonFlag[] {
  const flags = new Set<ReasonFlag>();
  const fired = new Set(signals.map((signal) => signal.id));

  if (isDispositive) {
    flags.add('disposable');
  }
  if (facts.signup?.class === 'forwarder' || facts.meta.relayDomain) flags.add('forwarder');
  if (
    facts.signup?.class === 'free_routing' ||
    facts.signup?.class === 'ambiguous_routing' ||
    (facts.signup?.wildcardMx?.hosts.length ?? 0) > 0
  ) {
    flags.add('catch_all_capable');
  }
  if (facts.dns && facts.dns.mx.length === 0) flags.add('no_mx');
  if (age !== null && age < 30) flags.add('too_new');
  if (facts.meta.providerSuffix) flags.add('provider_subdomain');
  if (facts.meta.providerSuffix?.kind === 'free_subdomain') flags.add('free_subdomain');
  if (facts.site?.parked) flags.add('parked');
  if (fired.has('age.registry_hold')) flags.add('registry_hold');
  if (combinations.some((combo) => combo.id === 'combo.farm_profile')) flags.add('farm_profile');
  if (combinations.some((combo) => combo.id === 'combo.registrar_default_profile')) {
    flags.add('registrar_default');
  }

  return [...flags];
}

function round(value: number): number {
  return Math.round(value * 100) / 100;
}
