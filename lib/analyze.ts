import { SOURCE_ORDER } from './api-types';
import { BUDGET } from './budget';
import { isOk, type CollectorResult } from './collector';
import { runCollectorDag, type CollectorNode } from './dag';
import { withDeadline } from './deadline';
import { collectDns } from './collect/dns';
import { collectRdap } from './collect/rdap';
import { collectWhois } from './collect/whois';
import { collectMail, findSpfRecord } from './collect/mail';
import { collectSignup } from './collect/signup';
import { collectPricing } from './collect/pricing';
import { collectSite } from './collect/site';
import { collectCheckMail } from './collect/checkmail';
import { detectRegistrarDefault } from './data/registrar-defaults';
import { inspectDelegation } from './data/delegated-economics';
import { hasRecordingContext } from './record';
import { withTransport, type Transport } from './transport';
import type {
  CheckMailFacts,
  DnsFacts,
  DomainFacts,
  MailFacts,
  PricingFacts,
  RegistrationFacts,
  SignupFacts,
  SiteFacts,
  SourceStatus,
} from './facts';
import { nameFacts } from './scoring/signals';
import { score, type ScoreResult } from './scoring/score';
import type { PolicyName } from './scoring/policies';
import type { ScoringConfig } from './scoring/weights';
import type { NormalisedInput } from './domain';

/**
 * Orchestration, and the place the never-block contract is enforced.
 *
 * Collectors are declared as a dependency DAG (`lib/dag.ts`) bounded by per-source and global
 * deadlines:
 *
 *   roots (t = 0):   dns, rdap, pricing, checkmail
 *   after dns:       mail, site, signup (reads SPF synchronously from `dns.txt`)
 *   after rdap:      whois (only when RDAP is unsupported, timed out, or rate-limited)
 *
 * A stalling RDAP server therefore never holds back `site`, `mail`, `pricing` or `signup`, and a slow
 * site probe never holds back `signup`. Whatever finished is scored; whatever did not is recorded with
 * a status and a reason and contributes no points.
 */

export type AnalysisResult = {
  domain: string;
  submittedHost: string;
  fromEmailAddress: boolean;
  analysedAt: string;
  elapsedMs: number;
  facts: DomainFacts;
  score: ScoreResult;
};

export type AnalysisOptions = {
  /**
   * Called as each source settles, for a caller that wants to report progress before the analysis is
   * finished. Purely an observer: it cannot alter the result, and the same statuses appear in
   * `facts.sources` regardless of whether it is supplied.
   */
  onSource?: (status: SourceStatus) => void;
  /**
   * The instant this analysis is considered to have happened, defaulting to now.
   *
   * Used by offline replay (`--reparse`) to pin age, term length and time-to-expiry to the capture
   * timestamp so re-parsing isolates collector changes from cache age.
   */
  analysedAt?: string;
  /**
   * Scoring policy preset (`'balanced'`, `'strict'`, `'lenient'`) or custom `ScoringConfig`.
   * Defaults to `'balanced'` (`DEFAULT_CONFIG`).
   */
  policy?: PolicyName | ScoringConfig;
  /**
   * Explicit outbound transport (`fetchText`, `probe`, `whois`) for recording, offline replay, or
   * testing without global monkey-patching.
   */
  transport?: Transport;
  /** Explicitly opt out of metered third-party sources (Check-Mail) for this call. */
  skipMetered?: boolean;
};

export async function analyze(
  input: Extract<NormalisedInput, { kind: 'ok' }>,
  options: AnalysisOptions = {},
): Promise<AnalysisResult> {
  const deadline = new AbortController();
  const expiry = setTimeout(() => deadline.abort(), BUDGET.globalMs);

  const execute = () => withDeadline(deadline.signal, () => runAnalysis(input, options));

  try {
    return options.transport ? await withTransport(options.transport, execute) : await execute();
  } finally {
    clearTimeout(expiry);
    deadline.abort();
  }
}

