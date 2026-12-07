import type { DomainFacts, DnsFacts, MailFacts, SiteFacts } from '@/lib/facts';
import { nameFacts } from '@/lib/scoring/signals';

/**
 * Fixtures are raw facts snapshots, which is the point of separating collection from scoring: a weight
 * change can be re-tested offline with no network and no risk of a source having changed underneath the
 * test.
 *
 * Each fixture describes a *profile* rather than a particular domain, and uses reserved example names, so
 * the labelled benchmark stays a genuine holdout. Nothing measured from it is encoded here.
 */

const NOW = '2026-06-01T00:00:00.000Z';

function daysAgo(days: number): string {
  return new Date(Date.parse(NOW) - days * 86_400_000).toISOString();
}

function yearsAhead(years: number): string {
  return new Date(Date.parse(NOW) + years * 31_557_600_000).toISOString();
}

const EMPTY_DNS: DnsFacts = {
  a: [],
  aaaa: [],
  ns: [],
  mx: [],
  txt: [],
  wwwExists: false,
  mailHostExists: false,
  dnssecValidated: false,
  resolver: 'test resolver',
};

const EMPTY_MAIL: MailFacts = {
  spfIncludes: [],
  spfPaidSenders: [],
  dmarcStrictAlignment: false,
  dmarcRua: [],
  dkimSelectors: [],
  dkimKeys: [],
  saasVendors: [],
};

const NO_SITE: SiteFacts = {
  reachable: false,
  redirectedOffDomain: false,
  substantive: false,
  parked: false,
  titleMatchesDomain: false,
};

const LIVE_SITE: SiteFacts = {
  reachable: true,
  status: 200,
  finalUrl: 'https://example.com/',
  title: 'Example',
  contentLength: 4200,
  substantive: true,
  parked: false,
  titleMatchesDomain: true,
  redirectedOffDomain: false,
};

/**
 * Every source answered, so a fixture exercises band logic rather than the confidence floor.
 *
 * WHOIS is skipped rather than answered, which is the normal case: RDAP answered for these profiles, and
 * the port-43 collector runs only where it did not.
 *
 * The reputation lookup is `unsupported` for the same kind of reason: most fixtures carry no
 * `checkmail` facts, and a source claiming `ok` beside no data would be a state the collector cannot
 * produce. The profiles that do carry a verdict override this entry along with the facts.
 */
const ALL_OK: DomainFacts['sources'] = [
  { source: 'dns', status: 'ok', elapsedMs: 10 },
  { source: 'rdap', status: 'ok', elapsedMs: 10 },
  { source: 'whois', status: 'skipped', reason: 'The registry publishes RDAP', elapsedMs: 0 },
  { source: 'mail', status: 'ok', elapsedMs: 10 },
  { source: 'signup', status: 'ok', elapsedMs: 10 },
  { source: 'pricing', status: 'ok', elapsedMs: 10 },
  { source: 'site', status: 'ok', elapsedMs: 10 },
  { source: 'checkmail', status: 'unsupported', reason: 'No API key is configured', elapsedMs: 0 },
];

/** Swaps the reputation entry to `ok`, for the profiles that carry a verdict. */
const withCheckMailAnswered = (sources: DomainFacts['sources']): DomainFacts['sources'] =>
  sources.map((source) =>
    source.source === 'checkmail'
      ? { source: 'checkmail', status: 'ok', elapsedMs: 40, sourceUrl: 'https://api.check-mail.org/v2/' }
      : source,
  );

/**
 * Attaches a Check-Mail verdict to any profile, keeping the facts and the source status in step.
 *
 * Written as a wrapper rather than as three more standalone profiles because the verdict is orthogonal
 * to everything else a fixture describes: what matters in these tests is how it combines with the
 * model's own conclusions, so the same verdict needs applying to profiles that already disagree.
 */
export function withCheckMail(
  profile: DomainFacts,
  verdict: Partial<DomainFacts['checkmail']> = {},
): DomainFacts {
  return {
    ...profile,
    checkmail: {
      disposable: false,
      risk: 3,
      block: false,
      valid: true,
      forwarder: false,
      ...verdict,
    },
    sources: withCheckMailAnswered(profile.sources),
  };
}

