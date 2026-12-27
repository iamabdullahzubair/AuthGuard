import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import {
  DEFAULT_TRUSTED_DEVICE_POLICY,
  trustedDevicePolicySchema,
  normalizeTrustedDevicePolicy,
  generateTrustedDeviceToken,
  hashTrustedDeviceToken,
  safeCompareTokenHash,
  sanitizeDeviceLabel,
  computeTrustedDeviceExpiry,
  selectDevicesToEvict,
  evaluateTrustedDeviceVerification,
} from '../src/modules/endUsers/trustedDevices.js';

test('DEFAULT_TRUSTED_DEVICE_POLICY is disabled by default with safe bounds', () => {
  assert.deepEqual(DEFAULT_TRUSTED_DEVICE_POLICY, {
    enabled: false,
    durationDays: 30,
    maxDevicesPerUser: 5,
  });

  const parsed = trustedDevicePolicySchema.safeParse(DEFAULT_TRUSTED_DEVICE_POLICY);
  assert.equal(parsed.success, true);
  assert.deepEqual(parsed.data, DEFAULT_TRUSTED_DEVICE_POLICY);
});

test('trustedDevicePolicySchema enforces strict bounds and rejects unknown keys', () => {
  assert.equal(trustedDevicePolicySchema.safeParse({ enabled: true }).success, true);
  assert.equal(
    trustedDevicePolicySchema.safeParse({
      enabled: true,
      durationDays: 1,
      maxDevicesPerUser: 1,
    }).success,
    true
  );
  assert.equal(
    trustedDevicePolicySchema.safeParse({
      enabled: true,
      durationDays: 90,
      maxDevicesPerUser: 20,
    }).success,
    true
  );
  assert.equal(
    trustedDevicePolicySchema.safeParse({ enabled: true, durationDays: 0 }).success,
    false
  );
  assert.equal(
    trustedDevicePolicySchema.safeParse({ enabled: true, durationDays: 91 }).success,
    false
  );
  assert.equal(
    trustedDevicePolicySchema.safeParse({ enabled: true, maxDevicesPerUser: 0 }).success,
    false
  );
  assert.equal(
    trustedDevicePolicySchema.safeParse({ enabled: true, maxDevicesPerUser: 21 }).success,
    false
  );
  assert.equal(
    trustedDevicePolicySchema.safeParse({ enabled: true, durationDays: 7.5 }).success,
    false
  );
  assert.equal(
    trustedDevicePolicySchema.safeParse({ enabled: true, unknownFlag: true }).success,
    false
  );
});

test('normalizeTrustedDevicePolicy clamps out-of-range values and falls back cleanly', () => {
  assert.deepEqual(normalizeTrustedDevicePolicy(null), DEFAULT_TRUSTED_DEVICE_POLICY);
  assert.deepEqual(normalizeTrustedDevicePolicy('invalid'), DEFAULT_TRUSTED_DEVICE_POLICY);
  assert.deepEqual(
    normalizeTrustedDevicePolicy({
      enabled: true,
      durationDays: 999,
      maxDevicesPerUser: -5,
    }),
    {
      enabled: true,
      durationDays: 90,
      maxDevicesPerUser: 1,
    }
  );
});

test('generateTrustedDeviceToken and hashTrustedDeviceToken produce high-entropy SHA-256 digests', () => {
  const token1 = generateTrustedDeviceToken();
  const token2 = generateTrustedDeviceToken();
  assert.notEqual(token1, token2);
  assert.equal(Buffer.from(token1, 'base64url').length, 32);

  const hash1 = hashTrustedDeviceToken(token1);
  assert.match(hash1, /^[a-f0-9]{64}$/);
  assert.notEqual(hash1, token1);

  const expected = crypto.createHash('sha256').update(token1).digest('hex');
  assert.equal(hash1, expected);
  assert.equal(safeCompareTokenHash(hash1, expected), true);
  assert.equal(safeCompareTokenHash(hash1, hashTrustedDeviceToken(token2)), false);
  assert.equal(safeCompareTokenHash(hash1, 'not-a-hash'), false);
  assert.throws(() => hashTrustedDeviceToken(''));
  assert.throws(() => hashTrustedDeviceToken(null));
});

test('sanitizeDeviceLabel strips control chars and truncates cleanly', () => {
  assert.equal(sanitizeDeviceLabel('  Chrome\non\tWindows  '), 'Chrome on Windows');
  assert.equal(sanitizeDeviceLabel('   '), null);
  assert.equal(sanitizeDeviceLabel(null), null);
  assert.equal(sanitizeDeviceLabel('a'.repeat(200)).length, 120);
});

test('computeTrustedDeviceExpiry adds durationDays accurately', () => {
  const now = new Date('2026-01-01T00:00:00.000Z');
  assert.equal(
    computeTrustedDeviceExpiry(30, now).toISOString(),
    '2026-01-31T00:00:00.000Z'
  );
  assert.equal(
    computeTrustedDeviceExpiry(1, now).toISOString(),
    '2026-01-02T00:00:00.000Z'
  );
});

