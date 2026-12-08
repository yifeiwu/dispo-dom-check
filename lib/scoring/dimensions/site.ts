import { ageDays, sourceUrlFor } from '../../facts';
import { fixed, type ScoredHeuristic } from '../registry';

/**
 * Site existence.
 */
export const SITE_SIGNALS: readonly ScoredHeuristic[] = [
  {
    kind: 'scored',
    id: 'site.substantive_content',
    dimension: 'site',
    axis: 'establishment',
    sources: ['site'],
    label: 'Serves a real website',
    rationale:
      'A working site with a title, a meaningful amount of readable content and somewhere else to go on the same domain is something someone built. Answering the narrow question of whether this domain does anything other than receive mail is the whole purpose of the site probe. The navigation requirement is what separates a website from a page: a title and five hundred characters describe a farm\u2019s landing page exactly as well as a small business\u2019s homepage, and 200 of the 467 abuse pages that used to earn this had no internal link at all. Nothing is paid for having links, which would be a credit for markup the domain writes about itself; the credit is simply withheld from a page that offers nowhere to go.',
    weight: (cfg) => fixed(cfg.site.substantiveContent),
    evaluate(facts, cfg) {
      if (!facts.site?.substantive) return null;
      const paths = facts.site.internalPaths ?? 0;
      const reach =
        paths > 0
          ? `${paths} further ${paths === 1 ? 'page' : 'pages'} on this domain`
          : 'enough content to settle it without readable navigation';
      return {
        points: cfg.site.substantiveContent,
        evidence: `Returns ${facts.site.status} with roughly ${facts.site.contentLength} characters of readable content, linking to ${reach}`,
        sourceUrl: facts.site.finalUrl,
      };
    },
  },
  {
    kind: 'scored',
    id: 'site.hosted_platform',
    dimension: 'site',
    axis: 'establishment',
    sources: ['site', 'dns'],
    label: 'Served by a website platform under a paid plan',
    rationale:
      'A credit withdrawn in 1.2.0 and reinstated in 1.6.0 against a different observation. The old one classified the destination of an apex CNAME, which is a record the domain writes about itself: pointing a name at a platform requires no account with it, so the credit priced an intention. This one is paid only where the platform answered — its own response headers or asset CDN in the page — *and* the domain resolves into address space the platform publishes for custom domains. That second half is the part a domain cannot arrange alone, because the platform has to route the name and it routes names attached to accounts. None of the platforms this can match attaches a custom domain on a free tier, so the routing is evidence somebody is paying. Costs no request: both halves are read from the page already fetched and the addresses already resolved.',
    weight: (cfg) => fixed(cfg.site.hostedPlatform),
    evaluate(facts, cfg) {
      const platform = facts.site?.platform;
      if (!platform) return null;
      if (platform.confirmation !== 'served_and_addressed') return null;
      if (!platform.paidCustomDomain) return null;
      return {
        points: cfg.site.hostedPlatform,
        evidence: `${platform.provider} is serving this domain from its own address space, which it routes for custom domains on a paid plan (matched on ${platform.matchedOn})`,
        sourceUrl: facts.site?.finalUrl,
      };
    },
  },
  {
    kind: 'scored',
    id: 'site.parked',
    dimension: 'site',
    axis: 'establishment',
    sources: ['site'],
    label: 'Parked or placeholder page',
    rationale:
      'Parking means the domain is held rather than used. Detecting it from the nameservers is more reliable than from page content, since a parked domain must delegate DNS to the parking operator.',
    weight: (cfg) => fixed(cfg.site.parked),
    evaluate(facts, cfg) {
      if (!facts.site?.parked) return null;
      return {
        points: cfg.site.parked,
        evidence: facts.site.parkingEvidence ?? 'The domain serves a parking or placeholder page',
      };
    },
  },
  {
    kind: 'scored',
    id: 'site.no_address_when_young',
    dimension: 'site',
    axis: 'establishment',
    sources: ['dns', 'rdap', 'whois'],
    label: 'No web host on a very new domain',
    rationale:
      'A brand new domain with no web host at all has had nothing built on it yet. This is scored only while the domain is new, because a long-established domain with no website is a perfectly ordinary mail-only setup.',
    weight: (cfg) => fixed(cfg.site.noAddressWhenYoung.points),
    evaluate(facts, cfg) {
      if (!facts.dns) return null;
      if (facts.dns.a.length > 0 || facts.dns.aaaa.length > 0) return null;
      const age = ageDays(facts);
      if (age === null || age >= cfg.site.noAddressWhenYoung.underDays) return null;
      return {
        points: cfg.site.noAddressWhenYoung.points,
        evidence: `No A or AAAA record on a domain only ${age} days old`,
        sourceUrl: sourceUrlFor(facts, 'dns'),
      };
    },
  },
];
