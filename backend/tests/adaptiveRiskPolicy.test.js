import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_ADAPTIVE_MFA_POLICY,
  adaptiveMfaPolicySchema,
  endUserContextSchema,
  evaluateAdaptiveRisk,
  extractCountryFromLocation,
  hashDeviceSignal,
  normalizeAdaptiveMfaPolicy,
  resolvePushRequestContext,
} from '../src/modules/endUsers/adaptiveRiskPolicy.js';
import { createRequireTenantApiKey } from '../src/modules/apiKeys/apiKeyAuth.middleware.js';

const enabledPolicy = {
  ...DEFAULT_ADAPTIVE_MFA_POLICY,
  enabled: true,
};

test('leaves baseMode untouched when policy is disabled', () => {
  const result = evaluateAdaptiveRisk({
    baseMode: 'number_choice',
    purpose: 'login',
    policy: { ...enabledPolicy, enabled: false },
    signals: {
      hasBaseline: true,
      ip: '203.0.113.50',
      country: 'DE',
      userAgent: 'NewBrowser/2.0',
      knownIps: ['198.51.100.1'],
      knownCountries: ['US'],
      knownDeviceFingerprints: ['OldBrowser/1.0'],
      recentFailedAttempts: 10,
    },
  });

  assert.deepEqual(result, {
    effectiveMode: 'number_choice',
    escalated: false,
    riskLevel: 'low',
    riskScore: 0,
    reasons: [],
  });
});

test('first login with no baseline does not falsely trigger new_ip, new_country, or unknown_device', () => {
  const result = evaluateAdaptiveRisk({
    baseMode: 'number_choice',
    purpose: 'login',
    policy: enabledPolicy,
    signals: {
      hasBaseline: false,
      ip: '203.0.113.50',
      country: 'DE',
      userAgent: 'FirstBrowser/1.0',
      knownIps: [],
      knownCountries: [],
      knownDeviceFingerprints: [],
      recentFailedAttempts: 0,
    },
  });

  assert.deepEqual(result, {
    effectiveMode: 'number_choice',
    escalated: false,
    riskLevel: 'low',
    riskScore: 0,
    reasons: [],
  });
});

test('escalates number_choice to number_entry on new IP, new country, unknown device, and recent failures', () => {
  const newIp = evaluateAdaptiveRisk({
    baseMode: 'number_choice',
    policy: enabledPolicy,
    signals: {
      hasBaseline: true,
      ip: '203.0.113.99',
      knownIps: ['198.51.100.1'],
    },
  });
  assert.equal(newIp.effectiveMode, 'number_entry');
  assert.equal(newIp.escalated, true);
  assert.equal(newIp.riskLevel, 'medium');
  assert.deepEqual(newIp.reasons, ['new_ip']);

  const newCountry = evaluateAdaptiveRisk({
    baseMode: 'number_choice',
    policy: enabledPolicy,
    signals: {
      hasBaseline: true,
      country: 'de',
      knownCountries: ['US'],
    },
  });
  assert.equal(newCountry.effectiveMode, 'number_entry');
  assert.equal(newCountry.escalated, true);
  assert.equal(newCountry.riskLevel, 'medium');
  assert.deepEqual(newCountry.reasons, ['new_country']);

  const unknownDevice = evaluateAdaptiveRisk({
    baseMode: 'number_choice',
    policy: enabledPolicy,
    signals: {
      hasBaseline: true,
      userAgent: 'NewDevice/3.0',
      knownDeviceFingerprints: ['known-device/1.0'],
    },
  });
  assert.equal(unknownDevice.effectiveMode, 'number_entry');
  assert.equal(unknownDevice.escalated, true);
  assert.equal(unknownDevice.riskLevel, 'medium');
  assert.deepEqual(unknownDevice.reasons, ['unknown_device']);

  const recentFailures = evaluateAdaptiveRisk({
    baseMode: 'standard',
    policy: { ...enabledPolicy, failureThreshold: 3 },
    signals: {
      hasBaseline: false,
      recentFailedAttempts: 3,
    },
  });
  assert.equal(recentFailures.effectiveMode, 'number_entry');
  assert.equal(recentFailures.escalated, true);
  assert.equal(recentFailures.riskLevel, 'high');
  assert.deepEqual(recentFailures.reasons, ['recent_failures']);
});

