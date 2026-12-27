import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  DEFAULT_MFA_BOMBING_POLICY,
  mfaBombingPolicySchema,
  normalizeMfaBombingPolicy,
  shouldTriggerMfaBombingCooldown,
} from '../src/modules/endUsers/mfaBombingPolicy.js';
import { EndUserError } from '../src/modules/endUsers/endUsers.service.js';

test('DEFAULT_MFA_BOMBING_POLICY has safe defaults and passes Zod schema', () => {
  assert.deepEqual(DEFAULT_MFA_BOMBING_POLICY, {
    enabled: true,
    threshold: 3,
    windowMinutes: 5,
    cooldownMinutes: 15,
  });

  const parsed = mfaBombingPolicySchema.safeParse(DEFAULT_MFA_BOMBING_POLICY);
  assert.equal(parsed.success, true);
  assert.deepEqual(parsed.data, DEFAULT_MFA_BOMBING_POLICY);
});

test('mfaBombingPolicySchema enforces strict bounds and rejects unknown keys', () => {
  assert.equal(mfaBombingPolicySchema.safeParse({ enabled: false }).success, true);
  assert.equal(
    mfaBombingPolicySchema.safeParse({
      enabled: true,
      threshold: 1,
      windowMinutes: 5,
      cooldownMinutes: 15,
    }).success,
    false
  );
  assert.equal(
    mfaBombingPolicySchema.safeParse({
      enabled: true,
      threshold: 21,
      windowMinutes: 5,
      cooldownMinutes: 15,
    }).success,
    false
  );
  assert.equal(
    mfaBombingPolicySchema.safeParse({
      enabled: true,
      threshold: 3,
      windowMinutes: 0,
      cooldownMinutes: 15,
    }).success,
    false
  );
  assert.equal(
    mfaBombingPolicySchema.safeParse({
      enabled: true,
      threshold: 3,
      windowMinutes: 61,
      cooldownMinutes: 15,
    }).success,
    false
  );
  assert.equal(
    mfaBombingPolicySchema.safeParse({
      enabled: true,
      threshold: 3,
      windowMinutes: 5,
      cooldownMinutes: 0,
    }).success,
    false
  );
  assert.equal(
    mfaBombingPolicySchema.safeParse({
      enabled: true,
      threshold: 3,
      windowMinutes: 5,
      cooldownMinutes: 1441,
    }).success,
    false
  );
  assert.equal(
    mfaBombingPolicySchema.safeParse({
      enabled: true,
      extraKey: true,
    }).success,
    false
  );
});

test('normalizeMfaBombingPolicy clamps out-of-range values and falls back cleanly', () => {
  assert.deepEqual(normalizeMfaBombingPolicy(null), DEFAULT_MFA_BOMBING_POLICY);
  assert.deepEqual(normalizeMfaBombingPolicy('invalid'), DEFAULT_MFA_BOMBING_POLICY);
  assert.deepEqual(
    normalizeMfaBombingPolicy({
      enabled: false,
      threshold: 99,
      windowMinutes: -10,
      cooldownMinutes: 9999,
    }),
    {
      enabled: false,
      threshold: 20,
      windowMinutes: 1,
      cooldownMinutes: 1440,
    }
  );
});

test('shouldTriggerMfaBombingCooldown triggers at threshold (3+ denied/expired in 5 min)', () => {
  const now = new Date('2026-12-26T23:00:00.000Z');

  const below = shouldTriggerMfaBombingCooldown({
    policy: DEFAULT_MFA_BOMBING_POLICY,
    deniedOrExpiredCount: 2,
    activeCooldownUntil: null,
    now,
  });
  assert.deepEqual(below, {
    inCooldown: false,
    shouldTrigger: false,
    retryAfterSeconds: 0,
    cooldownUntil: null,
  });

  const atThreshold = shouldTriggerMfaBombingCooldown({
    policy: DEFAULT_MFA_BOMBING_POLICY,
    deniedOrExpiredCount: 3,
    activeCooldownUntil: null,
    now,
  });
  assert.equal(atThreshold.inCooldown, false);
  assert.equal(atThreshold.shouldTrigger, true);
  assert.equal(atThreshold.retryAfterSeconds, 15 * 60);
  assert.equal(atThreshold.cooldownUntil.toISOString(), '2026-12-26T23:15:00.000Z');
});

test('shouldTriggerMfaBombingCooldown blocks while active cooldown is in future and ignores disabled policy for new triggers', () => {
  const now = new Date('2026-12-26T23:00:00.000Z');
  const activeUntil = new Date('2026-12-26T23:02:30.000Z');

  const duringCooldown = shouldTriggerMfaBombingCooldown({
    policy: { ...DEFAULT_MFA_BOMBING_POLICY, enabled: false },
    deniedOrExpiredCount: 0,
    activeCooldownUntil: activeUntil,
    now,
  });
  assert.equal(duringCooldown.inCooldown, true);
  assert.equal(duringCooldown.shouldTrigger, false);
  assert.equal(duringCooldown.retryAfterSeconds, 150);
  assert.equal(duringCooldown.cooldownUntil.toISOString(), activeUntil.toISOString());

  const expiredCooldown = shouldTriggerMfaBombingCooldown({
    policy: { ...DEFAULT_MFA_BOMBING_POLICY, enabled: false },
    deniedOrExpiredCount: 10,
    activeCooldownUntil: new Date('2026-12-26T22:59:59.000Z'),
    now,
  });
  assert.equal(expiredCooldown.inCooldown, false);
  assert.equal(expiredCooldown.shouldTrigger, false);
  assert.equal(expiredCooldown.retryAfterSeconds, 0);
});

