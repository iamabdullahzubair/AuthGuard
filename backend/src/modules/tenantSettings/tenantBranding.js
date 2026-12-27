export const DEFAULT_ISSUER_NAME = 'AuthGuard';
export const DEFAULT_PRIMARY_COLOR = '#3b82f6';
export const HEX_COLOR_REGEX = /^#[0-9A-Fa-f]{6}$/;

export function isValidHexColor(value) {
  return typeof value === 'string' && HEX_COLOR_REGEX.test(value);
}

export function normalizePrimaryColor(value, fallback = DEFAULT_PRIMARY_COLOR) {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim();
  return HEX_COLOR_REGEX.test(trimmed) ? trimmed : fallback;
}

function cleanText(value) {
  if (typeof value !== 'string') return '';
  return value.trim();
}

export function resolveTenantBranding({ name, slug, branding } = {}) {
  const safeBranding =
    branding && typeof branding === 'object' && !Array.isArray(branding) ? branding : {};

  const issuerName =
    cleanText(safeBranding.issuerName) || cleanText(name) || DEFAULT_ISSUER_NAME;
  const tenantSlug = cleanText(slug) || null;
  const primaryColor = normalizePrimaryColor(safeBranding.primaryColor, DEFAULT_PRIMARY_COLOR);
  const logoUrl = cleanText(safeBranding.logoUrl) || '';

  return {
    issuerName,
    tenantSlug,
    primaryColor,
    logoUrl,
  };
}