async function runAnalysis(
  input: Extract<NormalisedInput, { kind: 'ok' }>,
  options: AnalysisOptions,
): Promise<AnalysisResult> {
  const startedAt = Date.now();
  const analysedAt = options.analysedAt ?? new Date().toISOString();
  const analysedAtMs = Date.parse(analysedAt);
  const referenceNow = Number.isFinite(analysedAtMs) ? analysedAtMs : undefined;

  const remaining = () => Math.max(500, BUDGET.globalMs - (Date.now() - startedAt));
  const perSource = () => Math.min(BUDGET.perSourceMs, remaining());
  const siteSource = () => Math.min(BUDGET.siteMs, remaining());

  const providerScoped = Boolean(input.providerSuffix);
  const skipMetered =
    Boolean(options.skipMetered) ||
    Boolean(options.transport?.skipMetered) ||
    hasRecordingContext();

  const readOk = <T>(result: CollectorResult<unknown> | undefined): T | undefined =>
    isOk(result) ? (result.data as T) : undefined;

  const nodes: CollectorNode[] = [
    {
      source: 'dns',
      dependsOn: [],
      sourceUrl: 'https://dns.google/resolve',
      timeoutMs: perSource,
      run: async (_settled, budgetMs) => ({
        facts: await collectDns(input.domain, budgetMs),
      }),
    },
    {
      source: 'rdap',
      dependsOn: [],
      timeoutMs: perSource,
      skip: () =>
        providerScoped
          ? `Registration belongs to ${input.providerSuffix?.provider}, not to this name`
          : null,
      run: (_settled, budgetMs) => collectRdap(input.domain, input.suffix, budgetMs, referenceNow),
    },
    {
      source: 'pricing',
      dependsOn: [],
      skip: () =>
        providerScoped
          ? `This name has no registry price: it was issued by ${input.providerSuffix?.provider}`
          : null,
      run: async () => collectPricing(input.suffix),
    },
    {
      source: 'checkmail',
      dependsOn: [],
      timeoutMs: () => Math.min(BUDGET.checkmailMs, remaining()),
      skip: () =>
        skipMetered ? 'Metered source, not queried during a recorded or replayed run' : null,
      run: (_settled, budgetMs) => collectCheckMail(input.domain, budgetMs),
    },
    {
      source: 'whois',
      dependsOn: ['rdap'],
      timeoutMs: () => Math.min(BUDGET.whoisMs, remaining()),
      skip: (settled) => {
        if (providerScoped) {
          return `Registration belongs to ${input.providerSuffix?.provider}, not to this name`;
        }
        const rdapResult = settled.rdap;
        const rdapAnswered =
          rdapResult?.status !== 'timeout' && rdapResult?.status !== 'rate_limited';
        const whoisApplies = rdapResult?.status === 'unsupported' || !rdapAnswered;
        return whoisApplies
          ? null
          : `The .${input.suffix} registry publishes RDAP, which was used instead`;
      },
      run: (_settled, budgetMs) => collectWhois(input.domain, input.suffix, budgetMs, referenceNow),
    },
    {
      source: 'mail',
      dependsOn: ['dns'],
      sourceUrl: 'https://dns.google/resolve',
      timeoutMs: perSource,
      run: async (settled, budgetMs) => ({
        facts: await collectMail(input.domain, readOk<DnsFacts>(settled.dns), budgetMs),
      }),
    },
    {
      source: 'site',
      dependsOn: ['dns'],
      sourceUrl: `https://${input.domain}/`,
      timeoutMs: siteSource,
      run: async (settled, budgetMs) => ({
        facts: await collectSite(input.domain, readOk<DnsFacts>(settled.dns), budgetMs),
      }),
    },
    {
      source: 'signup',
      dependsOn: ['dns'],
      timeoutMs: () => Math.min(BUDGET.signupMs, remaining()),
      run: async (settled, budgetMs) => {
        const dnsFacts = readOk<DnsFacts>(settled.dns);
        const spf = findSpfRecord(dnsFacts?.txt);
        return {
          facts: await collectSignup(input.domain, dnsFacts, spf, budgetMs),
        };
      },
    },
  ];

  const { results, sources } = await runCollectorDag(nodes, {
    order: SOURCE_ORDER,
    onSource: options.onSource,
  });

  const dns = readOk<DnsFacts>(results.dns);
  const rdap = readOk<RegistrationFacts>(results.rdap);
  const whois = readOk<RegistrationFacts>(results.whois);
  const mail = readOk<MailFacts>(results.mail);
  const pricing = readOk<PricingFacts>(results.pricing);
  const site = readOk<SiteFacts>(results.site);
  const checkmail = readOk<CheckMailFacts>(results.checkmail);
  const signup = readOk<SignupFacts>(results.signup);

  // One field regardless of protocol, so every registration signal reads the same shape.
  const registration = rdap ?? whois;

  const facts: DomainFacts = {
    meta: {
      domain: input.domain,
      suffix: input.suffix,
      label: input.label,
      submittedHost: input.submittedHost,
      fromEmailAddress: input.fromEmailAddress,
      providerSuffix: input.providerSuffix,
      relayDomain: input.relayDomain,
      vettedSuffix: input.vettedSuffix,
      analysedAt,
    },
    registration,
    dns,
    mail,
    signup,
    registrarDefault: detectRegistrarDefault(registration, dns, signup),
    delegation: inspectDelegation(input.domain, registration, dns),
    pricing,
    site,
    checkmail,
    name: nameFacts(input.label),
    sources,
  };

  return {
    domain: input.domain,
    submittedHost: input.submittedHost,
    fromEmailAddress: input.fromEmailAddress,
    analysedAt,
    elapsedMs: Date.now() - startedAt,
    facts,
    score: score(facts, options.policy),
  };
}