export function facts(overrides: Partial<DomainFacts> = {}): DomainFacts {
  const label = overrides.meta?.label ?? 'example';
  return {
    meta: {
      domain: 'example.com',
      suffix: 'com',
      label,
      submittedHost: 'example.com',
      fromEmailAddress: false,
      relayDomain: false,
      analysedAt: NOW,
      ...overrides.meta,
    },
    dns: EMPTY_DNS,
    mail: EMPTY_MAIL,
    site: NO_SITE,
    signup: { class: 'none', selfHosted: false },
    name: nameFacts(label),
    sources: ALL_OK,
    ...overrides,
  };
}

/**
 * The reference false-positive case: a legitimate low-traffic small business, more than a decade old, with
 * none of the modern mail hygiene. It has no DMARC, no DNSSEC and no vendor verification records.
 *
 * This profile is what forced the correlated-absence discount group and the rule that absent hygiene
 * records are never penalised on their own. If a change to the weights pushes this out of the established
 * band, the change is charging ordinary businesses for being unsophisticated.
 */
export const establishedSmallBusiness = (): DomainFacts =>
  facts({
    registration: {
      via: 'rdap',
      creation: daysAgo(4600),
      expiry: yearsAhead(0.6),
      statuses: ['clienttransferprohibited'],
      registrar: 'a mainstream registrar',
      nameservers: ['ns1.example.net', 'ns2.example.net'],
      // Redaction is the norm and must not be penalised, so the reference case has it.
      registrantIsPrivacyService: true,
    },
    dns: {
      ...EMPTY_DNS,
      a: ['203.0.113.10'],
      ns: ['ns1.example.net', 'ns2.example.net'],
      mx: [{ priority: 10, host: 'mail.example.com' }],
      txt: ['v=spf1 include:_spf.example.net ~all'],
      wwwExists: true,
      mailHostExists: true,
    },
    mail: { ...EMPTY_MAIL, spf: 'v=spf1 include:_spf.example.net ~all', spfIncludes: ['_spf.example.net'] },
    signup: { class: 'self_hosted', matchedHost: 'mail.example.com', selfHosted: true },
    pricing: { suffix: 'com', registration: 10.5, renewal: 11.2, renewalRatio: 1.07 },
    site: LIVE_SITE,
  });

/** Mail handled by a throwaway-inbox service: the closest thing to conclusive in this model. */
export const tempMailDomain = (): DomainFacts =>
  facts({
    registration: { via: 'rdap', creation: daysAgo(200), expiry: yearsAhead(0.5), statuses: [], nameservers: [], termYears: 1 },
    dns: {
      ...EMPTY_DNS,
      a: ['203.0.113.20'],
      mx: [{ priority: 10, host: 'mail.guerrillamail.com' }],
    },
    signup: {
      class: 'temp_mail',
      provider: 'a throwaway-inbox service',
      matchedHost: 'mail.guerrillamail.com',
      selfHosted: false,
    },
    pricing: { suffix: 'com', registration: 10.5, renewal: 11.2, renewalRatio: 1.07 },
  });

/**
 * The shape the hostname fingerprint above cannot see, and the reason it matched none of the 123
 * domains the holdout labels disposable.
 *
 * The mail exchanger names the domain's own zone, exactly as the throwaway-inbox services instruct
 * their custom-domain customers to configure it, so every table of provider hostnames reads this as an
 * ordinary self-hosted mail setup. What gives it away is the address the exchanger resolves to, which
 * is the one the provider publishes.
 */
export const inZoneTempMailDomain = (): DomainFacts =>
  facts({
    registration: { via: 'rdap', creation: daysAgo(200), expiry: yearsAhead(0.5), statuses: [], nameservers: [], termYears: 1 },
    dns: {
      ...EMPTY_DNS,
      a: ['203.0.113.20'],
      mx: [{ priority: 10, host: 'mx.example.com' }],
    },
    signup: {
      class: 'temp_mail',
      provider: 'TempMail.lol',
      matchedHost: 'mx.example.com',
      matchedAddress: '46.62.148.222',
      selfHosted: true,
    },
    pricing: { suffix: 'com', registration: 10.5, renewal: 11.2, renewalRatio: 1.07 },
  });

/**
 * A domain giving itself away in a record it published for an entirely different purpose.
 *
 * Nothing else here is incriminating: the mail exchanger is in-zone and unremarkable, the domain is
 * old enough and the price is mainstream. The ownership token is the whole finding, which is what makes
 * this the fixture for it.
 */
