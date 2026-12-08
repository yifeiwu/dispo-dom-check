import { sourceUrlFor } from '../../facts';
import { fixed, spanning, type ScoredHeuristic } from '../registry';

/**
 * Signup capability: the primary dimension.
 */
export const SIGNUP_SIGNALS: readonly ScoredHeuristic[] = [
  {
    kind: 'scored',
    id: 'signup.temp_mail',
    dimension: 'signup',
    axis: 'capability',
    sources: ['signup'],
    dispositiveDisposable: true,
    label: 'Mail handled by a throwaway-inbox service',
    rationale:
      'A domain whose mail exchangers belong to a temp-mail service exists to hand out disposable addresses. This is the closest thing to conclusive evidence of signup abuse the model can obtain without a reputation feed, because no legitimate organisation routes its mail to a throwaway-inbox provider.',
    weight: (cfg) => fixed(cfg.signup.tempMail),
    evaluate(facts, cfg) {
      if (facts.signup?.class !== 'temp_mail') return null;
      if (facts.signup.matchedAddress) return null;
      const via = facts.signup.matchedVia;
      const host = facts.signup.matchedHost;
      const provider = facts.signup.provider;
      const evidence =
        via === 'cname'
          ? `Mail exchanger ${host} is a CNAME onto a host belonging to ${provider}`
          : via === 'spf'
            ? `SPF includes ${host}, which ${provider} publishes for custom domains`
            : via === 'ns'
              ? `Nameservers include ${host}, which ${provider} publishes for custom domains`
              : `Mail exchanger ${host} belongs to ${provider}`;
      return {
        points: cfg.signup.tempMail,
        evidence,
        sourceUrl: sourceUrlFor(facts, 'dns'),
      };
    },
  },
  {
    kind: 'scored',
    id: 'signup.temp_mail_endpoint',
    dimension: 'signup',
    axis: 'capability',
    sources: ['signup'],
    dispositiveDisposable: true,
    label: 'Mail delivered to a throwaway-inbox service at its published address',
    rationale:
      'The signal above can only see an operator who points a domain at a hostname the service owns, and the custom-domain products these services sell do the opposite: they instruct the customer to publish a mail exchanger inside their own zone and give it an A record pointing at the provider. Every such domain is invisible to a table of provider hostnames however long that table grows, which is why the fingerprint matched none of the 123 domains the holdout labels disposable. The address behind the exchanger is what the arrangement cannot disguise, because one server takes the mail for every domain in the pool.',
    weight: (cfg) => fixed(cfg.signup.tempMail),
    evaluate(facts, cfg) {
      if (facts.signup?.class !== 'temp_mail' || !facts.signup.matchedAddress) return null;
      return {
        points: cfg.signup.tempMail,
        evidence: `Mail exchanger ${facts.signup.matchedHost} names this domain's own zone but resolves to ${facts.signup.matchedAddress}, an address ${facts.signup.provider} publishes for custom domains`,
        sourceUrl: sourceUrlFor(facts, 'dns'),
      };
    },
  },
  {
    kind: 'scored',
    id: 'signup.disposable_token',
    dimension: 'signup',
    axis: 'capability',
    sources: ['dns', 'mail'],
    dispositiveDisposable: true,
    label: 'Ownership token for a throwaway-inbox service',
    rationale:
      'A service selling custom domains has to confirm the person configuring one controls it, and the cheapest proof is a token published in the apex TXT set. The record then names the service the domain is enrolled with, and it survives everything else being disguised: the domain can be bought anywhere, hosted anywhere and given a mail exchanger inside its own zone, and the string is still there. It is read out of a record the analysis already fetches, so it costs nothing.',
    weight: (cfg) => fixed(cfg.signup.tempMail),
    evaluate(facts, cfg) {
      const providers = facts.mail?.disposableVerification ?? [];
      if (providers.length === 0) return null;
      return {
        points: cfg.signup.tempMail,
        evidence: `The domain publishes a domain-ownership token for ${providers.join(', ')}, a throwaway-inbox service`,
        sourceUrl: sourceUrlFor(facts, 'dns'),
      };
    },
  },
  {
    kind: 'scored',
    id: 'signup.disposable_declared',
    dimension: 'signup',
    axis: 'capability',
    sources: ['site'],
    dispositiveDisposable: true,
    label: 'The site names itself a throwaway-inbox service',
    rationale:
      'The three signals above all identify a customer of a disposable-mail service — an exchanger belonging to one, an exchanger resolving into one\u2019s address pool, a token published for one. A provider\u2019s own domain routes mail to its own infrastructure and publishes nothing for anyone else, so it is invisible to all of them while genuinely holding the age, the records and the working website that those facts credit. What it cannot hide is the shopfront: a service selling throwaway inboxes has to be found by the people who want one, so it advertises the product in its page title. That is read off the page the site probe already fetched, so it costs no request. Nothing is inferred from a page merely discussing disposable mail, which is why only the title is matched and only phrases naming the product qualify.',
    weight: (cfg) => fixed(cfg.signup.tempMail),
    evaluate(facts, cfg) {
      const phrase = facts.site?.declaredDisposable;
      if (!phrase) return null;
      return {
        points: cfg.signup.tempMail,
        evidence: `The site titles itself \u201C${facts.site?.title}\u201D, naming itself a disposable-mail service`,
        sourceUrl: facts.site?.finalUrl,
      };
    },
  },
  {
    kind: 'scored',
    id: 'signup.wildcard_mx',
    dimension: 'signup',
    axis: 'capability',
    sources: ['signup'],
    label: 'Every subdomain receives mail',
    rationale:
      'This is the only observation in the model that watches the capability the dimension is named for rather than inferring it from who runs the mailbox. A wildcard MX means names nobody created still receive mail, so a single registration yields an unbounded supply of deliverable addresses at no further cost — which is what the throwaway-inbox services tell their custom-domain users to configure, in as many words, so that any subdomain works automatically. A legitimate operator can publish one too, which is why the weight sits mostly in the conjunction with youth and an absent website rather than here.',
    weight: (cfg) => fixed(cfg.signup.wildcardMx),
    evaluate(facts, cfg) {
      const hosts = facts.signup?.wildcardMx?.hosts ?? [];
      if (hosts.length === 0) return null;
      return {
        points: cfg.signup.wildcardMx,
        evidence: `Subdomains that do not exist still resolve to mail exchangers (${hosts.join(', ')}), so any address at this domain can receive mail`,
        sourceUrl: sourceUrlFor(facts, 'dns'),
      };
    },
  },
  {
    kind: 'scored',
    id: 'signup.free_routing',
    dimension: 'signup',
    axis: 'capability',
    sources: ['signup'],
    label: 'Free unlimited-alias mail routing on a custom domain',
    rationale:
      'Free custom-domain routing gives catch-all delivery and unlimited aliases at zero marginal cost, which is exactly the capability mass account creation requires. Hobbyists and privacy-minded individuals use these services on domains they have held for years, so on its own this is only a moderate signal. What makes it decisive is the conjunction with youth and an absent website, and most of the weight is held there rather than here.',
    weight: (cfg) => fixed(cfg.signup.freeRouting),
    evaluate(facts, cfg) {
      if (facts.signup?.class !== 'free_routing') return null;
      const corroboration =
        facts.signup.corroboration && facts.signup.corroboration.length > 0
          ? `. Corroborated: ${facts.signup.corroboration.join('; ')}`
          : '';
      return {
        points: cfg.signup.freeRouting,
        evidence: `Mail routed through ${facts.signup.provider} via ${facts.signup.matchedHost}${corroboration}`,
        sourceUrl: sourceUrlFor(facts, 'dns'),
      };
    },
  },
  {
    kind: 'scored',
    id: 'signup.ambiguous_routing',
    dimension: 'signup',
    axis: 'capability',
    sources: ['signup'],
    label: 'Mail hosted where a free unlimited-alias product and a paid mailbox share exchangers',
    rationale:
      'Some providers put their free catch-all custom-domain product and their paid per-seat mailbox on the same mail exchangers, so DNS cannot tell which the domain is on. Treating that as free unlimited-alias routing concentrates false positives on paying small businesses; treating it as unmatched drops the free-tier farms. This is the remaining class: a modest penalty for a real capability that cannot be confirmed as free, and it does not fire the young-and-siteless conjunction that does most of free-routing\'s work.',
    weight: (cfg) => fixed(cfg.signup.ambiguousRouting),
    evaluate(facts, cfg) {
      if (facts.signup?.class !== 'ambiguous_routing') return null;
      return {
        points: cfg.signup.ambiguousRouting,
        evidence: `Mail exchanger ${facts.signup.matchedHost} belongs to ${facts.signup.provider}, whose free and paid tiers cannot be distinguished from DNS`,
        sourceUrl: sourceUrlFor(facts, 'dns'),
      };
    },
  },
  {
    kind: 'scored',
    id: 'signup.forwarder',
    dimension: 'signup',
    axis: 'capability',
    sources: ['signup'],
    label: 'Mail handled by an alias forwarding service',
    rationale:
      'Alias forwarders issue unlimited addresses that land in one mailbox, which is ideal for multi-account creation but is also a legitimate privacy practice. This is surfaced as a flag for the consumer to apply their own policy to, rather than treated as evidence of abuse.',
    weight: (cfg) => fixed(cfg.signup.forwarder),
    evaluate(facts, cfg) {
      if (facts.signup?.class !== 'forwarder') return null;
      return {
        points: cfg.signup.forwarder,
        evidence: `Mail exchanger ${facts.signup.matchedHost} belongs to ${facts.signup.provider}`,
        sourceUrl: sourceUrlFor(facts, 'dns'),
      };
    },
  },
  {
    kind: 'scored',
    id: 'signup.paid_tenant',
    dimension: 'signup',
    axis: 'establishment',
    sources: ['signup'],
    label: 'Mail hosted on a paid business mail tenant',
    rationale:
      'Per-seat business mail costs money for every mailbox, which is the opposite of the economics an account farm needs. Publishing the exchanger proves nothing by itself, since pointing MX at a suite requires no account with it; what the credit rests on is that mail arriving there without a tenancy behind it is rejected, so an operator who has to receive verification messages cannot fake it. That holds only for the exchanger delivery is attempted at, so a paid name sitting behind a preferred one earns nothing. The bonus is small because the major suites offer trials and cheap entry tiers that an abuser can reach.',
    weight: (cfg) => fixed(cfg.signup.paidTenant),
    evaluate(facts, cfg) {
      const tenantSuffix = facts.meta.providerSuffix?.impliesPaidTenant;
      if (facts.signup?.class !== 'paid_tenant' && !tenantSuffix) return null;
      return {
        points: cfg.signup.paidTenant,
        evidence: tenantSuffix
          ? `Name issued under a ${facts.meta.providerSuffix?.provider}, which requires a paid subscription`
          : `Mail hosted on ${facts.signup?.provider}`,
        sourceUrl: sourceUrlFor(facts, 'dns'),
      };
    },
  },
  {
    kind: 'scored',
    id: 'signup.checkmail',
    dimension: 'signup',
    axis: 'capability',
    sources: ['checkmail'],
    label: 'Third-party reputation verdict',
    rationale:
      'Every other signal here reads what the domain publishes about itself, which cannot see abuse history: a name registered minutes ago looks identical whether or not its operator has burned a thousand others. A commercial reputation service watches signups across its own customers and catches new disposable operators within minutes of them appearing, so it reaches the one thing this model has no way to observe. It is also the one judgement here made by somebody else, by means that cannot be inspected or reproduced, which is why only the disposable verdict and the risk score are priced and the vendor\u2019s own block recommendation is not.',
    weight: (cfg) =>
      spanning(
        [
          cfg.signup.tempMail + Math.min(...cfg.checkmail.riskTiers.map((tier) => tier.points)),
          cfg.checkmail.clean,
        ],
        'by disposable verdict and risk tier; a clean answer credits 1',
      ),
    evaluate(facts, cfg) {
      const verdict = facts.checkmail;
      if (!verdict) return null;

      const about = verdict.baseDomain ? ` (answered for ${verdict.baseDomain})` : '';
      const tier = cfg.checkmail.riskTiers.find((entry) => verdict.risk >= entry.atLeast);
      const riskPoints = tier?.points ?? 0;

      if (verdict.disposable) {
        const operator = verdict.provider ? ` operated by ${verdict.provider}` : '';
        return {
          points: cfg.signup.tempMail + riskPoints,
          evidence: `Check-Mail classes this as a disposable-mail domain${operator}, at risk ${verdict.risk} of 100${about}`,
          sourceUrl: sourceUrlFor(facts, 'checkmail'),
        };
      }

      if (riskPoints !== 0) {
        const why = verdict.text ? `: ${verdict.text}` : '';
        return {
          points: riskPoints,
          evidence: `Check-Mail scores this domain at risk ${verdict.risk} of 100${why}${about}`,
          sourceUrl: sourceUrlFor(facts, 'checkmail'),
        };
      }

      return {
        points: cfg.checkmail.clean,
        evidence: `Check-Mail knows nothing against this domain, at risk ${verdict.risk} of 100${about}`,
        sourceUrl: sourceUrlFor(facts, 'checkmail'),
      };
    },
  },
];
