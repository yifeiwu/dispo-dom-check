import { fixed, type ScoredHeuristic } from '../registry';

/**
 * Name shape and suffix accreditation.
 */
export const NAME_SIGNALS: readonly ScoredHeuristic[] = [
  {
    kind: 'scored',
    id: 'name.template_digits',
    dimension: 'name',
    axis: 'establishment',
    sources: [],
    label: 'Name follows a numbered template',
    rationale:
      'A word followed by a short run of digits is the shape bulk registration produces when an operator needs many names from one idea. It is weak, because legitimate businesses use numbers too.',
    weight: (cfg) => fixed(cfg.name.templateDigits),
    evaluate(facts, cfg) {
      if (!facts.name.templateDigits) return null;
      return {
        points: cfg.name.templateDigits,
        evidence: 'The name is a word followed by a short run of digits',
      };
    },
  },
  {
    kind: 'scored',
    id: 'name.vetted_suffix',
    dimension: 'name',
    axis: 'establishment',
    sources: [],
    label: 'Restricted or accredited suffix',
    rationale:
      'Government, academic and military suffixes are gated by an accreditation process that cannot be passed in bulk, which makes them the strongest positive in the model. This is also what protects institutional mail, where large numbers of similar addresses are entirely legitimate.',
    weight: (cfg) => fixed(cfg.name.vettedSuffix),
    evaluate(facts, cfg) {
      if (!facts.meta.vettedSuffix) return null;
      return {
        points: cfg.name.vettedSuffix,
        evidence: `Registered under the accredited .${facts.meta.vettedSuffix} suffix`,
      };
    },
  },
];