export const disposableTokenDomain = (): DomainFacts =>
  facts({
    registration: { via: 'rdap', creation: daysAgo(200), expiry: yearsAhead(0.5), statuses: [], nameservers: [], termYears: 1 },
    dns: {
      ...EMPTY_DNS,
      a: ['203.0.113.21'],
      mx: [{ priority: 10, host: 'mx.example.com' }],
      txt: ['tm-custom-domain-verification=8a1f2c'],
    },
    mail: { ...EMPTY_MAIL, disposableVerification: ['TempMail.lol'] },
    signup: { class: 'self_hosted', matchedHost: 'mx.example.com', selfHosted: true },
    pricing: { suffix: 'com', registration: 10.5, renewal: 11.2, renewalRatio: 1.07 },
  });

/**
 * A young domain serving nothing whose zone answers with mail exchangers for names nobody created, so
 * one registration yields an unbounded supply of deliverable addresses.
 */
export const wildcardMxDomain = (): DomainFacts =>
  facts({
    registration: { via: 'rdap', creation: daysAgo(21), expiry: yearsAhead(0.94), statuses: [], nameservers: [], termYears: 1 },
    dns: {
      ...EMPTY_DNS,
      ns: ['ns1.example.net'],
      mx: [{ priority: 10, host: 'mx.example.com' }],
    },
    signup: {
      class: 'self_hosted',
      matchedHost: 'mx.example.com',
      selfHosted: true,
      wildcardMx: { hosts: ['mx.example.com'] },
    },
    pricing: { suffix: 'com', registration: 10.5, renewal: 11.2, renewalRatio: 1.07 },
  });

/** The same zone, probed and found not to wildcard. A finding, and deliberately not a credit. */
export const probedNoWildcardDomain = (): DomainFacts => {
  const profile = wildcardMxDomain();
  profile.signup = { ...profile.signup!, wildcardMx: { hosts: [] } };
  return profile;
};

/**
 * A domain a website platform is genuinely serving, from the platform's own address space.
 *
 * Both halves are needed and neither is sufficient. The response markers say the platform answered; the
 * address says the platform routes this name, which it does for accounts and not for strangers.
 */
export const hostedPlatformDomain = (): DomainFacts => {
  const profile = establishedSmallBusiness();
  profile.dns = { ...profile.dns!, a: ['23.227.38.65'] };
  profile.site = {
    ...profile.site!,
    platform: {
      provider: 'Shopify',
      confirmation: 'served_and_addressed',
      paidCustomDomain: true,
      matchedOn: 'the x-shopid response header',
    },
  };
  return profile;
};

/**
 * The same evidence with the confirming half missing: the response looks like the platform, and the
 * domain resolves nowhere near it. Anyone can send a header.
 */
export const platformServedOnlyDomain = (): DomainFacts => {
  const profile = hostedPlatformDomain();
  profile.dns = { ...profile.dns!, a: ['203.0.113.10'] };
  profile.site = {
    ...profile.site!,
    platform: { ...profile.site!.platform!, confirmation: 'served' },
  };
  return profile;
};

/** A domain whose BIMI certificate verified to a Mark Verifying Authority. */
export const verifiedBimiDomain = (): DomainFacts => {
  const profile = establishedSmallBusiness();
  profile.mail = {
    ...profile.mail!,
    dmarcPolicy: 'reject',
    bimi: {
      record: true,
      certificateUrl: 'https://vmc.example.com/mark.pem',
      verified: true,
      issuer: 'DigiCert',
      markHolder: 'Example Trademark Holder',
    },
  };
  return profile;
};

/**
 * A BIMI record whose certificate did not verify. This is the shape the signal removed in 1.3.0 used to
 * pay +8 for, so it is the one a reinstatement is most likely to start crediting again by accident.
 */
export const unverifiedBimiDomain = (failure = 'no_certificate'): DomainFacts => {
  const profile = verifiedBimiDomain();
  profile.mail = {
    ...profile.mail!,
    bimi: { record: true, verified: false, failure },
  };
  return profile;
};