test('never downgrades number_entry mode', () => {
  const calm = evaluateAdaptiveRisk({
    baseMode: 'number_entry',
    policy: enabledPolicy,
    signals: {
      hasBaseline: true,
      ip: '198.51.100.1',
      country: 'US',
      userAgent: 'KnownBrowser/1.0',
      knownIps: ['198.51.100.1'],
      knownCountries: ['US'],
      knownDeviceFingerprints: ['KnownBrowser/1.0'],
      recentFailedAttempts: 0,
    },
  });
  assert.equal(calm.effectiveMode, 'number_entry');
  assert.equal(calm.escalated, false);
  assert.equal(calm.riskLevel, 'low');

  const risky = evaluateAdaptiveRisk({
    baseMode: 'number_entry',
    policy: enabledPolicy,
    signals: {
      hasBaseline: true,
      ip: '203.0.113.50',
      country: 'JP',
      knownIps: ['198.51.100.1'],
      knownCountries: ['US'],
      recentFailedAttempts: 5,
    },
  });
  assert.equal(risky.effectiveMode, 'number_entry');
  assert.equal(risky.escalated, false);
  assert.equal(risky.riskLevel, 'high');
  assert.deepEqual(risky.reasons, ['new_country', 'new_ip', 'recent_failures']);
});

test('never escalates test push challenges', () => {
  const result = evaluateAdaptiveRisk({
    baseMode: 'number_choice',
    purpose: 'test',
    policy: enabledPolicy,
    signals: {
      hasBaseline: true,
      ip: '203.0.113.50',
      country: 'DE',
      userAgent: 'NewBrowser/2.0',
      knownIps: ['198.51.100.1'],
      knownCountries: ['US'],
      knownDeviceFingerprints: ['OldBrowser/1.0'],
      recentFailedAttempts: 10,
    },
  });

  assert.deepEqual(result, {
    effectiveMode: 'number_choice',
    escalated: false,
    riskLevel: 'low',
    riskScore: 0,
    reasons: [],
  });
});

test('validates adaptiveMfaPolicy Zod schema bounds strictly', () => {
  const valid = adaptiveMfaPolicySchema.parse({
    enabled: true,
    escalateOnNewIp: true,
    escalateOnNewCountry: false,
    escalateOnUnknownDevice: true,
    escalateOnRecentFailures: true,
    failureThreshold: 5,
    failureWindowMinutes: 120,
  });
  assert.equal(valid.failureThreshold, 5);
  assert.equal(valid.failureWindowMinutes, 120);

  assert.throws(() => adaptiveMfaPolicySchema.parse({ enabled: true, failureThreshold: 0 }));
  assert.throws(() => adaptiveMfaPolicySchema.parse({ enabled: true, failureThreshold: 21 }));
  assert.throws(() => adaptiveMfaPolicySchema.parse({ enabled: true, failureWindowMinutes: 4 }));
  assert.throws(() =>
    adaptiveMfaPolicySchema.parse({ enabled: true, failureWindowMinutes: 1441 })
  );
  assert.throws(() =>
    adaptiveMfaPolicySchema.parse({ enabled: true, unknownExtraField: true })
  );
});

