import type { SourceId } from '../collector';
import type { DomainFacts } from '../facts';
import type { Dimension, ScoringConfig } from './weights';

/**
 * Unified heuristic registry types.
 *
 * Scored heuristics and zero-weight observations used to live in two unrelated registries, while their
 * source dependencies lived in a hand-maintained map inside `scripts/signal-audit.mts` and their
 * dispositive disposable status lived in a separate set inside `lib/scoring/score.ts`. Declaring all of
 * those properties on the heuristic definition itself makes a missing source map or a forgotten
 * dispositive marker a compile error instead of silent drift.
 */

/**
 * Which of the two orthogonal questions a scored heuristic answers:
 * - `capability`: can this domain mint disposable or unlimited-alias mailboxes?
 * - `establishment`: how much real-world operation, history and investment does this domain show?
 */
export type ScoringAxis = 'capability' | 'establishment';

export type WeightRange = {
  min: number;
  max: number;
  /** How the range is reached, where the two bounds do not say it on their own. */
  note?: string;
};

export const fixed = (points: number): WeightRange => ({ min: points, max: points });

export const spanning = (points: readonly number[], note?: string): WeightRange => ({
  min: Math.min(...points),
  max: Math.max(...points),
  note,
});

export type ScoredHeuristic = {
  kind: 'scored';
  id: string;
  dimension: Dimension;
  axis: ScoringAxis;
  /** Which collectors feed this heuristic (empty for locally derived name signals). */
  sources: readonly SourceId[];
  /**
   * True when firing establishes disposable addressing conclusively enough to trigger
   * `overrides.disposableCap` and raise the `disposable` flag.
   */
  dispositiveDisposable?: boolean;
  /** Short human label for the heuristic itself. */
  label: string;
  /** Why this heuristic exists. Fixed text, never domain-specific. */
  rationale: string;
  /** What this heuristic is worth, read from the same config keys `evaluate` reads. */
  weight(cfg: ScoringConfig): WeightRange;
  evaluate(
    facts: DomainFacts,
    cfg: ScoringConfig,
  ): { points: number; evidence: string; sourceUrl?: string } | null;
};

export type ObservationHeuristic = {
  kind: 'observation';
  id: string;
  /** Which collectors feed this observation. */
  sources: readonly SourceId[];
  /** Short human label for the fact itself. */
  label: string;
  /** Why this is collected, and why it earns nothing. Fixed text, never domain-specific. */
  rationale: string;
  /** What was actually seen for this domain, or `null` where there was nothing to report. */
  observe(facts: DomainFacts): { evidence: string; sourceUrl?: string } | null;
};

export type HeuristicDefinition = ScoredHeuristic | ObservationHeuristic;