/** The account-farm profile: cheap suffix, first term, mail configured, nothing served. */
export const farmProfileDomain = (): DomainFacts =>
  facts({
    meta: {
      domain: 'example.sbs',
      suffix: 'sbs',
      label: 'signup4821',
      submittedHost: 'example.sbs',
      fromEmailAddress: false,
      relayDomain: false,
      analysedAt: NOW,
    },
    registration: { via: 'rdap', creation: daysAgo(21), expiry: yearsAhead(0.94), statuses: [], nameservers: [], termYears: 1 },
    dns: {
      ...EMPTY_DNS,
      mx: [{ priority: 10, host: 'route1.mx.cloudflare.net' }],
      ns: ['ns1.example.net'],
    },
    signup: {
      class: 'free_routing',
      provider: 'a free custom-domain routing service',
      matchedHost: 'route1.mx.cloudflare.net',
      corroboration: ['Mail exchanger resolves inside the provider\'s dedicated routing prefix'],
      selfHosted: false,
    },
    pricing: { suffix: 'sbs', registration: 1.6, renewal: 24, renewalRatio: 15 },
  });

/** A registrar's untouched DNS template plus bundled forwarding on a young mail-only domain. */
export const registrarDefaultFarm = (): DomainFacts => {
  const profile = farmProfileDomain();
  profile.registration = {
    ...profile.registration!,
    registrar: 'Namecheap, Inc.',
    registrarIanaId: '1068',
    nameservers: ['dns1.registrar-servers.com', 'dns2.registrar-servers.com'],
  };
  profile.dns = {
    ...profile.dns!,
    ns: ['dns1.registrar-servers.com', 'dns2.registrar-servers.com'],
    mx: [{ priority: 10, host: 'eforward1.registrar-servers.com' }],
  };
  profile.signup = {
    class: 'free_routing',
    provider: 'registrar free email forwarding',
    matchedHost: 'eforward1.registrar-servers.com',
    selfHosted: false,
  };
  profile.registrarDefault = {
    provider: 'Namecheap',
    nameserver: 'dns1.registrar-servers.com',
    forwardingMx: 'eforward1.registrar-servers.com',
  };
  return profile;
};

/**
 * Zoho Mail, whose free catch-all custom-domain product and paid mailbox share exchangers.
 *
 * This is the class `signup.free_routing` used to swallow, and the reason that signal concentrated
 * false positives on paying small businesses. It must not fire the young-and-siteless conjunction.
 */
export const zohoMailDomain = (): DomainFacts => {
  const profile = farmProfileDomain();
  profile.dns = { ...profile.dns!, mx: [{ priority: 10, host: 'mx.zoho.com' }] };
  profile.signup = {
    class: 'ambiguous_routing',
    provider: 'Zoho Mail',
    matchedHost: 'mx.zoho.com',
    matchedVia: 'mx',
    selfHosted: false,
  };
  return profile;
};

/**
 * A young domain doing the minimum that can be observed rather than asserted: it resolves, serves a
 * page, receives mail and publishes a bare sending policy.
 *
 * It carries an SPF record so that the pairing penalty for a live site with no policy at all fires in
 * neither this profile nor the one below, leaving the self-asserted records as the only difference
 * between them.
 */
export const modestNewBusiness = (): DomainFacts =>
  facts({
    registration: {
      via: 'rdap',
      creation: daysAgo(60),
      expiry: yearsAhead(0.84),
      statuses: [],
      registrar: 'a mainstream registrar',
      nameservers: ['ns1.example.net'],
      termYears: 1,
    },
    dns: {
      ...EMPTY_DNS,
      a: ['203.0.113.50'],
      ns: ['ns1.example.net'],
      mx: [{ priority: 10, host: 'mail.example.com' }],
      txt: ['v=spf1 -all'],
      wwwExists: true,
      mailHostExists: true,
    },
    mail: { ...EMPTY_MAIL, spf: 'v=spf1 -all' },
    signup: { class: 'self_hosted', matchedHost: 'mail.example.com', selfHosted: true },
    pricing: { suffix: 'com', registration: 10.5, renewal: 11.2, renewalRatio: 1.07 },
    site: LIVE_SITE,
  });

