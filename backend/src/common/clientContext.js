import net from 'node:net';

const MAX_UA_LENGTH = 512;
const MAX_GEO_LENGTH = 120;

function cleanHeader(value, maxLength = MAX_GEO_LENGTH) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.toUpperCase() === 'XX' || trimmed.toUpperCase() === 'T1') {
    return null;
  }
  return trimmed.length > maxLength ? trimmed.slice(0, maxLength) : trimmed;
}

/**
 * Normalize an IP address returned by Express (`req.ip`) or a socket:
 * - Strips IPv6-mapped IPv4 prefix (`::ffff:103.51.149.89` -> `103.51.149.89`).
 * - Validates with Node's `net.isIP`.
 */
export function normalizeIp(raw) {
  if (typeof raw !== 'string') return null;
  let value = raw.trim();
  if (!value) return null;

  // Handle comma-separated values defensively if a caller passes a header value.
  if (value.includes(',')) {
    value = value.split(',')[0].trim();
  }

  // Strip IPv6 brackets if present: [::1] -> ::1
  if (value.startsWith('[') && value.endsWith(']')) {
    value = value.slice(1, -1);
  }

  // Strip IPv4-mapped IPv6 prefix: ::ffff:103.51.149.89 -> 103.51.149.89
  if (value.toLowerCase().startsWith('::ffff:')) {
    const mapped = value.slice(7);
    if (net.isIPv4(mapped)) return mapped;
  }

  return net.isIP(value) ? value : null;
}

/**
 * Returns true for loopback, link-local, RFC1918 private IPv4, or ULA/loopback IPv6.
 */
export function isPrivateIp(ip) {
  const normalized = normalizeIp(ip);
  if (!normalized) return false;

  if (net.isIPv4(normalized)) {
    const [a, b] = normalized.split('.').map(Number);
    if (a === 10) return true;
    if (a === 127) return true;
    if (a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    return false;
  }

  const lower = normalized.toLowerCase();
  return (
    lower === '::1' ||
    lower === '::' ||
    lower.startsWith('fc') ||
    lower.startsWith('fd') ||
    lower.startsWith('fe80:')
  );
}

/**
 * Resolves the trusted client IP from an Express request.
 * Relies on Express `app.set('trust proxy', env.V2_TRUST_PROXY_HOPS)` so it is
 * safe against X-Forwarded-For spoofing across multiple proxy/container replicas.
 */
export function getClientIp(req) {
  if (!req) return null;
  if (req.clientContext && 'ipAddress' in req.clientContext) {
    return req.clientContext.ipAddress;
  }
  return normalizeIp(req.ip || req.socket?.remoteAddress || null);
}

/**
 * Resolves and bounds the client User-Agent header.
 */
export function getClientUserAgent(req) {
  if (!req) return null;
  if (req.clientContext && 'userAgent' in req.clientContext) {
    return req.clientContext.userAgent;
  }
  const raw = typeof req.get === 'function' ? req.get('user-agent') : req.headers?.['user-agent'];
  return cleanHeader(raw, MAX_UA_LENGTH);
}

function readHeader(req, names) {
  for (const name of names) {
    const value = typeof req.get === 'function' ? req.get(name) : req.headers?.[name];
    const cleaned = cleanHeader(value);
    if (cleaned) return cleaned;
  }
  return null;
}

/**
 * Extracts optional geolocation details injected by a trusted edge/CDN/reverse-proxy
 * (Cloudflare, AWS CloudFront, Vercel, or Nginx GeoIP2).
 * Stateless & zero external latency — safe across horizontally scaled containers.
 */
export function getClientLocation(req, ipAddress = getClientIp(req)) {
  if (!req || !ipAddress || isPrivateIp(ipAddress)) return null;

  const country = readHeader(req, [
    'cf-ipcountry',
    'cloudfront-viewer-country',
    'x-vercel-ip-country',
    'x-geo-country',
    'x-country-code',
  ]);
  const region = readHeader(req, [
    'cf-region',
    'cloudfront-viewer-country-region-name',
    'x-vercel-ip-country-region',
    'x-geo-region',
  ]);
  const city = readHeader(req, [
    'cf-ipcity',
    'cloudfront-viewer-city',
    'x-vercel-ip-city',
    'x-geo-city',
  ]);
  const timezone = readHeader(req, [
    'cf-timezone',
    'cloudfront-viewer-time-zone',
    'x-vercel-ip-timezone',
    'x-geo-timezone',
  ]);

  if (!country && !region && !city && !timezone) return null;

  const parts = [city, region, country].filter(Boolean);
  return {
    country,
    region,
    city,
    timezone,
    label: parts.length ? parts.join(', ') : null,
  };
}

/**
 * Single canonical client metadata object for auth sessions, audit logs, and rate limiting.
 */
export function getClientContext(req) {
  if (req?.clientContext) return req.clientContext;
  const ipAddress = normalizeIp(req?.ip || req?.socket?.remoteAddress || null);
  const userAgent =
    req &&
    cleanHeader(
      typeof req.get === 'function' ? req.get('user-agent') : req.headers?.['user-agent'],
      MAX_UA_LENGTH
    );
  const location = getClientLocation(req, ipAddress);
  return {
    ipAddress,
    isPrivate: ipAddress ? isPrivateIp(ipAddress) : false,
    userAgent,
    location,
  };
}

/**
 * Express middleware that computes and attaches `req.clientContext` once per request.
 */
export function attachClientContext(req, _res, next) {
  req.clientContext = getClientContext(req);
  next();
}
