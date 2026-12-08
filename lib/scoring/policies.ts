import { DEFAULT_CONFIG, type ScoringConfig } from './weights';

/**
 * Consumer policy profiles built on top of the calibrated `DEFAULT_CONFIG`.
 *
 * Evidence collection and signal evaluation are identical across policies; what changes is the
 * consumer's risk appetite — specifically how aggressively alias forwarders and ambiguous free/paid
 * mail routing are treated, and where the actionable band boundaries sit.
 */

export type PolicyName = 'balanced' | 'strict' | 'lenient';

export type PolicyProfile = {
  name: PolicyName;
  label: string;
  description: string;
  config: ScoringConfig;
};

const STRICT_CONFIG: ScoringConfig = {
  ...DEFAULT_CONFIG,
  signup: {
    ...DEFAULT_CONFIG.signup,
    forwarder: -16,
    ambiguousRouting: -12,
  },
  verdictBands: [
    { maxScore: 24, verdict: 'high_risk' },
    { maxScore: 44, verdict: 'suspicious' },
    { maxScore: 54, verdict: 'unclear' },
    { maxScore: 69, verdict: 'probably_legitimate' },
    { maxScore: 100, verdict: 'established' },
  ],
};

const LENIENT_CONFIG: ScoringConfig = {
  ...DEFAULT_CONFIG,
  signup: {
    ...DEFAULT_CONFIG.signup,
    /** Flagged via `forwarder` reason flag without subtracting legitimacy points. */
    forwarder: 0,
    ambiguousRouting: -4,
  },
  verdictBands: [
    { maxScore: 14, verdict: 'high_risk' },
    { maxScore: 34, verdict: 'suspicious' },
    { maxScore: 54, verdict: 'unclear' },
    { maxScore: 69, verdict: 'probably_legitimate' },
    { maxScore: 100, verdict: 'established' },
  ],
};

export const POLICIES: Readonly<Record<PolicyName, PolicyProfile>> = {
  balanced: {
    name: 'balanced',
    label: 'Balanced (default)',
    description:
      'Calibrated against the holdout to keep legitimate false positives low while surfacing clear farm profiles and disposable providers.',
    config: DEFAULT_CONFIG,
  },
  strict: {
    name: 'strict',
    label: 'Strict',
    description:
      'Higher recall for abuse-heavy free trials and promotional gates. Widens actionable bands and penalises alias forwarders and ambiguous free/paid routing more heavily.',
    config: STRICT_CONFIG,
  },
  lenient: {
    name: 'lenient',
    label: 'Lenient',
    description:
      'Minimises false-positive friction for consumer signups. Treats alias forwarders as flag-only (0 points) and narrows actionable bands to the clearest abuse cases.',
    config: LENIENT_CONFIG,
  },
};

export function isPolicyName(value: string): value is PolicyName {
  return value === 'balanced' || value === 'strict' || value === 'lenient';
}

export function resolveScoringConfig(
  policyOrConfig?: PolicyName | ScoringConfig,
): { policy?: PolicyName; config: ScoringConfig } {
  if (!policyOrConfig) return { policy: 'balanced', config: DEFAULT_CONFIG };
  if (typeof policyOrConfig === 'string') {
    return { policy: policyOrConfig, config: POLICIES[policyOrConfig].config };
  }
  return { config: policyOrConfig };
}