/**
 * The same domain, having also published every record the model stopped scoring in 1.3.0 and still
 * reports: five vendor verification strings, DKIM keys, an enforcing DMARC policy with strict alignment
 * and an explicit subdomain policy, a paid sending platform named in SPF, and a commercial reporting
 * vendor that has not vouched for it.
 *
 * BIMI and business services are absent because they are no longer collected. They were the withdrawn
 * credits whose records cost a lookup of their own, so they were deleted rather than left to be reported
 * unweighed, and there is nothing left to assert here.
 *
 * Every one of these is a string this domain publishes in its own zone, free to write and checked
 * against nobody, so the two profiles must score identically. If they ever diverge, the model has
 * grown a credit an account farmer can mint from a text editor.
 *
 * DNSSEC is deliberately not among them, and stayed out when it stopped scoring in 1.5.0. Adding it
 * would now cost nothing, which is the trap: it was demoted for being measurably flat on this
 * population, not for being assertable, and the resolver validates it either way. Listing it beside
 * records that are free to mint would file a true fact under the wrong reason, and the next person to
 * read this fixture would take the wrong lesson from it.
 */
export const selfAssertedRecords = (): DomainFacts => {
  const profile = modestNewBusiness();
  profile.dns = {
    ...profile.dns!,
    txt: [
      'v=spf1 include:sendgrid.net -all',
      'google-site-verification=Zm9ydHktdGhyZWUtY2hhcmFjdGVycy1vZi1iYXNlNjR1cmw',
      'facebook-domain-verification=c2l4dGVlbmNoYXJz',
      'stripe-verification=dGhpcyBpcyBub3QgYSByZWFsIHRva2Vu',
      'slack-domain-verification=bm9yIGlzIHRoaXMgb25l',
      'atlassian-domain-verification=bm9yIHRoaXMgb25lIGVpdGhlcg',
    ],
  };
  profile.mail = {
    ...profile.mail!,
    spf: 'v=spf1 include:sendgrid.net -all',
    spfAllQualifier: '-all',
    spfIncludes: ['sendgrid.net'],
    spfPaidSenders: ['SendGrid'],
    dmarc: 'v=DMARC1; p=reject; sp=reject; aspf=s; rua=mailto:reports@dmarcian.com',
    dmarcPolicy: 'reject',
    dmarcSubdomainPolicy: 'reject',
    dmarcStrictAlignment: true,
    dmarcRua: ['reports@dmarcian.com'],
    dmarcRuaCommercialVendor: 'dmarcian.com',
    // The vendor published no authorisation record, which is what naming a vendor you have no
    // account with looks like from DNS.
    dmarcRuaVerified: false,
    dkimSelectors: ['default'],
    dkimKeys: [{ selector: 'default' }],
    saasVendors: ['Atlassian', 'Google', 'Meta', 'Slack', 'Stripe'],
  };
  return profile;
};

/** An alias forwarder, which is flagged for the consumer's policy rather than condemned. */
export const forwarderDomain = (): DomainFacts =>
  facts({
    registration: { via: 'rdap', creation: daysAgo(1500), expiry: yearsAhead(1), statuses: [], nameservers: [] },
    dns: { ...EMPTY_DNS, a: ['203.0.113.30'], mx: [{ priority: 10, host: 'mx1.simplelogin.co' }] },
    signup: {
      class: 'forwarder',
      provider: 'an alias forwarding service',
      matchedHost: 'mx1.simplelogin.co',
      selfHosted: false,
    },
    pricing: { suffix: 'com', registration: 10.5, renewal: 11.2, renewalRatio: 1.07 },
  });

/** A name issued under a platform suffix, where registration facts belong to the provider. */
export const providerSubdomain = (): DomainFacts =>
  facts({
    meta: {
      domain: 'tenant.pages.dev',
      suffix: 'pages.dev',
      label: 'tenant',
      submittedHost: 'tenant.pages.dev',
      fromEmailAddress: false,
      relayDomain: false,
      analysedAt: NOW,
      providerSuffix: { suffix: 'pages.dev', provider: 'a hosting platform', kind: 'platform' },
    },
    dns: { ...EMPTY_DNS, a: ['203.0.113.40'] },
    site: LIVE_SITE,
    sources: [
      { source: 'dns', status: 'ok', elapsedMs: 10 },
      { source: 'rdap', status: 'skipped', reason: 'Registration belongs to the platform', elapsedMs: 0 },
      { source: 'whois', status: 'skipped', reason: 'Registration belongs to the platform', elapsedMs: 0 },
      { source: 'mail', status: 'ok', elapsedMs: 10 },
      { source: 'signup', status: 'ok', elapsedMs: 10 },
      { source: 'pricing', status: 'skipped', reason: 'No registry price', elapsedMs: 0 },
      { source: 'site', status: 'ok', elapsedMs: 10 },
    ],
  });

