import { lookup as dnsLookup, type LookupAddress, type LookupOptions } from 'node:dns';
import { BlockedHostError } from './errors';

/**
 * IP address classification and DNS-pinned lookup for SSRF prevention.
 *
 * Hostname string checks in `lib/fetch.ts` refuse IP literals and reserved suffixes, but a public
 * domain name (or a redirect target, or a BIMI `a=` certificate host) can still publish an A or AAAA
 * record pointing at `169.254.169.254`, `127.0.0.1`, or an RFC 1918 address. Validating every resolved
 * address inside the socket's own `lookup` hook closes both private-IP resolution and DNS rebinding:
 * the address checked here is the exact address the TCP/TLS socket connects to.
 */

export function parseIpv4(address: string): number | null {
  const parts = address.split('.');
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    if (part.length > 1 && part.startsWith('0')) return null;
    const octet = Number(part);
    if (octet < 0 || octet > 255) return null;
    value = ((value << 8) | octet) >>> 0;
  }
  return value;
}

const IPV4_BLOCKED: readonly { name: string; base: number; mask: number }[] = [
  { name: 'unspecified (0.0.0.0/8)', base: 0x00000000, mask: 0xff000000 },
  { name: 'private (10.0.0.0/8)', base: 0x0a000000, mask: 0xff000000 },
  { name: 'shared address space (100.64.0.0/10)', base: 0x64400000, mask: 0xffc00000 },
  { name: 'loopback (127.0.0.0/8)', base: 0x7f000000, mask: 0xff000000 },
  { name: 'link-local (169.254.0.0/16)', base: 0xa9fe0000, mask: 0xffff0000 },
  { name: 'private (172.16.0.0/12)', base: 0xac100000, mask: 0xfff00000 },
  { name: 'IETF protocol assignments (192.0.0.0/24)', base: 0xc0000000, mask: 0xffffff00 },
  { name: 'documentation (192.0.2.0/24)', base: 0xc0000200, mask: 0xffffff00 },
  { name: 'private (192.168.0.0/16)', base: 0xc0a80000, mask: 0xffff0000 },
  { name: 'benchmarking (198.18.0.0/15)', base: 0xc6120000, mask: 0xfffe0000 },
  { name: 'documentation (198.51.100.0/24)', base: 0xc6336400, mask: 0xffffff00 },
  { name: 'documentation (203.0.113.0/24)', base: 0xcb007100, mask: 0xffffff00 },
  { name: 'multicast (224.0.0.0/4)', base: 0xe0000000, mask: 0xf0000000 },
  { name: 'reserved (240.0.0.0/4)', base: 0xf0000000, mask: 0xf0000000 },
];

function ipv4Refusal(ipv4: number, raw: string): string | null {
  for (const range of IPV4_BLOCKED) {
    if (((ipv4 & range.mask) >>> 0) === range.base) {
      return `Refused to connect to ${raw}: resolves to ${range.name}`;
    }
  }
  return null;
}

