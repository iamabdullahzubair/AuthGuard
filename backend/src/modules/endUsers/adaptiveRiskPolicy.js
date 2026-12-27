import crypto from 'node:crypto';
import net from 'node:net';
import { z } from 'zod';

export const RISK_LEVELS = ['low', 'medium', 'high'];

const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/g;

function sanitizeText(value) {
  return value.replace(CONTROL_CHARS_RE, '').trim();
}

export const endUserContextSchema = z
  .object({
    ipAddress: z
      .string()
      .trim()
      .min(1)
      .max(64)
      .refine((value) => net.isIP(value) !== 0, 'ipAddress must be a valid IPv4 or IPv6 address')
      .transform((value) => {
        if (value.toLowerCase().startsWith('::ffff:')) {
          const mapped = value.slice(7);
          if (net.isIPv4(mapped)) return mapped;
        }
        return value;
      })
      .optional(),
    country: z
      .string()
      .trim()
      .regex(/^[A-Za-z]{2}$/, 'country must be a 2-letter ISO-2 country code')
      .transform((value) => value.toUpperCase())
      .optional(),
    locationLabel: z
      .string()
      .max(120)
      .transform(sanitizeText)
      .optional(),
    userAgent: z
      .string()
      .max(512)
      .transform(sanitizeText)
      .optional(),
    deviceFingerprint: z
      .string()
      .max(128)
      .transform(sanitizeText)
      .optional(),
  })
  .strict();

export function resolvePushRequestContext({
  transportClient,
  endUserContext,
  challengePurpose = 'login',
}) {
  const transportIp = transportClient?.ipAddress ?? null;
  const transportCountry = transportClient?.location?.country ?? null;
  const transportLocationLabel = transportClient?.location?.label ?? null;
  const transportUserAgent = transportClient?.userAgent ?? null;

  if (
    challengePurpose !== 'login' ||
    !endUserContext ||
    typeof endUserContext !== 'object' ||
    Array.isArray(endUserContext)
  ) {
    return {
      ipAddress: transportIp,
      country: transportCountry,
      locationLabel: transportLocationLabel,
      userAgent: transportUserAgent,
      deviceFingerprint: undefined,
      riskSource: 'transport',
    };
  }

  const hasIp = typeof endUserContext.ipAddress === 'string' && endUserContext.ipAddress.length > 0;
  const hasCountry = typeof endUserContext.country === 'string' && endUserContext.country.length > 0;
  const hasLocationLabel =
    typeof endUserContext.locationLabel === 'string' && endUserContext.locationLabel.length > 0;
  const hasUserAgent =
    typeof endUserContext.userAgent === 'string' && endUserContext.userAgent.length > 0;
  const hasDeviceFingerprint =
    typeof endUserContext.deviceFingerprint === 'string' &&
    endUserContext.deviceFingerprint.length > 0;

  const usedEndUserContext =
    hasIp || hasCountry || hasLocationLabel || hasUserAgent || hasDeviceFingerprint;

  if (!usedEndUserContext) {
    return {
      ipAddress: transportIp,
      country: transportCountry,
      locationLabel: transportLocationLabel,
      userAgent: transportUserAgent,
      deviceFingerprint: undefined,
      riskSource: 'transport',
    };
  }

  const ipAddress = hasIp ? endUserContext.ipAddress : transportIp;
  const locationLabel = hasLocationLabel
    ? endUserContext.locationLabel
    : hasCountry
      ? endUserContext.country
      : transportLocationLabel;
  const country = hasCountry
    ? endUserContext.country
    : hasLocationLabel
      ? extractCountryFromLocation(endUserContext.locationLabel) ?? transportCountry
      : transportCountry;
  const userAgent = hasUserAgent ? endUserContext.userAgent : transportUserAgent;
  const deviceFingerprint = hasDeviceFingerprint ? endUserContext.deviceFingerprint : undefined;

  return {
    ipAddress,
    country,
    locationLabel,
    userAgent,
    deviceFingerprint,
    riskSource: 'end_user_context',
  };
}