/** Parked, but with working mail: parking normally implies no mail at all. */
export const parkedWithMail = (): DomainFacts =>
  facts({
    registration: { via: 'rdap', creation: daysAgo(700), expiry: yearsAhead(0.4), statuses: [], nameservers: [] },
    dns: {
      ...EMPTY_DNS,
      a: ['203.0.113.50'],
      mx: [{ priority: 10, host: 'mail.example.com' }],
      ns: ['ns1.parkingcrew.net'],
    },
    signup: { class: 'self_hosted', selfHosted: true },
    site: {
      ...NO_SITE,
      reachable: true,
      status: 200,
      parked: true,
      parkingEvidence: 'Delegated to a parking service',
    },
    pricing: { suffix: 'com', registration: 10.5, renewal: 11.2, renewalRatio: 1.07 },
  });

/** An accredited suffix, real age and a paid mail tenant: the positive override. */
export const accreditedInstitution = (): DomainFacts =>
  facts({
    meta: {
      domain: 'example.edu.au',
      suffix: 'edu.au',
      label: 'example',
      submittedHost: 'students.example.edu.au',
      fromEmailAddress: true,
      relayDomain: false,
      vettedSuffix: 'edu.au',
      analysedAt: NOW,
    },
    registration: { via: 'rdap', creation: daysAgo(3000), expiry: yearsAhead(1), statuses: [], nameservers: [] },
    dns: {
      ...EMPTY_DNS,
      a: ['203.0.113.60'],
      mx: [{ priority: 10, host: 'example-edu-au.mail.protection.outlook.com' }],
      wwwExists: true,
    },
    signup: {
      class: 'paid_tenant',
      provider: 'a paid business mail suite',
      matchedHost: 'example-edu-au.mail.protection.outlook.com',
      selfHosted: false,
    },
    pricing: { suffix: 'edu.au', unpriced: true },
    site: LIVE_SITE,
  });

/** Almost nothing answered, which must produce a withheld verdict rather than a guess. */
export const nothingObserved = (): DomainFacts =>
  facts({
    dns: undefined,
    mail: undefined,
    site: undefined,
    signup: undefined,
    sources: [
      { source: 'dns', status: 'timeout', reason: 'No response', elapsedMs: 4000 },
      { source: 'rdap', status: 'unavailable', reason: 'HTTP 503', elapsedMs: 900 },
      { source: 'whois', status: 'skipped', reason: 'The registry publishes RDAP', elapsedMs: 0 },
      { source: 'mail', status: 'timeout', reason: 'No response', elapsedMs: 4000 },
      { source: 'signup', status: 'unavailable', reason: 'No DNS', elapsedMs: 0 },
      { source: 'pricing', status: 'timeout', reason: 'No response', elapsedMs: 8000 },
      { source: 'site', status: 'unavailable', reason: 'Connection refused', elapsedMs: 500 },
      { source: 'checkmail', status: 'timeout', reason: 'No response', elapsedMs: 2500 },
    ],
  });

/**
 * A legitimate business the reputation service has nothing against, which is the profile the one-point
 * credit exists for and the only one that can show it reaching the total.
 */
export const checkMailClean = (): DomainFacts => withCheckMail(establishedSmallBusiness());

/**
 * The case that justifies the whole source: a young domain whose mail exchanger this model does not
 * recognise, which the vendor knows to be a disposable operator. Nothing observable about the domain
 * says so, and without the lookup it would score as an ordinary unremarkable new name.
 */
export const checkMailFlagsUnknownMx = (): DomainFacts =>
  withCheckMail(
    facts({
      registration: {
        via: 'rdap',
        creation: daysAgo(45),
        expiry: yearsAhead(0.87),
        statuses: [],
        nameservers: ['ns1.example.net'],
        termYears: 1,
      },
      dns: {
        ...EMPTY_DNS,
        a: ['203.0.113.70'],
        ns: ['ns1.example.net'],
        mx: [{ priority: 10, host: 'mx.unrecognised-host.example' }],
      },
      signup: { class: 'unknown_host', matchedHost: 'mx.unrecognised-host.example', selfHosted: false },
      pricing: { suffix: 'com', registration: 10.5, renewal: 11.2, renewalRatio: 1.07 },
    }),
    { disposable: true, risk: 96, block: true, provider: 'a throwaway-inbox operator' },
  );

