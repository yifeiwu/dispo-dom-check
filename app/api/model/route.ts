import { NextResponse } from 'next/server';
import { COMBINATIONS } from '@/lib/scoring/combinations';
import { OBSERVATIONS } from '@/lib/scoring/observations';
import { POLICIES } from '@/lib/scoring/policies';
import { SIGNALS } from '@/lib/scoring/signals';
import { VERDICT_DESCRIPTIONS, VERDICT_LABELS } from '@/lib/scoring/verdict';
import { DEFAULT_CONFIG } from '@/lib/scoring/weights';

/**
 * The active model, served from the same registries the scorer evaluates.
 */
export const runtime = 'nodejs';

export async function GET(): Promise<Response> {
  return NextResponse.json(
    {
      modelVersion: DEFAULT_CONFIG.modelVersion,
      config: DEFAULT_CONFIG,
      policies: Object.values(POLICIES).map((profile) => ({
        name: profile.name,
        label: profile.label,
        description: profile.description,
        verdictBands: profile.config.verdictBands,
        signup: {
          forwarder: profile.config.signup.forwarder,
          ambiguousRouting: profile.config.signup.ambiguousRouting,
        },
      })),
      signals: SIGNALS.map((signal) => ({
        id: signal.id,
        dimension: signal.dimension,
        axis: signal.axis,
        sources: signal.sources,
        dispositiveDisposable: signal.dispositiveDisposable ?? false,
        label: signal.label,
        rationale: signal.rationale,
        /** The points the heuristic can contribute, before its dimension clamp. */
        weight: signal.weight(DEFAULT_CONFIG),
      })),
      /** Collected and reported beside every verdict, and carrying no weight by construction. */
      observations: OBSERVATIONS.map((observation) => ({
        id: observation.id,
        sources: observation.sources,
        label: observation.label,
        rationale: observation.rationale,
      })),
      combinations: COMBINATIONS.map((combination) => ({
        id: combination.id,
        mode: combination.mode,
        axis: combination.axis,
        label: combination.label,
        rationale: combination.rationale,
        requires: combination.requires,
      })),
      verdicts: Object.entries(VERDICT_LABELS).map(([verdict, label]) => ({
        verdict,
        label,
        description: VERDICT_DESCRIPTIONS[verdict as keyof typeof VERDICT_DESCRIPTIONS],
      })),
      evaluationOrder: [
        'signals',
        'discounts',
        'bonuses',
        'overrides',
        'per-dimension clamps',
        'verdict bands',
      ],
      limitation:
        'Almost every signal derives from the domain\'s own configuration, pricing and content, alongside one optional third-party reputation lookup that holds no weight in confidence and may be absent. This tool reports that a domain is structurally risky far better than it reports that a domain is known bad. Combine it with your own blocklist rather than replacing one.',
    },
    { headers: { 'cache-control': 'public, max-age=300' } },
  );
}
