import net from 'node:net';

export const MAX_IP_ALLOWLIST_ENTRIES = 50;
export const DEFAULT_EXPIRY_WARNING_DAYS = 7;

const IPV4_MAPPED_PREFIX = 0xffffn << 32n;
const IPV4_MASK = 0xffffffffn;
const IPV6_MASK = (1n << 128n) - 1n;

function ipv4ToBigInt(ip) {
  const parts = ip.split('.').map(Number);
  return (
    (BigInt(parts[0]) << 24n) |
    (BigInt(parts[1]) << 16n) |
    (BigInt(parts[2]) << 8n) |
    BigInt(parts[3])
  );
}

function bigIntToIpv4(value) {
  return [
    Number((value >> 24n) & 255n),
    Number((value >> 16n) & 255n),
    Number((value >> 8n) & 255n),
    Number(value & 255n),
  ].join('.');
}

function bigIntToIpv6(value) {
  const groups = [];
  for (let i = 7; i >= 0; i -= 1) {
    groups.push(((value >> BigInt(i * 16)) & 0xffffn).toString(16));
  }

  // RFC 5952 longest run of consecutive zero groups (>= 2) compressed to '::'.
  let bestStart = -1;
  let bestLen = 0;
  let curStart = -1;
  let curLen = 0;
  for (let i = 0; i < 8; i += 1) {
    if (groups[i] === '0') {
      if (curStart === -1) {
        curStart = i;
        curLen = 1;
      } else {
        curLen += 1;
      }
      if (curLen > bestLen) {
        bestStart = curStart;
        bestLen = curLen;
      }
    } else {
      curStart = -1;
      curLen = 0;
    }
  }

  if (bestLen < 2) return groups.join(':');
  const head = groups.slice(0, bestStart).join(':');
  const tail = groups.slice(bestStart + bestLen).join(':');
  return `${head}::${tail}`;
}

function ipv6ToBigInt(ip) {
  let working = ip.toLowerCase();

  // Convert trailing dotted-quad IPv4 (e.g. ::ffff:192.0.2.128) to two 16-bit hex groups.
  const lastColon = working.lastIndexOf(':');
  const tail = lastColon >= 0 ? working.slice(lastColon + 1) : '';
  if (tail.includes('.')) {
    const v4 = ipv4ToBigInt(tail);
    const high = ((v4 >> 16n) & 0xffffn).toString(16);
    const low = (v4 & 0xffffn).toString(16);
    working = `${working.slice(0, lastColon + 1)}${high}:${low}`;
  }

  const halves = working.split('::');
  if (halves.length > 2) return null;

  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - (left.length + right.length);
  if (missing < 0) return null;

  const groups =
    halves.length === 2 ? [...left, ...Array(missing).fill('0'), ...right] : left;
  if (groups.length !== 8) return null;

  let result = 0n;
  for (const group of groups) {
    if (!/^[0-9a-f]{1,4}$/i.test(group)) return null;
    result = (result << 16n) | BigInt(`0x${group}`);
  }
  return result;
}

function unwrapIpv4Mapped(value) {
  // Check if the 128-bit value is ::ffff:0:0/96
  if ((value >> 32n) === 0xffffn) {
    return value & IPV4_MASK;
  }
  return null;
}

/**
 * Parses an IP string (IPv4, IPv6, bracketed IPv6, or IPv4-mapped IPv6)
 * into a canonical representation.
 */
function parseIpAddress(raw) {
  if (typeof raw !== 'string') return null;
  let value = raw.trim();
  if (!value) return null;

  if (value.startsWith('[') && value.endsWith(']')) {
    value = value.slice(1, -1);
  }

  const family = net.isIP(value);
  if (family === 4) {
    const bits = ipv4ToBigInt(value);
    return { family: 4, value: bits, normalized: bigIntToIpv4(bits) };
  }
  if (family === 6) {
    const bits = ipv6ToBigInt(value);
    if (bits === null) return null;
    const mappedV4 = unwrapIpv4Mapped(bits);
    if (mappedV4 !== null) {
      return { family: 4, value: mappedV4, normalized: bigIntToIpv4(mappedV4) };
    }
    return { family: 6, value: bits, normalized: value.toLowerCase() };
  }
  return null;
}