test('selectDevicesToEvict evicts oldest active devices when at or over maxDevicesPerUser', () => {
  const devices = [
    { id: 'd3', last_used_at: '2026-01-03T00:00:00Z', created_at: '2026-01-01T00:00:00Z' },
    { id: 'd1', last_used_at: '2026-01-01T00:00:00Z', created_at: '2026-01-01T00:00:00Z' },
    { id: 'd2', last_used_at: '2026-01-02T00:00:00Z', created_at: '2026-01-01T00:00:00Z' },
  ];

  // Under limit: no eviction
  assert.deepEqual(selectDevicesToEvict(devices, 4), []);
  // At limit (3 active, max 3): evict oldest 1 so after insert there are 3
  assert.deepEqual(selectDevicesToEvict(devices, 3), ['d1']);
  // Over limit (3 active, max 2): evict oldest 2 so after insert there are 2
  assert.deepEqual(selectDevicesToEvict(devices, 2), ['d1', 'd2']);
  // Max 1: evict all 3 existing
  assert.deepEqual(selectDevicesToEvict(devices, 1), ['d1', 'd2', 'd3']);
});

test('evaluateTrustedDeviceVerification succeeds for valid active device and fails closed otherwise', () => {
  const now = new Date('2026-01-10T00:00:00.000Z');
  const token = generateTrustedDeviceToken();
  const tokenHash = hashTrustedDeviceToken(token);
  const basePolicy = { enabled: true, durationDays: 30, maxDevicesPerUser: 5 };
  const baseUser = { status: 'active', two_factor_enabled: true };
  const baseDevice = {
    id: 'dev-1',
    tenant_id: 'tenant-1',
    end_user_id: 'user-1',
    token_hash: tokenHash,
    device_label: 'Chrome on Windows',
    expires_at: new Date('2026-02-01T00:00:00.000Z'),
    revoked_at: null,
  };

  // Valid
  assert.deepEqual(
    evaluateTrustedDeviceVerification({
      policy: basePolicy,
      tenantId: 'tenant-1',
      userId: 'user-1',
      user: baseUser,
      device: baseDevice,
      tokenHash,
      now,
    }),
    {
      trusted: true,
      deviceId: 'dev-1',
      expiresAt: '2026-02-01T00:00:00.000Z',
      deviceLabel: 'Chrome on Windows',
    }
  );

  // Policy disabled
  assert.deepEqual(
    evaluateTrustedDeviceVerification({
      policy: { ...basePolicy, enabled: false },
      tenantId: 'tenant-1',
      userId: 'user-1',
      user: baseUser,
      device: baseDevice,
      tokenHash,
      now,
    }),
    { trusted: false, reason: 'policy_disabled' }
  );

  // User disabled
  assert.deepEqual(
    evaluateTrustedDeviceVerification({
      policy: basePolicy,
      tenantId: 'tenant-1',
      userId: 'user-1',
      user: { status: 'disabled', two_factor_enabled: true },
      device: baseDevice,
      tokenHash,
      now,
    }),
    { trusted: false, reason: 'user_disabled' }
  );

  // 2FA disabled
  assert.deepEqual(
    evaluateTrustedDeviceVerification({
      policy: basePolicy,
      tenantId: 'tenant-1',
      userId: 'user-1',
      user: { status: 'active', two_factor_enabled: false },
      device: baseDevice,
      tokenHash,
      now,
    }),
    { trusted: false, reason: 'mfa_disabled' }
  );

  // Missing device
  assert.deepEqual(
    evaluateTrustedDeviceVerification({
      policy: basePolicy,
      tenantId: 'tenant-1',
      userId: 'user-1',
      user: baseUser,
      device: null,
      tokenHash,
      now,
    }),
    { trusted: false, reason: 'invalid_token' }
  );

  // Wrong tenant
  assert.deepEqual(
    evaluateTrustedDeviceVerification({
      policy: basePolicy,
      tenantId: 'tenant-2',
      userId: 'user-1',
      user: baseUser,
      device: baseDevice,
      tokenHash,
      now,
    }),
    { trusted: false, reason: 'invalid_token' }
  );

  // Wrong user
  assert.deepEqual(
    evaluateTrustedDeviceVerification({
      policy: basePolicy,
      tenantId: 'tenant-1',
      userId: 'user-2',
      user: baseUser,
      device: baseDevice,
      tokenHash,
      now,
    }),
    { trusted: false, reason: 'invalid_token' }
  );

  // Wrong hash
  assert.deepEqual(
    evaluateTrustedDeviceVerification({
      policy: basePolicy,
      tenantId: 'tenant-1',
      userId: 'user-1',
      user: baseUser,
      device: baseDevice,
      tokenHash: hashTrustedDeviceToken(generateTrustedDeviceToken()),
      now,
    }),
    { trusted: false, reason: 'invalid_token' }
  );

  // Revoked
  assert.deepEqual(
    evaluateTrustedDeviceVerification({
      policy: basePolicy,
      tenantId: 'tenant-1',
      userId: 'user-1',
      user: baseUser,
      device: { ...baseDevice, revoked_at: new Date('2026-01-09T00:00:00.000Z') },
      tokenHash,
      now,
    }),
    { trusted: false, reason: 'revoked' }
  );

  // Expired
  assert.deepEqual(
    evaluateTrustedDeviceVerification({
      policy: basePolicy,
      tenantId: 'tenant-1',
      userId: 'user-1',
      user: baseUser,
      device: { ...baseDevice, expires_at: new Date('2026-01-09T23:59:59.000Z') },
      tokenHash,
      now,
    }),
    { trusted: false, reason: 'expired' }
  );
});