export function parseIpv6(address: string): Uint16Array | null {
  // Strip optional zone id (`fe80::1%en0`) before parsing.
  const withoutZone = address.split('%')[0].toLowerCase();
  if (!withoutZone.includes(':')) return null;

  let expanded = withoutZone;
  // Convert trailing embedded IPv4 dotted quad (e.g. `::ffff:127.0.0.1`) into two 16-bit hextets.
  const lastColon = expanded.lastIndexOf(':');
  const tail = expanded.slice(lastColon + 1);
  if (tail.includes('.')) {
    const v4 = parseIpv4(tail);
    if (v4 === null) return null;
    const hi = ((v4 >>> 16) & 0xffff).toString(16);
    const lo = (v4 & 0xffff).toString(16);
    expanded = `${expanded.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const halves = expanded.split('::');
  if (halves.length > 2) return null;

  const parseGroups = (part: string): number[] | null => {
    if (!part) return [];
    const groups = part.split(':');
    const parsed: number[] = [];
    for (const group of groups) {
      if (!/^[0-9a-f]{1,4}$/.test(group)) return null;
      parsed.push(parseInt(group, 16));
    }
    return parsed;
  };

  const left = parseGroups(halves[0]);
  const right = halves.length === 2 ? parseGroups(halves[1]) : [];
  if (!left || !right) return null;

  const missing = 8 - (left.length + right.length);
  if (halves.length === 1 && missing !== 0) return null;
  if (halves.length === 2 && missing < 1) return null;

  const result = new Uint16Array(8);
  left.forEach((value, idx) => {
    result[idx] = value;
  });
  right.forEach((value, idx) => {
    result[8 - right.length + idx] = value;
  });
  return result;
}

function embeddedIpv4(words: Uint16Array, offset: number): number {
  return (((words[offset] << 16) | words[offset + 1]) >>> 0);
}

function allZero(words: Uint16Array, from: number, to: number): boolean {
  for (let i = from; i < to; i += 1) {
    if (words[i] !== 0) return false;
  }
  return true;
}

/**
 * Returns a human-readable refusal reason if `address` is non-public or unparseable, or `null` if the
 * address is a globally routable public IPv4 or IPv6 address.
 */
export function refusalReasonForIp(address: string): string | null {
  const trimmed = address.trim().replace(/^\[|\]$/g, '');
  const v4 = parseIpv4(trimmed);
  if (v4 !== null) return ipv4Refusal(v4, trimmed);

  const v6 = parseIpv6(trimmed);
  if (!v6) return `Refused to connect to ${trimmed}: not a valid IP address`;

  // Unspecified `::`
  if (allZero(v6, 0, 8)) {
    return `Refused to connect to ${trimmed}: resolves to IPv6 unspecified (::/128)`;
  }
  // Loopback `::1`
  if (allZero(v6, 0, 7) && v6[7] === 1) {
    return `Refused to connect to ${trimmed}: resolves to IPv6 loopback (::1/128)`;
  }
  // IPv4-mapped `::ffff:0:0/96` and IPv4-translated `::ffff:0:0:0/96`
  if (allZero(v6, 0, 5) && v6[5] === 0xffff) {
    const inner = ipv4Refusal(embeddedIpv4(v6, 6), trimmed);
    return inner ?? null;
  }
  if (allZero(v6, 0, 4) && v6[4] === 0xffff && v6[5] === 0) {
    const inner = ipv4Refusal(embeddedIpv4(v6, 6), trimmed);
    return inner ?? null;
  }
  // IPv4-compatible `::/96` (deprecated, treat embedded IPv4 conservatively)
  if (allZero(v6, 0, 6)) {
    const inner = ipv4Refusal(embeddedIpv4(v6, 6), trimmed);
    if (inner) return inner;
  }
  // NAT64 well-known prefix `64:ff9b::/96` and local-use `64:ff9b:1::/48`
  if (v6[0] === 0x0064 && v6[1] === 0xff9b && allZero(v6, 2, 6)) {
    const inner = ipv4Refusal(embeddedIpv4(v6, 6), trimmed);
    if (inner) return inner;
  }
  if (v6[0] === 0x0064 && v6[1] === 0xff9b && v6[2] === 0x0001) {
    return `Refused to connect to ${trimmed}: resolves to local NAT64 (64:ff9b:1::/48)`;
  }
  // 6to4 `2002::/16`: embedded IPv4 sits in words 1..2
  if (v6[0] === 0x2002) {
    const inner = ipv4Refusal(embeddedIpv4(v6, 1), trimmed);
    if (inner) return inner;
  }
  // Discard prefix `100::/64`
  if (v6[0] === 0x0100 && allZero(v6, 1, 4)) {
    return `Refused to connect to ${trimmed}: resolves to IPv6 discard prefix (100::/64)`;
  }
  // Documentation `2001:db8::/32`
  if (v6[0] === 0x2001 && v6[1] === 0x0db8) {
    return `Refused to connect to ${trimmed}: resolves to IPv6 documentation (2001:db8::/32)`;
  }
  // Unique local `fc00::/7`
  if ((v6[0] & 0xfe00) === 0xfc00) {
    return `Refused to connect to ${trimmed}: resolves to IPv6 unique local (fc00::/7)`;
  }
  // Link-local `fe80::/10`
  if ((v6[0] & 0xffc0) === 0xfe80) {
    return `Refused to connect to ${trimmed}: resolves to IPv6 link-local (fe80::/10)`;
  }
  // Deprecated site-local `fec0::/10`
  if ((v6[0] & 0xffc0) === 0xfec0) {
    return `Refused to connect to ${trimmed}: resolves to IPv6 site-local (fec0::/10)`;
  }
  // Multicast `ff00::/8`
  if ((v6[0] & 0xff00) === 0xff00) {
    return `Refused to connect to ${trimmed}: resolves to IPv6 multicast (ff00::/8)`;
  }

  return null;
}

export function isPublicIp(address: string): boolean {
  return refusalReasonForIp(address) === null;
}

export type ResolveAllFn = (hostname: string) => Promise<LookupAddress[]>;

const defaultResolveAll: ResolveAllFn = (hostname) =>
  new Promise<LookupAddress[]>((resolve, reject) => {
    dnsLookup(hostname, { all: true, verbatim: true }, (error, addresses) => {
      if (error) reject(error);
      else resolve(addresses);
    });
  });

export type SafeLookupCallback = (
  err: NodeJS.ErrnoException | null,
  address: string | LookupAddress[],
  family?: number,
) => void;

export type SafeLookupFn = (
  hostname: string,
  options: LookupOptions | number | undefined,
  callback: SafeLookupCallback,
) => void;

/**
 * Creates a Node `net`/`http`/`https`-compatible `lookup` function that validates EVERY resolved
 * address against `refusalReasonForIp` before returning it to the socket.
 *
 * Refusing when *any* resolved record is non-public (rather than silently filtering it out) prevents
 * split-horizon or multi-record attacks where a hostname mixes one public IP and one metadata IP.
 */
export function createSafeLookup(resolveAll: ResolveAllFn = defaultResolveAll): SafeLookupFn {
  return (hostname, options, callback) => {
    const opts: LookupOptions =
      typeof options === 'number' ? { family: options } : (options ?? {});
    const requestedFamily =
      opts.family === 4 || opts.family === 6 ? opts.family : undefined;

    resolveAll(hostname).then(
      (addresses) => {
        if (!addresses || addresses.length === 0) {
          callback(new BlockedHostError(`Refused to connect to ${hostname}: no addresses resolved`), '');
          return;
        }

        for (const entry of addresses) {
          const reason = refusalReasonForIp(entry.address);
          if (reason) {
            callback(new BlockedHostError(`${reason} (resolved from ${hostname})`), '');
            return;
          }
        }

        const filtered = requestedFamily
          ? addresses.filter((entry) => entry.family === requestedFamily)
          : addresses;
        if (filtered.length === 0) {
          callback(
            new BlockedHostError(
              `Refused to connect to ${hostname}: no public IPv${requestedFamily} address resolved`,
            ),
            '',
          );
          return;
        }

        if (opts.all) {
          callback(null, filtered);
        } else {
          callback(null, filtered[0].address, filtered[0].family);
        }
      },
      (error: unknown) => {
        callback(
          error instanceof Error ? (error as NodeJS.ErrnoException) : new Error(String(error)),
          '',
        );
      },
    );
  };
}

export const safeLookup = createSafeLookup();
