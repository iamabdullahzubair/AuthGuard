import crypto from 'node:crypto';
import { z } from 'zod';

export const DEFAULT_TRUSTED_DEVICE_POLICY = Object.freeze({
  enabled: false,
  durationDays: 30,
  maxDevicesPerUser: 5,
});

export const trustedDevicePolicySchema = z
  .object({
    enabled: z.boolean(),
    durationDays: z
      .number()
      .int()
      .min(1)
      .max(90)
      .default(DEFAULT_TRUSTED_DEVICE_POLICY.durationDays),
    maxDevicesPerUser: z
      .number()
      .int()
      .min(1)
      .max(20)
      .default(DEFAULT_TRUSTED_DEVICE_POLICY.maxDevicesPerUser),
  })
  .strict();

function clampInt(value, min, max, fallback) {
  const num = Number(value);
  if (!Number.isInteger(num)) return fallback;
  return Math.min(max, Math.max(min, num));
}

export function normalizeTrustedDevicePolicy(raw) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  return {
    enabled:
      typeof source.enabled === 'boolean'
        ? source.enabled
        : DEFAULT_TRUSTED_DEVICE_POLICY.enabled,
    durationDays: clampInt(
      source.durationDays,
      1,
      90,
      DEFAULT_TRUSTED_DEVICE_POLICY.durationDays
    ),
    maxDevicesPerUser: clampInt(
      source.maxDevicesPerUser,
      1,
      20,
      DEFAULT_TRUSTED_DEVICE_POLICY.maxDevicesPerUser
    ),
  };
}

export function generateTrustedDeviceToken() {
  return crypto.randomBytes(32).toString('base64url');
}

export function hashTrustedDeviceToken(token) {
  if (typeof token !== 'string' || token.trim().length === 0) {
    throw new Error('Trusted device token must be a non-empty string');
  }
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function safeCompareTokenHash(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  if (!/^[a-f0-9]{64}$/i.test(a) || !/^[a-f0-9]{64}$/i.test(b)) return false;
  return crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
}

export function sanitizeDeviceLabel(raw) {
  if (typeof raw !== 'string') return null;
  const cleaned = raw
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return null;
  return cleaned.slice(0, 120);
}

export function computeTrustedDeviceExpiry(durationDays, now = new Date()) {
  const safeDays = clampInt(durationDays, 1, 90, DEFAULT_TRUSTED_DEVICE_POLICY.durationDays);
  const nowMs = now instanceof Date ? now.getTime() : Date.parse(String(now));
  return new Date(nowMs + safeDays * 86_400_000);
}

/**
 * Given a list of active trusted devices for a user, returns the IDs of the
 * oldest devices to revoke before inserting one new device so the total active
 * count does not exceed `maxDevicesPerUser`.
 */
export function selectDevicesToEvict(activeDevices, maxDevicesPerUser) {
  const limit = clampInt(
    maxDevicesPerUser,
    1,
    20,
    DEFAULT_TRUSTED_DEVICE_POLICY.maxDevicesPerUser
  );
  if (!Array.isArray(activeDevices) || activeDevices.length < limit) {
    return [];
  }
  const sorted = [...activeDevices].sort((a, b) => {
    const aLast = new Date(a.last_used_at || a.lastUsedAt || a.created_at || a.createdAt || 0).getTime();
    const bLast = new Date(b.last_used_at || b.lastUsedAt || b.created_at || b.createdAt || 0).getTime();
    if (aLast !== bLast) return aLast - bLast;
    const aCreated = new Date(a.created_at || a.createdAt || 0).getTime();
    const bCreated = new Date(b.created_at || b.createdAt || 0).getTime();
    if (aCreated !== bCreated) return aCreated - bCreated;
    return String(a.id || '').localeCompare(String(b.id || ''));
  });
  const evictCount = sorted.length - limit + 1;
  return sorted.slice(0, Math.max(0, evictCount)).map((d) => d.id);
}

/**
 * Pure fail-closed verifier for a trusted device record.
 */
export function evaluateTrustedDeviceVerification({
  policy,
  tenantId,
  userId,
  user,
  device,
  tokenHash,
  now = new Date(),
}) {
  const normalizedPolicy = normalizeTrustedDevicePolicy(policy);
  if (!normalizedPolicy.enabled) {
    return { trusted: false, reason: 'policy_disabled' };
  }
  if (!user || user.status !== 'active') {
    return { trusted: false, reason: 'user_disabled' };
  }
  if (!user.two_factor_enabled) {
    return { trusted: false, reason: 'mfa_disabled' };
  }
  if (!device) {
    return { trusted: false, reason: 'invalid_token' };
  }
  if (device.tenant_id !== tenantId || device.end_user_id !== userId) {
    return { trusted: false, reason: 'invalid_token' };
  }
  if (!safeCompareTokenHash(tokenHash, device.token_hash)) {
    return { trusted: false, reason: 'invalid_token' };
  }
  if (device.revoked_at) {
    return { trusted: false, reason: 'revoked' };
  }
  const nowMs = now instanceof Date ? now.getTime() : Date.parse(String(now));
  const expiresMs =
    device.expires_at instanceof Date
      ? device.expires_at.getTime()
      : Date.parse(String(device.expires_at));
  if (!Number.isFinite(expiresMs) || expiresMs <= nowMs) {
    return { trusted: false, reason: 'expired' };
  }
  return {
    trusted: true,
    deviceId: device.id,
    expiresAt: new Date(expiresMs).toISOString(),
    deviceLabel: device.device_label || null,
  };
}