/** Both routes to the same conclusion, which the dimension clamp has to absorb rather than double. */
export const checkMailAgreesWithTempMail = (): DomainFacts =>
  withCheckMail(tempMailDomain(), { disposable: true, risk: 99, block: true });

/**
 * The vendor recommending a block for a reason this model rejects.
 *
 * `block` is true whenever a domain is invalid *or* disposable, and an undeliverable domain describes a
 * signup that fails at verification anyway. `forwarder` is the alias classification whose penalty the
 * audit removed. Neither may reach the score, and this profile is what proves it.
 */
export const checkMailBlocksForRejectedReasons = (): DomainFacts =>
  withCheckMail(establishedSmallBusiness(), {
    block: true,
    valid: false,
    forwarder: true,
    risk: 40,
    text: 'Invalid domain',
  });

/**
 * A siteless free-subdomain registration with configured mail, where `providerScoped` skips RDAP and
 * WHOIS so `ageDays` is `null`. `combo.farm_profile` must reach this without an age date.
 */
export const freeSubdomainMailFarm = (): DomainFacts =>
  facts({
    meta: {
      domain: 'farm42.eu.cc',
      suffix: 'eu.cc',
      label: 'farm42',
      submittedHost: 'farm42.eu.cc',
      fromEmailAddress: false,
      relayDomain: false,
      analysedAt: NOW,
      providerSuffix: { suffix: 'eu.cc', provider: 'free subdomain provider', kind: 'free_subdomain' },
    },
    dns: {
      ...EMPTY_DNS,
      mx: [{ priority: 10, host: 'mx.unrecognised-host.example' }],
      ns: ['ns1.example.net'],
    },
    signup: { class: 'unknown_host', matchedHost: 'mx.unrecognised-host.example', selfHosted: false },
    sources: [
      { source: 'dns', status: 'ok', elapsedMs: 10 },
      { source: 'rdap', status: 'skipped', reason: 'Registration belongs to provider', elapsedMs: 0 },
      { source: 'whois', status: 'skipped', reason: 'Registration belongs to provider', elapsedMs: 0 },
      { source: 'mail', status: 'ok', elapsedMs: 10 },
      { source: 'signup', status: 'ok', elapsedMs: 10 },
      { source: 'pricing', status: 'skipped', reason: 'No registry price', elapsedMs: 0 },
      { source: 'site', status: 'ok', elapsedMs: 10 },
      { source: 'checkmail', status: 'unsupported', reason: 'No API key is configured', elapsedMs: 0 },
    ],
  });

/**
 * A mainstream `.com` whose authoritative nameservers sit on a throwaway-priced suffix, paired with
 * a synthesized in-zone apex NS set and a receive-only `v=spf1 -all` policy.
 */
export const disguisedMainstreamFarm = (): DomainFacts =>
  facts({
    registration: {
      via: 'rdap',
      creation: daysAgo(50),
      expiry: yearsAhead(0.86),
      statuses: ['clienttransferprohibited'],
      nameservers: ['ns1.farmhub.live', 'ns2.farmhub.live'],
      termYears: 1,
    },
    dns: {
      ...EMPTY_DNS,
      ns: ['ns1.example.com', 'ns2.example.com'],
      mx: [{ priority: 10, host: 'mail.example.com' }],
      txt: ['v=spf1 -all'],
      mailHostExists: true,
    },
    mail: { ...EMPTY_MAIL, spf: 'v=spf1 -all', spfAllQualifier: '-all' },
    signup: { class: 'self_hosted', matchedHost: 'mail.example.com', selfHosted: true },
    delegation: {
      registryNs: [
        { host: 'ns1.farmhub.live', suffix: 'live', registration: 3.12, renewalRatio: 10.6 },
        { host: 'ns2.farmhub.live', suffix: 'live', registration: 3.12, renewalRatio: 10.6 },
      ],
    },
    pricing: { suffix: 'com', registration: 10.5, renewal: 11.2, renewalRatio: 1.07 },
  });