test('EndUserError preserves retryAfterSeconds for HTTP 429 Retry-After header', () => {
  const err = new EndUserError(429, 'Cooldown active', 'PUSH_MFA_COOLDOWN', {
    retryAfterSeconds: 900,
  });
  assert.equal(err.status, 429);
  assert.equal(err.code, 'PUSH_MFA_COOLDOWN');
  assert.equal(err.retryAfterSeconds, 900);
});

test('repository & service enforce purpose=login, commit-before-429, and strict tenant scoping', () => {
  const repoSource = fs.readFileSync(
    new URL('../src/modules/endUsers/endUsers.repository.js', import.meta.url),
    'utf8'
  );
  const serviceSource = fs.readFileSync(
    new URL('../src/modules/endUsers/endUsers.service.js', import.meta.url),
    'utf8'
  );
  const settingsRepoSource = fs.readFileSync(
    new URL('../src/modules/tenantSettings/tenantSettings.repository.js', import.meta.url),
    'utf8'
  );
  const webhookCtrlSource = fs.readFileSync(
    new URL('../src/modules/webhooks/webhookManagement.controller.js', import.meta.url),
    'utf8'
  );
  const appSource = fs.readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');

  // Test pushes are never counted in bombing detection.
  assert.match(repoSource, /countRecentFailedPushLogins[\s\S]*?purpose = 'login'/);
  assert.match(repoSource, /countRecentFailedPushLogins[\s\S]*?tenant_id = \$1/);
  assert.match(repoSource, /countRecentFailedPushLogins[\s\S]*?end_user_id = \$2/);

  // Cooldown + alert + webhook event emitted inside applyPushCooldownAndRecordAlert.
  assert.match(repoSource, /event: 'security\.mfa_bombing_detected'/);
  assert.match(repoSource, /INSERT INTO security_alerts/);
  assert.match(repoSource, /SET push_cooldown_until = \$3::timestamptz/);

  // Webhook subscription allows security.mfa_bombing_detected.
  assert.match(webhookCtrlSource, /'security\.mfa_bombing_detected'/);

  // Service returns cooldown result from inRequestTransaction so DB commits BEFORE throwing 429.
  assert.match(serviceSource, /if \(challengePurpose === 'login'\)[\s\S]*?cooldown: true/);
  assert.match(serviceSource, /if \(created\.cooldown\)[\s\S]*?END_USER_MFA_BOMBING_DETECTED[\s\S]*?PUSH_MFA_COOLDOWN/);
  assert.match(appSource, /res\.set\('Retry-After', String\(error\.retryAfterSeconds\)\)/);

  // Cross-tenant isolation on alerts listing & updating.
  assert.match(settingsRepoSource, /listSecurityAlerts[\s\S]*?a\.tenant_id = \$1/);
  assert.match(settingsRepoSource, /updateSecurityAlertStatus[\s\S]*?WHERE a\.tenant_id = \$1 AND a\.id = \$2/);
  assert.match(settingsRepoSource, /UPDATE security_alerts[\s\S]*?WHERE tenant_id = \$1 AND id = \$2/);
});

test('controller, idempotency middleware, and repository lock prevent rollback and duplicate alerts', () => {
  const controllerSource = fs.readFileSync(
    new URL('../src/modules/endUsers/endUsers.controller.js', import.meta.url),
    'utf8'
  );
  const idempotencySource = fs.readFileSync(
    new URL('../src/modules/apiKeys/idempotency.middleware.js', import.meta.url),
    'utf8'
  );
  const repoSource = fs.readFileSync(
    new URL('../src/modules/endUsers/endUsers.repository.js', import.meta.url),
    'utf8'
  );

  // Both push login and test push handlers catch PUSH_MFA_COOLDOWN, set Retry-After, and return 429 JSON.
  const cooldownCatches = controllerSource.match(
    /if \(error\.code !== 'PUSH_MFA_COOLDOWN'\) throw error;[\s\S]*?res\.set\('Retry-After',[\s\S]*?statusCode:\s*429/g
  );
  assert.equal(cooldownCatches?.length, 2);

  // Idempotency middleware supports buffered headers and commits on PUSH_MFA_COOLDOWN 429.
  assert.match(idempotencySource, /commitOn429\s*=\s*new Set\(\['ENROLLMENT_ATTEMPTS_EXCEEDED',\s*'PUSH_MFA_COOLDOWN'\]\)/);
  assert.match(idempotencySource, /set\(name,\s*value\)/);
  assert.match(idempotencySource, /res\.set\(headerName,\s*String\(headerValue\)\)/);

  // applyPushCooldownAndRecordAlert locks the end_users row FOR UPDATE before checking cooldown/inserting alert.
  assert.match(
    repoSource,
    /applyPushCooldownAndRecordAlert[\s\S]*?SELECT push_cooldown_until[\s\S]*?FROM end_users[\s\S]*?WHERE tenant_id = \$1 AND id = \$2[\s\S]*?FOR UPDATE[\s\S]*?alreadyInCooldown:\s*true/
  );
});
