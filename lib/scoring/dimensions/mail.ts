import { sourceUrlFor } from '../../facts';
import { describeVmcFailure } from '../../data/bimi-authorities';
import { fixed, type ScoredHeuristic } from '../registry';
import { isReceiveOnlySpf } from './helpers';

/**
 * Mail posture: scored on third-party-confirmed records and affirmative misconfigurations.
 */
export const MAIL_SIGNALS: readonly ScoredHeuristic[] = [
  {
    kind: 'scored',
    id: 'mail.commercial_rua',
    dimension: 'mail',
    axis: 'establishment',
    sources: ['mail'],
    label: 'DMARC reports sent to a confirmed commercial vendor',
    rationale:
      'Paying a vendor to process aggregate reports means an organisation actively runs a mail programme. Naming one costs nothing, so the credit is paid only where the vendor confirms the domain: RFC 7489 requires an external report destination to authorise the sender in its own zone, and only the vendor can publish that record. A vendor that has not vouched for the domain earns nothing, and a check the resolver could not complete earns nothing either, since silence is not a refusal. Absence is never a penalty, because sophisticated operators frequently self-host reporting.',
    weight: (cfg) => fixed(cfg.mail.commercialRua),
    evaluate(facts, cfg) {
      const vendor = facts.mail?.dmarcRuaCommercialVendor;
      if (!vendor) return null;
      if (facts.mail?.dmarcRuaVerified !== true) {
        return {
          points: 0,
          evidence: `Aggregate reports are addressed to ${vendor}, which has not published the record authorising this domain to report to it, so the arrangement could not be confirmed`,
          sourceUrl: sourceUrlFor(facts, 'dns'),
        };
      }
      return {
        points: cfg.mail.commercialRua,
        evidence: `${vendor} publishes the record authorising this domain to send aggregate reports to it`,
        sourceUrl: sourceUrlFor(facts, 'dns'),
      };
    },
  },
  {
    kind: 'scored',
    id: 'mail.bimi',
    dimension: 'mail',
    axis: 'establishment',
    sources: ['mail'],
    label: 'Verified Mark Certificate',
    rationale:
      'A credit withdrawn in 1.3.0 and reinstated in 1.6.0 with the missing half supplied. The old one paid +8 for a TXT record beginning with `v=BIMI1`, never fetched the Verified Mark Certificate the record points at, and so priced a pointer to nothing. This one fetches it and verifies it: the chain has to be current, cover this exact domain, verify link by link, and terminate at a key a Mark Verifying Authority is known to sign with. Nothing less would do, because a certificate naming DigiCert as its issuer takes a second to generate — only the key check distinguishes that from the real thing. What a genuine certificate establishes is a registered trademark, proof of control over it, and about a thousand dollars a year. A record whose certificate is missing, expired, borrowed from another domain or self-signed earns exactly nothing, which is the difference between this signal and the one it replaces.',
    weight: (cfg) => fixed(cfg.mail.bimi),
    evaluate(facts, cfg) {
      const bimi = facts.mail?.bimi;
      if (!bimi?.record) return null;
      if (!bimi.verified) {
        return {
          points: 0,
          evidence: `Publishes a BIMI record, but the mark could not be verified: ${describeVmcFailure(bimi.failure, bimi.failureDetail)}`,
          sourceUrl: bimi.certificateUrl ?? sourceUrlFor(facts, 'dns'),
        };
      }
      return {
        points: cfg.mail.bimi,
        evidence: `${bimi.issuer} issued a Verified Mark Certificate to ${bimi.markHolder ?? 'this domain'}, and it verifies against this domain`,
        sourceUrl: bimi.certificateUrl,
      };
    },
  },
  {
    kind: 'scored',
    id: 'mail.spf_permit_all',
    dimension: 'mail',
    axis: 'establishment',
    sources: ['mail'],
    label: 'SPF authorises the entire internet',
    rationale:
      'An SPF record ending in a permissive catch-all authorises anyone to send as this domain. No competent operator publishes that, so unlike a missing record it is affirmative evidence of carelessness.',
    weight: (cfg) => fixed(cfg.mail.spfPermitAll),
    evaluate(facts, cfg) {
      if (facts.mail?.spfAllQualifier !== '+all') return null;
      return {
        points: cfg.mail.spfPermitAll,
        evidence: 'SPF ends in +all, authorising any host to send as this domain',
        sourceUrl: sourceUrlFor(facts, 'dns'),
      };
    },
  },
  {
    kind: 'scored',
    id: 'mail.no_spf_with_site',
    dimension: 'mail',
    axis: 'establishment',
    sources: ['mail', 'site'],
    label: 'Mail and a live site but no SPF at all',
    rationale:
      'A domain running both mail and a website with no sending policy at all is unusual enough to note. The pairing is what matters: a missing SPF record on its own is never penalised.',
    weight: (cfg) => fixed(cfg.mail.liveSiteWithoutSpf),
    evaluate(facts, cfg) {
      if (!facts.dns || facts.dns.mx.length === 0) return null;
      if (!facts.site?.substantive) return null;
      if (facts.mail?.spf) return null;
      return {
        points: cfg.mail.liveSiteWithoutSpf,
        evidence: 'Mail and a live site are configured but no SPF policy is published',
        sourceUrl: sourceUrlFor(facts, 'dns'),
      };
    },
  },
  {
    kind: 'scored',
    id: 'mail.receive_only_spf',
    dimension: 'mail',
    axis: 'capability',
    sources: ['dns', 'mail', 'site'],
    label: 'Inbound mail configured while SPF forbids all sending',
    rationale:
      'A defensive `v=spf1 -all` is good practice on a parked or non-mail domain that accepts nothing. Published alongside active mail exchangers on a domain serving no website, it states in the domain\u2019s own zone that inbound mail is open while no host anywhere is authorised to send a reply — the exact shape of a mailbox configured solely to collect verification messages.',
    weight: (cfg) => fixed(cfg.mail.receiveOnlySpf),
    evaluate(facts, cfg) {
      if (!facts.dns || facts.dns.mx.length === 0) return null;
      if (facts.site?.substantive) return null;
      if (!isReceiveOnlySpf(facts.mail?.spf)) return null;
      return {
        points: cfg.mail.receiveOnlySpf,
        evidence:
          'Inbound mail is configured while the SPF policy authorises no sender at all, with no website served',
        sourceUrl: sourceUrlFor(facts, 'dns'),
      };
    },
  },
];
