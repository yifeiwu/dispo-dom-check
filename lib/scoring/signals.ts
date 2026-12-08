import type { SourceId } from '../collector';
import type { Dimension } from './weights';
import type { HeuristicDefinition, ScoredHeuristic, ScoringAxis } from './registry';
import { AGE_SIGNALS } from './dimensions/age';
import { CONFIGURATION_SIGNALS } from './dimensions/configuration';
import { ECONOMICS_SIGNALS } from './dimensions/economics';
import { MAIL_SIGNALS } from './dimensions/mail';
import { NAME_SIGNALS } from './dimensions/name';
import { SIGNUP_SIGNALS } from './dimensions/signup';
import { SITE_SIGNALS } from './dimensions/site';
import { OBSERVATIONS } from './observations';

export { nameFacts } from './dimensions/helpers';
export type { HeuristicDefinition, ScoredHeuristic, ScoringAxis, WeightRange } from './registry';

/**
 * Signal registry, composed from per-dimension modules under `lib/scoring/dimensions/`.
 *
 * Each signal declares its own `dimension`, `axis`, `sources`, `weight`, `rationale` and `evaluate`
 * beside each other, so the UI, `GET /api/model`, the scorer and the audit script all read one object.
 */
export type SignalDefinition = ScoredHeuristic;

export type SignalResult = {
  id: string;
  dimension: Dimension;
  axis: ScoringAxis;
  label: string;
  rationale: string;
  points: number;
  evidence: string;
  sourceUrl?: string;
};

export const SIGNALS: readonly SignalDefinition[] = [
  ...SIGNUP_SIGNALS,
  ...ECONOMICS_SIGNALS,
  ...AGE_SIGNALS,
  ...MAIL_SIGNALS,
  ...CONFIGURATION_SIGNALS,
  ...SITE_SIGNALS,
  ...NAME_SIGNALS,
];

/** Unified registry of every scored heuristic and every zero-weight observation. */
export const HEURISTICS: readonly HeuristicDefinition[] = [...SIGNALS, ...OBSERVATIONS];

export const SIGNAL_BY_ID: ReadonlyMap<string, SignalDefinition> = new Map(
  SIGNALS.map((signal) => [signal.id, signal]),
);

/**
 * Source dependencies derived straight from each signal definition, so the audit cannot fall out of
 * sync with newly added signals.
 */
export const SIGNAL_SOURCES: Readonly<Record<string, readonly SourceId[]>> = Object.fromEntries(
  SIGNALS.map((signal) => [signal.id, signal.sources]),
);