test('extracts country from location label and normalizes partial policies', () => {
  assert.equal(extractCountryFromLocation('San Francisco, California, US'), 'US');
  assert.equal(extractCountryFromLocation('de'), 'DE');
  assert.equal(extractCountryFromLocation('London'), null);
  assert.equal(extractCountryFromLocation('San Francisco, California'), null);
  assert.equal(extractCountryFromLocation(null), null);
  assert.equal(extractCountryFromLocation('XX'), null);

  const normalized = normalizeAdaptiveMfaPolicy({ enabled: true, failureThreshold: 999 });
  assert.equal(normalized.enabled, true);
  assert.equal(normalized.failureThreshold, 20);
  assert.equal(normalized.failureWindowMinutes, DEFAULT_ADAPTIVE_MFA_POLICY.failureWindowMinutes);
});

test('validates endUserContext schema strictly and sanitizes control chars', () => {
  const validIpv4 = endUserContextSchema.parse({
    ipAddress: '203.0.113.42',
    country: 'de',
    locationLabel: 'Berlin, DE\r\n\u0000',
    userAgent: 'Mozilla/5.0\t\nTest',
    deviceFingerprint: 'fp_abc123\u0007',
  });
  assert.deepEqual(validIpv4, {
    ipAddress: '203.0.113.42',
    country: 'DE',
    locationLabel: 'Berlin, DE',
    userAgent: 'Mozilla/5.0Test',
    deviceFingerprint: 'fp_abc123',
  });

  const validIpv6 = endUserContextSchema.parse({ ipAddress: '2001:db8::1' });
  assert.equal(validIpv6.ipAddress, '2001:db8::1');

  const mappedIpv4 = endUserContextSchema.parse({ ipAddress: '::ffff:198.51.100.10' });
  assert.equal(mappedIpv4.ipAddress, '198.51.100.10');

  assert.throws(() => endUserContextSchema.parse({ ipAddress: 'not-an-ip' }));
  assert.throws(() => endUserContextSchema.parse({ ipAddress: '203.0.113.1, 198.51.100.2' }));
  assert.throws(() => endUserContextSchema.parse({ country: 'USA' }));
  assert.throws(() => endUserContextSchema.parse({ country: '1A' }));
  assert.throws(() => endUserContextSchema.parse({ locationLabel: 'a'.repeat(121) }));
  assert.throws(() => endUserContextSchema.parse({ userAgent: 'a'.repeat(513) }));
  assert.throws(() => endUserContextSchema.parse({ deviceFingerprint: 'a'.repeat(129) }));
  assert.throws(() => endUserContextSchema.parse({ unexpected: true }));
});