function parseCidrOrIp(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  if (!trimmed.includes('/')) {
    const parsed = parseIpAddress(trimmed);
    if (!parsed) return null;
    return {
      family: parsed.family,
      value: parsed.value,
      prefix: parsed.family === 4 ? 32 : 128,
      normalized: parsed.normalized,
    };
  }

  const parts = trimmed.split('/');
  if (parts.length !== 2) return null;
  const [ipPart, prefixPart] = parts;
  if (!ipPart || !/^\d+$/.test(prefixPart)) return null;

  const family = net.isIP(ipPart);
  if (family === 4) {
    const prefix = Number(prefixPart);
    if (!Number.isInteger(prefix) || prefix < 0 || prefix > 32) return null;
    const bits = ipv4ToBigInt(ipPart);
    const network = bits & makeMask(32, prefix);
    return { family: 4, value: network, prefix, normalized: `${bigIntToIpv4(network)}/${prefix}` };
  }
  if (family === 6) {
    const prefix = Number(prefixPart);
    if (!Number.isInteger(prefix) || prefix < 0 || prefix > 128) return null;
    const bits = ipv6ToBigInt(ipPart);
    if (bits === null) return null;
    const network = bits & makeMask(128, prefix);
    return { family: 6, value: network, prefix, normalized: `${bigIntToIpv6(network)}/${prefix}` };
  }
  return null;
}

function makeMask(totalBits, prefix) {
  if (prefix === 0) return 0n;
  const hostBits = BigInt(totalBits - prefix);
  const allOnes = totalBits === 32 ? IPV4_MASK : IPV6_MASK;
  return (allOnes << hostBits) & allOnes;
}

function entryMatchesIp(entry, client) {
  if (entry.family === 4 && client.family === 4) {
    const mask = makeMask(32, entry.prefix);
    return (entry.value & mask) === (client.value & mask);
  }
  if (entry.family === 6 && client.family === 6) {
    const mask = makeMask(128, entry.prefix);
    return (entry.value & mask) === (client.value & mask);
  }
  // Allow IPv6 CIDRs (e.g. ::ffff:10.0.0.0/104 or ::/0) to match IPv4 client IPs.
  if (entry.family === 6 && client.family === 4) {
    const mappedClient = IPV4_MAPPED_PREFIX | client.value;
    const mask = makeMask(128, entry.prefix);
    return (entry.value & mask) === (mappedClient & mask);
  }
  return false;
}

/**
 * Validates and normalizes an API key IP/CIDR allowlist.
 * Throws an Error with code 'INVALID_IP_ALLOWLIST' if invalid.
 */
export function validateIpAllowlist(entries) {
  if (entries === undefined || entries === null) return [];
  if (!Array.isArray(entries)) {
    const err = new Error('IP allowlist must be an array of IP addresses or CIDR ranges');
    err.code = 'INVALID_IP_ALLOWLIST';
    throw err;
  }
  if (entries.length > MAX_IP_ALLOWLIST_ENTRIES) {
    const err = new Error(
      `IP allowlist cannot exceed ${MAX_IP_ALLOWLIST_ENTRIES} entries`
    );
    err.code = 'INVALID_IP_ALLOWLIST';
    throw err;
  }

  const normalized = [];
  const seen = new Set();

  for (const raw of entries) {
    const parsed = parseCidrOrIp(raw);
    if (!parsed) {
      const display = typeof raw === 'string' ? raw : String(raw);
      const err = new Error(`Invalid IP address or CIDR entry: "${display}"`);
      err.code = 'INVALID_IP_ALLOWLIST';
      throw err;
    }
    if (!seen.has(parsed.normalized)) {
      seen.add(parsed.normalized);
      normalized.push(parsed.normalized);
    }
  }

  return normalized;
}

/**
 * Checks whether a client IP is permitted by an API key's allowlist.
 * - Empty/null allowlist permits all IPs (backwards compatibility).
 * - Non-empty allowlist fails closed if clientIp is missing or unparseable.
 */
export function isIpAllowed(clientIp, allowlist) {
  if (!Array.isArray(allowlist) || allowlist.length === 0) {
    return true;
  }

  const client = parseIpAddress(clientIp);
  if (!client) {
    return false;
  }

  for (const rawEntry of allowlist) {
    const entry = parseCidrOrIp(rawEntry);
    if (entry && entryMatchesIp(entry, client)) {
      return true;
    }
  }

  return false;
}

/**
 * Computes expiry status and days remaining for an API key.
 * Returns { status: 'never' | 'active' | 'expiring_soon' | 'expired', daysRemaining }.
 */
export function getApiKeyExpiryStatus(
  expiresAt,
  now = new Date(),
  warningDays = DEFAULT_EXPIRY_WARNING_DAYS
) {
  if (!expiresAt) {
    return { status: 'never', daysRemaining: null };
  }

  const expiresMs = expiresAt instanceof Date ? expiresAt.getTime() : Date.parse(expiresAt);
  const nowMs = now instanceof Date ? now.getTime() : Date.parse(now);

  if (Number.isNaN(expiresMs)) {
    return { status: 'never', daysRemaining: null };
  }

  const msRemaining = expiresMs - nowMs;
  if (msRemaining <= 0) {
    return { status: 'expired', daysRemaining: 0 };
  }

  const daysRemaining = Math.ceil(msRemaining / (24 * 60 * 60 * 1000));
  if (daysRemaining <= warningDays) {
    return { status: 'expiring_soon', daysRemaining };
  }

  return { status: 'active', daysRemaining };
}
