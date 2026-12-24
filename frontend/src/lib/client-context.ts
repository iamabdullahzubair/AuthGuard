const FORWARDED_GEO_HEADERS = [
  'cf-ipcountry',
  'cf-region',
  'cf-ipcity',
  'cf-timezone',
  'cloudfront-viewer-country',
  'cloudfront-viewer-country-region-name',
  'cloudfront-viewer-city',
  'cloudfront-viewer-time-zone',
  'x-vercel-ip-country',
  'x-vercel-ip-country-region',
  'x-vercel-ip-city',
  'x-vercel-ip-timezone',
  'x-geo-country',
  'x-geo-region',
  'x-geo-city',
  'x-geo-timezone',
  'x-country-code',
] as const;

type HeaderReader = {
  get(name: string): string | null;
};

/**
 * Single canonical helper for forwarding real client IP, User-Agent, and
 * edge/CDN geolocation headers from Next.js API proxies and Server Components
 * to the backend API across single or multi-container deployments.
 */
export function applyClientForwardHeaders(incoming: HeaderReader, target: Headers): Headers {
  const userAgent = incoming.get('user-agent');
  if (userAgent) {
    target.set('user-agent', userAgent);
  }

  const forwardedFor = incoming.get('x-forwarded-for');
  const realIp = incoming.get('x-real-ip');

  // Preserve the upstream proxy chain as-is (do not append the frontend container IP).
  if (forwardedFor) {
    target.set('x-forwarded-for', forwardedFor);
  } else if (realIp) {
    target.set('x-forwarded-for', realIp);
  }

  if (realIp) {
    target.set('x-real-ip', realIp);
  }

  for (const name of FORWARDED_GEO_HEADERS) {
    const value = incoming.get(name);
    if (value) {
      target.set(name, value);
    }
  }

  return target;
}

/**
 * Convenience wrapper that returns a plain header object for `fetch(...)` calls.
 */
export function getClientForwardHeaders(
  incoming: HeaderReader,
  initial: Record<string, string> = {}
): Record<string, string> {
  const target = new Headers(initial);
  applyClientForwardHeaders(incoming, target);
  const out: Record<string, string> = {};
  target.forEach((value, key) => {
    out[key] = value;
  });
  return out;
}