test('migration, repository, and routes enforce multi-tenancy, hashing, and reset revocation', () => {
  const migration = fs.readFileSync(
    new URL('../migrations/029_trusted_devices.js', import.meta.url),
    'utf8'
  );
  assert.match(migration, /trusted_device_policy JSONB NOT NULL/);
  assert.match(migration, /CREATE TABLE IF NOT EXISTS end_user_trusted_devices/);
  assert.match(migration, /token_hash TEXT NOT NULL UNIQUE/);
  assert.doesNotMatch(migration, /idx_end_user_trusted_devices_token_hash/);
  assert.match(migration, /export async function down\(client\)/);

  const repo = fs.readFileSync(
    new URL('../src/modules/endUsers/endUsers.repository.js', import.meta.url),
    'utf8'
  );
  // resetEndUserFactor revokes all active trusted devices
  const resetStart = repo.indexOf('export async function resetEndUserFactor');
  const resetEnd = repo.indexOf('export async function getUserLoginRiskSignals', resetStart);
  const resetBlock = repo.slice(resetStart, resetEnd);
  assert.match(resetBlock, /UPDATE end_user_trusted_devices SET revoked_at = NOW\(\)/);
  assert.match(resetBlock, /revokedTrustedDeviceCount/);

  // listTrustedDevices never selects token_hash
  const listStart = repo.indexOf('export async function listTrustedDevices');
  const listEnd = repo.indexOf('export async function revokeTrustedDevice', listStart);
  const listBlock = repo.slice(listStart, listEnd);
  assert.doesNotMatch(listBlock, /token_hash/);
  assert.match(listBlock, /tenant_id = \$1 AND end_user_id = \$2/);

  // issueTrustedDevice checks policy.enabled, status, two_factor_enabled, and evicts inside a transaction
  const issueStart = repo.indexOf('export async function issueTrustedDevice');
  const issueEnd = repo.indexOf('export async function verifyAndTouchTrustedDevice', issueStart);
  const issueBlock = repo.slice(issueStart, issueEnd);
  assert.match(issueBlock, /beginOperation\(\)/);
  assert.match(issueBlock, /two_factor_enabled/);
  assert.match(issueBlock, /policy\.enabled/);
  assert.match(issueBlock, /selectDevicesToEvict/);

  // Routes expose dashboard + integration endpoints with trusted_devices:manage scope and rate limit on verify
  const routes = fs.readFileSync(
    new URL('../src/modules/endUsers/endUsers.routes.js', import.meta.url),
    'utf8'
  );
  assert.match(routes, /'\/:userId\/trusted-devices'/);
  assert.match(routes, /'\/users\/:userId\/trusted-devices'/);
  assert.match(routes, /'\/users\/:userId\/trusted-devices\/verify'/);
  assert.match(routes, /limitTrustedDeviceVerifyAttempts/);
  assert.match(routes, /requireApiKeyScope\('trusted_devices:manage'\)/);

  // Rate limiter defines limitTrustedDeviceVerifyAttempts returning 429 TRUSTED_DEVICE_RATE_LIMITED
  const rateLimit = fs.readFileSync(
    new URL('../src/modules/endUsers/endUserTotpRateLimit.js', import.meta.url),
    'utf8'
  );
  assert.match(rateLimit, /export async function limitTrustedDeviceVerifyAttempts/);
  assert.match(rateLimit, /TRUSTED_DEVICE_RATE_LIMITED/);

  // Controller validates UUID params on all trusted-device handlers
  const controller = fs.readFileSync(
    new URL('../src/modules/endUsers/endUsers.controller.js', import.meta.url),
    'utf8'
  );
  for (const [name, nextName] of [
    ['async trustedDevices(req, res)', 'async revokeTrustedDevice(req, res)'],
    ['async revokeTrustedDevice(req, res)', 'async integrationIssueTrustedDevice(req, res)'],
    ['async integrationIssueTrustedDevice(req, res)', 'async integrationVerifyTrustedDevice(req, res)'],
    ['async integrationVerifyTrustedDevice(req, res)', 'async createPushLoginChallenge(req, res)'],
  ]) {
    const start = controller.indexOf(name);
    const end = controller.indexOf(nextName, start);
    const block = controller.slice(start, end);
    assert.match(block, /userId:\s*z\.string\(\)\.uuid\(\)/);
    if (name.includes('revokeTrustedDevice')) {
      assert.match(block, /deviceId:\s*z\.string\(\)\.uuid\(\)/);
    }
  }
});
