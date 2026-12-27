import { z } from 'zod';

export const DEFAULT_MFA_BOMBING_POLICY = Object.freeze({
  enabled: true,
  threshold: 3,
  windowMinutes: 5,
  cooldownMinutes: 15,
});

export const mfaBombingPolicySchema = z
  .object({
    enabled: z.boolean(),
    threshold: z
      .number()
      .int()
      .min(2)
      .max(20)
      .default(DEFAULT_MFA_BOMBING_POLICY.threshold),
    windowMinutes: z
      .number()
      .int()
      .min(1)
      .max(60)
      .default(DEFAULT_MFA_BOMBING_POLICY.windowMinutes),
    cooldownMinutes: z
      .number()
      .int()
      .min(1)
      .max(1440)
      .default(DEFAULT_MFA_BOMBING_POLICY.cooldownMinutes),
  })
  .strict();

function clampInt(value, min, max, fallback) {
  const num = Number(value);
  if (!Number.isInteger(num)) return fallback;
  return Math.min(max, Math.max(min, num));
}

export function normalizeMfaBombingPolicy(raw) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  return {
    enabled:
      typeof source.enabled === 'boolean' ? source.enabled : DEFAULT_MFA_BOMBING_POLICY.enabled,
    threshold: clampInt(source.threshold, 2, 20, DEFAULT_MFA_BOMBING_POLICY.threshold),
    windowMinutes: clampInt(
      source.windowMinutes,
      1,
      60,
      DEFAULT_MFA_BOMBING_POLICY.windowMinutes
    ),
    cooldownMinutes: clampInt(
      source.cooldownMinutes,
      1,
      1440,
      DEFAULT_MFA_BOMBING_POLICY.cooldownMinutes
    ),
  };
}

/**
 * Determines whether a login push challenge should be blocked by an active
 * cooldown or trigger a new MFA bombing cooldown + security alert.
 */
export function shouldTriggerMfaBombingCooldown({
  policy,
  deniedOrExpiredCount = 0,
  activeCooldownUntil = null,
  now = new Date(),
}) {
  const normalizedPolicy = normalizeMfaBombingPolicy(policy);
  const nowMs = now instanceof Date ? now.getTime() : Date.parse(String(now));

  if (activeCooldownUntil) {
    const cooldownMs =
      activeCooldownUntil instanceof Date
        ? activeCooldownUntil.getTime()
        : Date.parse(String(activeCooldownUntil));
    if (Number.isFinite(cooldownMs) && cooldownMs > nowMs) {
      return {
        inCooldown: true,
        shouldTrigger: false,
        retryAfterSeconds: Math.max(1, Math.ceil((cooldownMs - nowMs) / 1000)),
        cooldownUntil: new Date(cooldownMs),
      };
    }
  }

  const count = Number.isFinite(Number(deniedOrExpiredCount))
    ? Math.max(0, Math.trunc(Number(deniedOrExpiredCount)))
    : 0;

  if (normalizedPolicy.enabled && count >= normalizedPolicy.threshold) {
    const cooldownMs = nowMs + normalizedPolicy.cooldownMinutes * 60_000;
    return {
      inCooldown: false,
      shouldTrigger: true,
      retryAfterSeconds: normalizedPolicy.cooldownMinutes * 60,
      cooldownUntil: new Date(cooldownMs),
    };
  }

  return {
    inCooldown: false,
    shouldTrigger: false,
    retryAfterSeconds: 0,
    cooldownUntil: null,
  };
}