export const DEFAULT_ADAPTIVE_MFA_POLICY = Object.freeze({
  enabled: false,
  escalateOnNewIp: true,
  escalateOnNewCountry: true,
  escalateOnUnknownDevice: true,
  escalateOnRecentFailures: true,
  failureThreshold: 3,
  failureWindowMinutes: 60,
});

export const adaptiveMfaPolicySchema = z
  .object({
    enabled: z.boolean(),
    escalateOnNewIp: z.boolean().default(DEFAULT_ADAPTIVE_MFA_POLICY.escalateOnNewIp),
    escalateOnNewCountry: z.boolean().default(DEFAULT_ADAPTIVE_MFA_POLICY.escalateOnNewCountry),
    escalateOnUnknownDevice: z
      .boolean()
      .default(DEFAULT_ADAPTIVE_MFA_POLICY.escalateOnUnknownDevice),
    escalateOnRecentFailures: z
      .boolean()
      .default(DEFAULT_ADAPTIVE_MFA_POLICY.escalateOnRecentFailures),
    failureThreshold: z
      .number()
      .int()
      .min(1)
      .max(20)
      .default(DEFAULT_ADAPTIVE_MFA_POLICY.failureThreshold),
    failureWindowMinutes: z
      .number()
      .int()
      .min(5)
      .max(1440)
      .default(DEFAULT_ADAPTIVE_MFA_POLICY.failureWindowMinutes),
  })
  .strict();

function clampInt(value, min, max, fallback) {
  const num = Number(value);
  if (!Number.isInteger(num)) return fallback;
  return Math.min(max, Math.max(min, num));
}

export function normalizeAdaptiveMfaPolicy(raw) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  return {
    enabled: source.enabled === true,
    escalateOnNewIp:
      typeof source.escalateOnNewIp === 'boolean'
        ? source.escalateOnNewIp
        : DEFAULT_ADAPTIVE_MFA_POLICY.escalateOnNewIp,
    escalateOnNewCountry:
      typeof source.escalateOnNewCountry === 'boolean'
        ? source.escalateOnNewCountry
        : DEFAULT_ADAPTIVE_MFA_POLICY.escalateOnNewCountry,
    escalateOnUnknownDevice:
      typeof source.escalateOnUnknownDevice === 'boolean'
        ? source.escalateOnUnknownDevice
        : DEFAULT_ADAPTIVE_MFA_POLICY.escalateOnUnknownDevice,
    escalateOnRecentFailures:
      typeof source.escalateOnRecentFailures === 'boolean'
        ? source.escalateOnRecentFailures
        : DEFAULT_ADAPTIVE_MFA_POLICY.escalateOnRecentFailures,
    failureThreshold: clampInt(
      source.failureThreshold,
      1,
      20,
      DEFAULT_ADAPTIVE_MFA_POLICY.failureThreshold
    ),
    failureWindowMinutes: clampInt(
      source.failureWindowMinutes,
      5,
      1440,
      DEFAULT_ADAPTIVE_MFA_POLICY.failureWindowMinutes
    ),
  };
}

export function normalizeIpSignal(ip) {
  if (typeof ip !== 'string') return null;
  const trimmed = ip.trim().toLowerCase();
  return trimmed || null;
}

export function normalizeCountrySignal(country) {
  if (typeof country !== 'string') return null;
  const trimmed = country.trim().toUpperCase();
  if (!trimmed || trimmed === 'XX' || trimmed === 'T1') return null;
  return trimmed;
}

export function extractCountryFromLocation(label) {
  if (typeof label !== 'string') return null;
  const parts = label
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
  if (!parts.length) return null;
  const candidate = normalizeCountrySignal(parts[parts.length - 1]);
  if (!candidate || !/^[A-Z]{2}$/.test(candidate)) return null;
  return candidate;
}

export function normalizeDeviceFingerprint(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().toLowerCase();
  if (!trimmed) return null;
  return trimmed.slice(0, 256);
}

const SHA256_PREFIX_RE = /^sha256:[a-f0-9]{64}$/;

export function hashDeviceSignal(value) {
  const normalized = normalizeDeviceFingerprint(value);
  if (!normalized) return null;
  if (SHA256_PREFIX_RE.test(normalized)) return normalized;
  return `sha256:${crypto.createHash('sha256').update(normalized).digest('hex')}`;
}

