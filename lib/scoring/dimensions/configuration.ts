import { sourceUrlFor } from '../../facts';
import { isAtOrUnder } from '../../hostname';
import { fixed, spanning, type ScoredHeuristic } from '../registry';
import { RECORD_CLASSES, zoneBelongsToPlatform } from './helpers';

/**
 * Configuration effort.
 */
export const CONFIGURATION_SIGNALS: readonly ScoredHeuristic[] = [
  {
    kind: 'scored',
    id: 'configuration.record_breadth',
    dimension: 'configuration',
    axis: 'establishment',
    sources: ['dns'],
    label: 'Breadth of configured DNS records',
    rationale:
      'A zone accumulates records as a real organisation uses it: a name that resolves, a conventional www, a mail host, mail exchangers. Breadth is the best available proxy for a human having set this domain up for a purpose beyond receiving mail. Only records that point at a host are counted, since a zone can be filled with TXT records saying anything at no cost.',
    weight: (cfg) =>
      spanning(
        [
          cfg.configuration.mailOnlyZone,
          RECORD_CLASSES.length * cfg.configuration.recordBreadthPerClass,
        ],
        `${cfg.configuration.recordBreadthPerClass} per record class, and ${cfg.configuration.mailOnlyZone} for mail and nothing else`,
      ),
    evaluate(facts, cfg) {
      if (!facts.dns) return null;
      if (zoneBelongsToPlatform(facts)) return null;
      const classes = RECORD_CLASSES.filter((entry) => entry.present(facts)).map(
        (entry) => entry.label,
      );

      const nonMailClasses = ['web host', 'www'];
      const mailOnly =
        facts.dns.mx.length > 0 && !classes.some((label) => nonMailClasses.includes(label));
      if (mailOnly) {
        return {
          points: cfg.configuration.mailOnlyZone,
          evidence: 'The zone carries mail records and nothing else at all',
          sourceUrl: sourceUrlFor(facts, 'dns'),
        };
      }
      if (classes.length === 0) return null;

      return {
        points: classes.length * cfg.configuration.recordBreadthPerClass,
        evidence: `Zone carries ${classes.length} record ${classes.length === 1 ? 'class' : 'classes'}: ${classes.join(', ')}`,
        sourceUrl: sourceUrlFor(facts, 'dns'),
      };
    },
  },
  {
    kind: 'scored',
    id: 'configuration.title_matches_domain',
    dimension: 'configuration',
    axis: 'establishment',
    sources: ['site'],
    label: 'Site branding matches the domain name',
    rationale:
      'A real business names its site after its domain. A farm domain either serves nothing or serves a generic page unrelated to its own name.',
    weight: (cfg) => fixed(cfg.configuration.titleMatchesDomain),
    evaluate(facts, cfg) {
      if (!facts.site?.titleMatchesDomain) return null;
      return {
        points: cfg.configuration.titleMatchesDomain,
        evidence: `The page title refers to the domain's own name`,
        sourceUrl: facts.site.finalUrl,
      };
    },
  },
  {
    kind: 'scored',
    id: 'configuration.unbacked_in_zone_ns',
    dimension: 'configuration',
    axis: 'establishment',
    sources: ['dns', 'rdap', 'whois'],
    label: 'Zone claims in-zone nameservers while delegated externally',
    rationale:
      'When a domain is delegated at the registry to external nameservers while the zone itself answers with apex NS records inside its own namespace, the zone is being served from a generic multi-domain template rather than configured for this registration. Bulk DNS responders stamp `ns1.<domain>` onto every zone pointed at them to avoid maintaining per-domain records.',
    weight: (cfg) => fixed(cfg.configuration.unbackedInZoneNs),
    evaluate(facts, cfg) {
      if (zoneBelongsToPlatform(facts)) return null;
      const regNs = facts.registration?.nameservers ?? [];
      const zoneNs = facts.dns?.ns ?? [];
      if (regNs.length === 0 || zoneNs.length === 0) return null;
      const domain = facts.meta.domain;
      const regAllExternal = regNs.every((host) => !isAtOrUnder(host, domain));
      const inZone = zoneNs.find((host) => isAtOrUnder(host, domain));
      if (!regAllExternal || !inZone) return null;
      return {
        points: cfg.configuration.unbackedInZoneNs,
        evidence: `The zone claims in-zone nameserver ${inZone} while the registration delegates to ${regNs[0]}`,
        sourceUrl: sourceUrlFor(facts, 'dns'),
      };
    },
  },
];