test('adaptive MFA evaluates forwarded endUserContext over transport IP and falls back cleanly', () => {
  const transportClient = {
    ipAddress: '198.51.100.1',
    userAgent: 'AuthGuard-Node-SDK/1.0',
    location: { country: 'US', label: 'Ashburn, Virginia, US' },
  };

  // Forwarded end-user context overrides transport for login challenges
  const forwarded = resolvePushRequestContext({
    transportClient,
    endUserContext: endUserContextSchema.parse({
      ipAddress: '203.0.113.99',
      country: 'DE',
      locationLabel: 'Berlin, DE',
      userAgent: 'Mozilla/5.0 (Linux; Android 14)',
      deviceFingerprint: 'fp-new-device-99',
    }),
    challengePurpose: 'login',
  });
  assert.equal(forwarded.riskSource, 'end_user_context');
  assert.equal(forwarded.ipAddress, '203.0.113.99');
  assert.equal(forwarded.country, 'DE');
  assert.equal(forwarded.locationLabel, 'Berlin, DE');
  assert.equal(forwarded.userAgent, 'Mozilla/5.0 (Linux; Android 14)');
  assert.equal(forwarded.deviceFingerprint, 'fp-new-device-99');

  const risk = evaluateAdaptiveRisk({
    baseMode: 'number_choice',
    purpose: 'login',
    policy: enabledPolicy,
    signals: {
      hasBaseline: true,
      knownIps: ['198.51.100.1'],
      knownCountries: ['US'],
      knownDeviceFingerprints: ['fp-known-device-1'],
      ip: forwarded.ipAddress,
      country: forwarded.country,
      userAgent: forwarded.userAgent,
      deviceFingerprint: forwarded.deviceFingerprint,
    },
  });
  assert.equal(risk.effectiveMode, 'number_entry');
  assert.equal(risk.escalated, true);
  assert.deepEqual(risk.reasons, ['new_country', 'new_ip', 'unknown_device']);

  // Omitted or empty endUserContext falls back to transport
  const fallbackOmitted = resolvePushRequestContext({
    transportClient,
    endUserContext: undefined,
    challengePurpose: 'login',
  });
  assert.equal(fallbackOmitted.riskSource, 'transport');
  assert.equal(fallbackOmitted.ipAddress, '198.51.100.1');
  assert.equal(fallbackOmitted.country, 'US');
  assert.equal(fallbackOmitted.locationLabel, 'Ashburn, Virginia, US');
  assert.equal(fallbackOmitted.userAgent, 'AuthGuard-Node-SDK/1.0');

  const fallbackEmpty = resolvePushRequestContext({
    transportClient,
    endUserContext: {},
    challengePurpose: 'login',
  });
  assert.equal(fallbackEmpty.riskSource, 'transport');

  // Test pushes always ignore endUserContext
  const testCtx = resolvePushRequestContext({
    transportClient,
    endUserContext: { ipAddress: '203.0.113.99', country: 'DE' },
    challengePurpose: 'test',
  });
  assert.equal(testCtx.riskSource, 'transport');
  assert.equal(testCtx.ipAddress, '198.51.100.1');
});

test('hashed device fingerprint matches historical baseline without raw storage', () => {
  const fpHash = hashDeviceSignal('fp-laptop-abc-123');
  assert.match(fpHash, /^sha256:[a-f0-9]{64}$/);
  assert.equal(hashDeviceSignal(fpHash), fpHash); // idempotent

  // Same fingerprint with a different User-Agent matches historical hash
  const result = evaluateAdaptiveRisk({
    baseMode: 'number_choice',
    purpose: 'login',
    policy: enabledPolicy,
    signals: {
      hasBaseline: true,
      knownIps: ['203.0.113.10'],
      knownCountries: ['IN'],
      knownDeviceFingerprints: [fpHash],
      ip: '203.0.113.10',
      country: 'IN',
      userAgent: 'Mozilla/5.0 Chrome/131 (updated)',
      deviceFingerprint: 'fp-laptop-abc-123',
    },
  });
  assert.equal(result.effectiveMode, 'number_choice');
  assert.equal(result.escalated, false);
  assert.deepEqual(result.reasons, []);
});

test('endUserContext never alters API key IP allowlist transport enforcement', async () => {
  const apiKey = `agv2_live_${'a'.repeat(44)}`;
  const middleware = createRequireTenantApiKey({
    findKey: async () => ({
      id: 'key-1',
      tenant_id: 'tenant-1',
      name: 'Backend Key',
      environment: 'live',
      scopes: ['mfa:write'],
      expires_at: null,
      ip_allowlist: ['198.51.100.10/32'],
    }),
    audit: async () => {},
  });

  const req = {
    ip: '203.0.113.55',
    headers: {},
    body: {
      endUserContext: {
        ipAddress: '198.51.100.10',
      },
    },
    get(name) {
      return name.toLowerCase() === 'x-api-key' ? apiKey : undefined;
    },
  };

  let statusCode = null;
  let responseBody = null;
  let nextCalled = false;
  const res = {
    status(code) {
      statusCode = code;
      return this;
    },
    json(payload) {
      responseBody = payload;
      return this;
    },
  };

  await middleware(req, res, () => {
    nextCalled = true;
  });

  assert.equal(nextCalled, false);
  assert.equal(statusCode, 403);
  assert.equal(responseBody?.error?.code, 'API_KEY_IP_NOT_ALLOWED');
});