/**
 * Pure deterministic risk evaluation for adaptive push MFA.
 *
 * - Never downgrades verification mode (`number_entry` always stays `number_entry`).
 * - Never escalates dashboard test pushes (`purpose === 'test'`).
 * - Only triggers `new_ip`, `new_country`, and `unknown_device` when the user has
 *   prior approved baseline history (`hasBaseline === true`).
 * - Always evaluates `recent_failures` when enabled, even on a user's first login.
 */
export function evaluateAdaptiveRisk({
  baseMode = 'number_choice',
  purpose = 'login',
  policy,
  signals = {},
}) {
  const normalizedPolicy = normalizeAdaptiveMfaPolicy(policy);

  if (purpose === 'test' || !normalizedPolicy.enabled) {
    return {
      effectiveMode: baseMode,
      escalated: false,
      riskLevel: 'low',
      riskScore: 0,
      reasons: [],
    };
  }

  const reasons = [];
  let riskScore = 0;

  const knownIps = new Set(
    (Array.isArray(signals.knownIps) ? signals.knownIps : [])
      .map(normalizeIpSignal)
      .filter(Boolean)
  );
  const knownCountries = new Set(
    (Array.isArray(signals.knownCountries) ? signals.knownCountries : [])
      .map(normalizeCountrySignal)
      .filter(Boolean)
  );
  const knownDeviceFingerprints = new Set();
  for (const raw of Array.isArray(signals.knownDeviceFingerprints)
    ? signals.knownDeviceFingerprints
    : []) {
    const normalized = normalizeDeviceFingerprint(raw);
    if (!normalized) continue;
    knownDeviceFingerprints.add(normalized);
    if (!SHA256_PREFIX_RE.test(normalized)) {
      const hashed = hashDeviceSignal(normalized);
      if (hashed) knownDeviceFingerprints.add(hashed);
    }
  }

  const hasBaseline =
    typeof signals.hasBaseline === 'boolean'
      ? signals.hasBaseline
      : knownIps.size > 0 || knownCountries.size > 0 || knownDeviceFingerprints.size > 0;

  const currentIp = normalizeIpSignal(signals.ip);
  const currentCountry = normalizeCountrySignal(signals.country);
  const currentDevice = normalizeDeviceFingerprint(
    signals.deviceFingerprint ?? signals.userAgent
  );
  const currentDeviceHash = hashDeviceSignal(currentDevice);
  const recentFailedAttempts = Number.isFinite(Number(signals.recentFailedAttempts))
    ? Math.max(0, Number(signals.recentFailedAttempts))
    : 0;

  if (hasBaseline && normalizedPolicy.escalateOnNewCountry && currentCountry) {
    if (!knownCountries.has(currentCountry)) {
      reasons.push('new_country');
      riskScore += 40;
    }
  }

  if (hasBaseline && normalizedPolicy.escalateOnNewIp && currentIp) {
    if (!knownIps.has(currentIp)) {
      reasons.push('new_ip');
      riskScore += 25;
    }
  }

  if (hasBaseline && normalizedPolicy.escalateOnUnknownDevice && currentDevice) {
    const isKnownDevice =
      knownDeviceFingerprints.has(currentDevice) ||
      (currentDeviceHash && knownDeviceFingerprints.has(currentDeviceHash));
    if (!isKnownDevice) {
      reasons.push('unknown_device');
      riskScore += 25;
    }
  }

  if (
    normalizedPolicy.escalateOnRecentFailures &&
    recentFailedAttempts >= normalizedPolicy.failureThreshold
  ) {
    reasons.push('recent_failures');
    riskScore += 50;
  }

  riskScore = Math.min(100, riskScore);
  const riskLevel = riskScore >= 50 ? 'high' : riskScore > 0 ? 'medium' : 'low';
  const shouldEscalate = reasons.length > 0 && baseMode !== 'number_entry';

  return {
    effectiveMode: shouldEscalate ? 'number_entry' : baseMode,
    escalated: shouldEscalate,
    riskLevel,
    riskScore,
    reasons,
  };
}
