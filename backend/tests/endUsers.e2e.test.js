import { createPushLoginChallenge } from '../src/modules/endUsers/endUsers.service.js';
import {
  findStaleQueuedDeliveries,
  repairStaleDelivery,
} from '../src/modules/webhooks/webhookRepository.js';
import { runIdempotent } from '../src/modules/apiKeys/idempotency.middleware.js';
import { deferUntilCommit, requestDb } from '../src/db/requestTransaction.js';
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { app } from '../src/app.js';
import { pool } from '../src/db/pool.js';
import { closeRedis, connectRedis } from '../src/infra/redis/redisClient.js';

after(async () => {
  await closeRedis();
  await pool.end();
});

const b32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function decodeBase32(text) {
  let bits = 0;
  let acc = 0;
  const out = [];

  for (const ch of text) {
    const n = b32.indexOf(ch);
    acc = (acc << 5) | n;
    bits += 5;
    if (bits >= 8) {
      out.push((acc >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }

  return Buffer.from(out);
}

function code(secret, time = Date.now()) {
  const counter = Math.floor(time / 30000);
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(BigInt(counter));
  const digest = crypto.createHmac('sha1', decodeBase32(secret)).update(message).digest();
  const offset = digest.at(-1) & 15;
  return String((digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

const uuid = () => crypto.randomUUID();

test('end-user onboarding, TOTP, mobile push login, API key revocation and tenant scope', async (t) => {
  const suffix = uuid();
  const tenantId = uuid();
  const otherTenantId = uuid();
  const ownerId = uuid();
  const sessionId = uuid();
  const token = crypto.randomBytes(32).toString('hex');
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  const mobileSigningKeys = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const mobilePublicKey = mobileSigningKeys.publicKey.export({ format: 'jwk' });
  let keyId;
  let apiSecret;
  const otherSecret = `agv2_test_${crypto.randomBytes(32).toString('base64url')}`;

  let server;
  let base;

  try {
    await connectRedis();

    await pool.query(
      `INSERT INTO tenants(id, name, slug, status, tier) VALUES($1, $2, $3, 'active', 'test')`,
      [tenantId, 'V2 end-user e2e', `e2e-${suffix}`]
    );
    await pool.query(
      `INSERT INTO tenants(id, name, slug, status, tier) VALUES($1, $2, $3, 'active', 'test')`,
      [otherTenantId, 'V2 other tenant e2e', `e2e-other-${suffix}`]
    );
    await pool.query(
      `INSERT INTO api_keys(id, tenant_id, name, key_prefix, key_hash, environment, is_active)
       VALUES($1, $2, 'other tenant key', $3, $4, 'test', true)`,
      [
        uuid(),
        otherTenantId,
        otherSecret.slice(0, 16),
        crypto.createHash('sha256').update(otherSecret).digest('hex'),
      ]
    );
    await pool.query(
      `INSERT INTO tenant_members(id, tenant_id, email, password_hash, role, is_super_admin)
       VALUES($1, $2, $3, 'test-only-hash', 'owner', false)`,
      [ownerId, tenantId, `e2e-${suffix}@example.invalid`]
    );
    await pool.query(
      `INSERT INTO auth_sessions(id, member_id, token_hash, expires_at, device_name, device_type)
       VALUES($1, $2, $3, NOW() + INTERVAL '1 hour', 'e2e', 'web')`,
      [sessionId, ownerId, tokenHash]
    );

    server = app.listen(0, '127.0.0.1');
    await new Promise((resolve, reject) => {
      server.once('listening', resolve);
      server.once('error', reject);
    });
    base = `http://127.0.0.1:${server.address().port}/api/v2`;

    const ownerHeaders = {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    };

    const onboardingBefore = await fetch(`${base}/tours/tenant.dashboard?version=1`, {
      headers: ownerHeaders,
    });
    assert.equal(onboardingBefore.status, 200);
    assert.equal((await onboardingBefore.json()).data.progress, null);
    const onboardingComplete = await fetch(`${base}/tours/tenant.dashboard`, {
      method: 'PUT',
      headers: ownerHeaders,
      body: JSON.stringify({ version: 1, status: 'completed', currentStep: 2 }),
    });
    assert.equal(onboardingComplete.status, 200);
    assert.equal((await onboardingComplete.json()).data.progress.status, 'completed');
    const onboardingAfter = await fetch(`${base}/tours/tenant.dashboard?version=1`, {
      headers: ownerHeaders,
    });
    assert.equal((await onboardingAfter.json()).data.progress.status, 'completed');

    const tenantStats = await fetch(`${base}/tenant/stats`, { headers: ownerHeaders });
    assert.equal(tenantStats.status, 200);
    assert.equal((await tenantStats.json()).data.users.total, 0);
    const branding = await fetch(`${base}/tenant/branding`, {
      method: 'PATCH',
      headers: ownerHeaders,
      body: JSON.stringify({ issuerName: 'E2E workspace', primaryColor: '#356a4c' }),
    });
    assert.equal(branding.status, 200);
    assert.equal((await branding.json()).data.branding.issuerName, 'E2E workspace');

    const privateHeaderValue = `secret-${suffix}`;
    const webhookCreate = await fetch(`${base}/webhooks`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({
        url: 'https://example.com/authguard-test',
        events: ['login.approved'],
        customHeaders: { 'X-Private-Token': privateHeaderValue },
      }),
    });
    assert.equal(webhookCreate.status, 201);
    const webhookCreated = (await webhookCreate.json()).data;
    assert.ok(webhookCreated.secret);
    const webhookList = await fetch(`${base}/webhooks`, { headers: ownerHeaders });
    const webhookListData = await webhookList.json();
    assert.equal(webhookList.status, 200);
    assert.deepEqual(webhookListData.data.webhooks[0].customHeaderNames, ['X-Private-Token']);
    assert.equal(JSON.stringify(webhookListData).includes(privateHeaderValue), false);
    const webhookUpdate = await fetch(`${base}/webhooks/${webhookCreated.webhook.id}`, {
      method: 'PATCH',
      headers: ownerHeaders,
      body: JSON.stringify({ isActive: false }),
    });
    assert.equal(webhookUpdate.status, 200);
    const pausedTest = await fetch(`${base}/webhooks/${webhookCreated.webhook.id}/test`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({}),
    });
    assert.equal(pausedTest.status, 404);
    const webhookResume = await fetch(`${base}/webhooks/${webhookCreated.webhook.id}`, {
      method: 'PATCH',
      headers: ownerHeaders,
      body: JSON.stringify({ isActive: true }),
    });
    assert.equal(webhookResume.status, 200);
    const webhookTest = await fetch(`${base}/webhooks/${webhookCreated.webhook.id}/test`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({ data: { source: 'e2e' } }),
    });
    assert.equal(webhookTest.status, 202);
    const webhookDeliveries = await fetch(`${base}/webhooks/deliveries`, {
      headers: ownerHeaders,
    });
    assert.ok(
      (await webhookDeliveries.json()).data.deliveries.some((row) => row.event === 'webhook.test')
    );
    const failedOutboxId = uuid();
    const failedJobId = uuid();
    const failedDeliveryId = uuid();
    await pool.query(
      `INSERT INTO webhook_outbox(id, tenant_id, event, payload, status, processed_at)
       VALUES($1, $2, 'webhook.test', '{"data":{"source":"retry-e2e"}}', 'completed', NOW())`,
      [failedOutboxId, tenantId]
    );
    await pool.query(
      `INSERT INTO webhook_delivery_jobs(id, outbox_id, webhook_id, status, attempts)
       VALUES($1, $2, $3, 'dead', 1)`,
      [failedJobId, failedOutboxId, webhookCreated.webhook.id]
    );
    await pool.query(
      `INSERT INTO tenant_webhook_deliveries(id, outbox_id, webhook_id, job_id, attempt, response_status, success)
       VALUES($1, $2, $3, $4, 1, 503, false)`,
      [failedDeliveryId, failedOutboxId, webhookCreated.webhook.id, failedJobId]
    );
    await pool.query(
      "UPDATE webhook_delivery_jobs SET status='retrying', updated_at=NOW()-INTERVAL '3 minutes' WHERE id=$1",
      [failedJobId]
    );
    const stale = (await findStaleQueuedDeliveries('')).find((row) => row.id === failedJobId);
    assert.ok(stale);
    await repairStaleDelivery(stale, 'dead', 'Final queue failure');
    // A second relay using the old snapshot cannot reset a repaired delivery.
    await repairStaleDelivery(stale, 'pending', 'Late retry');
    const repaired = await pool.query('SELECT status FROM webhook_delivery_jobs WHERE id=$1', [
      failedJobId,
    ]);
    assert.equal(repaired.rows[0].status, 'dead');
    const retry = await fetch(`${base}/webhooks/deliveries/${failedDeliveryId}/retry`, {
      method: 'POST',
      headers: ownerHeaders,
      body: '{}',
    });
    assert.equal(retry.status, 202);
    const duplicateRetry = await fetch(`${base}/webhooks/deliveries/${failedDeliveryId}/retry`, {
      method: 'POST',
      headers: ownerHeaders,
      body: '{}',
    });
    assert.equal(duplicateRetry.status, 409);

    const cors = await fetch(`${base}/end-users/enrollments/complete`, {
      method: 'OPTIONS',
      headers: {
        Origin: 'http://localhost:3001',
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'content-type',
      },
    });
    assert.equal(cors.status, 204);
    assert.equal(cors.headers.get('access-control-allow-origin'), 'http://localhost:3001');

    const keyCreate = await fetch(`${base}/api-keys`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({
        name: 'e2e integration key',
        environment: 'live',
        scopes: ['users:read', 'users:write', 'users:manage', 'mfa:verify', 'push:request'],
        expiresInDays: 90,
      }),
    });
    assert.equal(keyCreate.status, 201);
    const managedKey = (await keyCreate.json()).data.apiKey;
    apiSecret = managedKey.secret;
    keyId = managedKey.id;
    assert.match(apiSecret, /^agv2_live_/);
    assert.deepEqual(managedKey.scopes, [
      'users:read',
      'users:write',
      'users:manage',
      'mfa:verify',
      'push:request',
    ]);
    assert.ok(new Date(managedKey.expires_at).getTime() > Date.now());

    const expiredKeyId = uuid();
    const expiredSecret = `agv2_test_${crypto.randomBytes(32).toString('base64url')}`;
    await pool.query(
      `INSERT INTO api_keys(id, tenant_id, name, key_prefix, key_hash, environment, is_active, expires_at)
       VALUES($1, $2, 'expired e2e key', $3, $4, 'test', true, NOW() - INTERVAL '1 minute')`,
      [
        expiredKeyId,
        tenantId,
        expiredSecret.slice(0, 16),
        crypto.createHash('sha256').update(expiredSecret).digest('hex'),
      ]
    );
    const expiredAuth = await fetch(
      `${base}/integration/users/status?email=expired@example.invalid`,
      {
        headers: { 'X-API-Key': expiredSecret },
      }
    );
    assert.equal(expiredAuth.status, 401);
    const expiredList = await fetch(`${base}/api-keys?status=expired`, { headers: ownerHeaders });
    assert.ok((await expiredList.json()).data.keys.some((key) => key.id === expiredKeyId));
    const expiredHistoryDelete = await fetch(`${base}/api-keys/${expiredKeyId}/permanent`, {
      method: 'DELETE',
      headers: ownerHeaders,
    });
    assert.equal(expiredHistoryDelete.status, 200);

    const keyHeaders = {
      'X-API-Key': apiSecret,
      'Content-Type': 'application/json',
    };

    // Fail after the domain write, then reuse the same key successfully.
    const request = {
      apiKey: { id: keyId },
      tenant: { id: tenantId },
      method: 'POST',
      baseUrl: '/api/v2/integration',
      path: '/users',
      get: () => 'onboard-' + suffix,
      body: { email: 'api-user-' + suffix + '@example.invalid', externalId: 'ext-' + suffix },
    };
    let notifications = 0;
    await assert.rejects(
      runIdempotent(request, {}, async (response) => {
        assert.equal(
          deferUntilCommit(async () => {
            notifications++;
          }),
          true
        );
        await requestDb().query('INSERT INTO end_users (id,tenant_id,email) VALUES ($1,$2,$3)', [
          uuid(),
          tenantId,
          request.body.email,
        ]);
        await requestDb().query(
          'DELETE FROM api_idempotency_records WHERE api_key_id=$1 AND idempotency_key=$2',
          [keyId, request.get()]
        );
        return response.status(201).json({ success: true });
      }),
      /claim lost/
    );
    assert.equal(notifications, 0);
    assert.equal(
      (
        await pool.query('SELECT id FROM end_users WHERE tenant_id=$1 AND email=$2', [
          tenantId,
          request.body.email,
        ])
      ).rowCount,
      0
    );
    // A retryable service failure must leave no cached response.
    await assert.rejects(
      runIdempotent(request, {}, async (response) =>
        response.status(503).json({ success: false, message: 'Temporary outage' })
      ),
      /Temporary outage/
    );
    const effectsRequest = { ...request, get: () => 'effect-' + suffix };
    const reply = {
      status() {
        return this;
      },
      type() {
        return this;
      },
      send(body) {
        return body;
      },
    };
    for (let replay = 0; replay < 2; replay++) {
      await runIdempotent(effectsRequest, reply, async (response) => {
        deferUntilCommit(async () => {
          notifications++;
        });
        assert.equal(notifications, 0);
        return response.status(201).json({ success: true });
      });
    }
    assert.equal(notifications, 1);
    const onboardRequest = () =>
      fetch(`${base}/integration/users`, {
        method: 'POST',
        headers: { ...keyHeaders, 'Idempotency-Key': `onboard-${suffix}` },
        body: JSON.stringify({
          email: `api-user-${suffix}@example.invalid`,
          externalId: `ext-${suffix}`,
        }),
      });
    const [onboardRes, concurrent] = await Promise.all([onboardRequest(), onboardRequest()]);
    assert.equal(concurrent.status, 201);
    assert.equal(onboardRes.status, 201);
    const onboard = await onboardRes.json();
    assert.deepEqual(await concurrent.json(), onboard);
    assert.equal(onboard.success, true);
    assert.match(onboard.data.enrollment.provisioningUri, /^otpauth:\/\/totp\//);
    assert.match(onboard.data.enrollment.provisioningQr, /^data:image\/png;base64,/);
    assert.equal(onboard.data.user.twoFactorEnabled, false);

    const onboardReplay = await fetch(`${base}/integration/users`, {
      method: 'POST',
      headers: { ...keyHeaders, 'Idempotency-Key': `onboard-${suffix}` },
      body: JSON.stringify({
        externalId: `ext-${suffix}`,
        email: `api-user-${suffix}@example.invalid`,
      }),
    });
    assert.equal(onboardReplay.status, 201);
    assert.equal((await onboardReplay.json()).data.user.id, onboard.data.user.id);

    const mismatchedReplay = await fetch(`${base}/integration/users`, {
      method: 'POST',
      headers: { ...keyHeaders, 'Idempotency-Key': `onboard-${suffix}` },
      body: JSON.stringify({ email: `different-${suffix}@example.invalid` }),
    });
    assert.equal(mismatchedReplay.status, 409);

    const userId = onboard.data.user.id;
    const secret = onboard.data.enrollment.secret;
    const enrollmentId = onboard.data.enrollment.enrollmentId;
    const currentCode = code(secret);

    const duplicate = await fetch(`${base}/integration/users`, {
      method: 'POST',
      headers: keyHeaders,
      body: JSON.stringify({
        email: `api-user-${suffix}@example.invalid`,
        externalId: `ext-${suffix}`,
      }),
    });
    assert.equal(duplicate.status, 409);

    const restrictedCreate = await fetch(`${base}/api-keys`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({
        name: 'e2e read-only key',
        environment: 'test',
        scopes: ['users:read'],
        expiresInDays: 30,
      }),
    });
    assert.equal(restrictedCreate.status, 201);
    const restrictedKey = (await restrictedCreate.json()).data.apiKey;
    const scopeDenied = await fetch(`${base}/integration/users`, {
      method: 'POST',
      headers: { 'X-API-Key': restrictedKey.secret, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: `denied-${suffix}@example.invalid` }),
    });
    assert.equal(scopeDenied.status, 403);
    await fetch(`${base}/api-keys/${restrictedKey.id}`, {
      method: 'DELETE',
      headers: ownerHeaders,
    });

    const crossTenant = await fetch(`${base}/integration/users/${userId}/totp/verify`, {
      method: 'POST',
      headers: {
        'X-API-Key': otherSecret,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ code: currentCode }),
    });
    assert.equal(crossTenant.status, 404);

    const validCodes = [-30000, 0, 30000].map((offset) => code(secret, Date.now() + offset));
    const wrong = ['000000', '000001', '000002', '000003'].find(
      (value) => !validCodes.includes(value)
    );
    for (let attempt = 0; attempt < 2; attempt++) {
      const rejection = await fetch(`${base}/integration/users/${userId}/enrollments/verify`, {
        method: 'POST',
        headers: { ...keyHeaders, 'Idempotency-Key': 'reject-' + suffix },
        body: JSON.stringify({ enrollmentId, code: wrong }),
      });
      assert.equal(rejection.status, 400);
      assert.equal((await rejection.json()).error.code, 'INVALID_TOTP');
    }
    assert.equal(
      (await pool.query('SELECT attempts FROM end_user_enrollments WHERE id=$1', [enrollmentId]))
        .rows[0].attempts,
      1
    );
    const activateRes = await fetch(`${base}/integration/users/${userId}/enrollments/verify`, {
      method: 'POST',
      headers: { ...keyHeaders, 'Idempotency-Key': 'activate-' + suffix },
      body: JSON.stringify({ enrollmentId, code: currentCode }),
    });
    assert.equal(activateRes.status, 200);
    assert.equal((await activateRes.json()).data.enrolled, true);

    const integrationStatus = await fetch(
      `${base}/integration/users/status?email=${encodeURIComponent(`api-user-${suffix}@example.invalid`)}`,
      { headers: keyHeaders }
    );
    assert.equal(integrationStatus.status, 200);
    assert.equal((await integrationStatus.json()).data.twoFactorEnabled, true);

    const verifyCode = code(secret, Date.now() + 30_000);
    const verifyRes = await fetch(`${base}/integration/users/${userId}/totp/verify`, {
      method: 'POST',
      headers: keyHeaders,
      body: JSON.stringify({ code: verifyCode }),
    });
    assert.equal(verifyRes.status, 200);
    assert.equal((await verifyRes.json()).data.valid, true);

    const replayRes = await fetch(`${base}/integration/users/${userId}/totp/verify`, {
      method: 'POST',
      headers: keyHeaders,
      body: JSON.stringify({ code: verifyCode }),
    });
    assert.equal((await replayRes.json()).data.valid, false);

    const integrationResetFactor = await fetch(`${base}/integration/users/${userId}/factor/reset`, {
      method: 'POST',
      headers: keyHeaders,
      body: '{}',
    });
    assert.equal(integrationResetFactor.status, 200);
    assert.equal((await integrationResetFactor.json()).data.twoFactorEnabled, false);

    const bruteUser = await fetch(`${base}/integration/users`, {
      method: 'POST',
      headers: keyHeaders,
      body: JSON.stringify({
        email: `rate-user-${suffix}@example.invalid`,
        externalId: `rate-${suffix}`,
      }),
    });
    assert.equal(bruteUser.status, 201);
    const brute = (await bruteUser.json()).data;

    for (let attempt = 1; attempt <= 10; attempt++) {
      const response = await fetch(
        `${base}/integration/users/${brute.user.id}/enrollments/verify`,
        {
          method: 'POST',
          headers: keyHeaders,
          body: JSON.stringify({
            enrollmentId: brute.enrollment.enrollmentId,
            code: '999999',
          }),
        }
      );
      if (attempt < 10) {
        assert.equal(response.status, 400);
      } else {
        assert.equal(response.status, 429);
        assert.equal((await response.json()).error.code, 'ENROLLMENT_ATTEMPTS_EXCEEDED');
      }
    }

    const throttled = await fetch(`${base}/integration/users/${brute.user.id}/enrollments/verify`, {
      method: 'POST',
      headers: keyHeaders,
      body: JSON.stringify({
        enrollmentId: brute.enrollment.enrollmentId,
        code: '999999',
      }),
    });
    assert.equal(throttled.status, 429);
    assert.equal((await throttled.json()).error.code, 'TOTP_RATE_LIMITED');

    const lifecycleDisable = await fetch(`${base}/integration/users/${brute.user.id}/status`, {
      method: 'PATCH',
      headers: keyHeaders,
      body: JSON.stringify({ status: 'disabled' }),
    });
    assert.equal(lifecycleDisable.status, 200);
    const lifecycleEnable = await fetch(`${base}/integration/users/${brute.user.id}/status`, {
      method: 'PATCH',
      headers: keyHeaders,
      body: JSON.stringify({ status: 'active' }),
    });
    assert.equal(lifecycleEnable.status, 200);
    const lifecycleReset = await fetch(`${base}/integration/users/${brute.user.id}/factor/reset`, {
      method: 'POST',
      headers: keyHeaders,
      body: '{}',
    });
    assert.equal(lifecycleReset.status, 200);
    const lifecycleDelete = await fetch(`${base}/integration/users/${brute.user.id}`, {
      method: 'DELETE',
      headers: keyHeaders,
    });
    assert.equal(lifecycleDelete.status, 200);
    const lifecycleDeletedStatus = await fetch(
      `${base}/integration/users/status?email=${encodeURIComponent(`rate-user-${suffix}@example.invalid`)}`,
      { headers: keyHeaders }
    );
    assert.equal(lifecycleDeletedStatus.status, 200);
    assert.equal((await lifecycleDeletedStatus.json()).data.status, 'not_found');

    const listRes = await fetch(`${base}/end-users?limit=10`, {
      headers: ownerHeaders,
    });
    assert.equal(listRes.status, 200);
    assert.ok((await listRes.json()).data.users.some((user) => user.id === userId));

    const dashboardCreate = await fetch(`${base}/end-users`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({ email: `mobile-user-${suffix}@example.invalid` }),
    });
    assert.equal(dashboardCreate.status, 201);
    const mobileUser = (await dashboardCreate.json()).data.user;

    const mobileEnrollRes = await fetch(`${base}/end-users/${mobileUser.id}/enrollments`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({ mode: 'authguard_mobile' }),
    });
    assert.equal(mobileEnrollRes.status, 201);
    const mobileEnroll = (await mobileEnrollRes.json()).data;
    assert.match(mobileEnroll.mobileQr, /^data:image\/png;base64,/);
    const payload = JSON.parse(mobileEnroll.mobilePayload);
    assert.equal(payload.version, 2);
    assert.equal(payload.account, mobileUser.email);

    const wrongFlow = await fetch(base + '/end-users/' + mobileUser.id + '/enrollments/verify', {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({ enrollmentId: mobileEnroll.enrollmentId, code: code(payload.secret) }),
    });
    assert.equal(wrongFlow.status, 410);

    const pairedRes = await fetch(`${base}/end-users/enrollments/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        enroll_token: payload.enroll_token,
        push_subscription: { type: 'mobile_poll', platform: 'android' },
        public_key: mobilePublicKey,
        device_name: 'E2E Mobile',
        totp_code: code(payload.secret),
      }),
    });
    assert.equal(pairedRes.status, 200);
    const paired = (await pairedRes.json()).data;
    assert.equal(paired.devicePaired, true);
    assert.ok(paired.deviceId);

    const devicesRes = await fetch(`${base}/end-users/${mobileUser.id}/devices`, {
      headers: ownerHeaders,
    });
    const pairedDevices = (await devicesRes.json()).data.devices;
    assert.equal(pairedDevices.length, 1);
    assert.equal(pairedDevices[0].device_type, 'mobile');

    const challengeRes = await fetch(
      `${base}/integration/users/${mobileUser.id}/push-login-challenges`,
      {
        method: 'POST',
        headers: { ...keyHeaders, 'Idempotency-Key': 'push-' + suffix },
        body: JSON.stringify({}),
      }
    );
    assert.equal(challengeRes.status, 201);
    const loginChallenge = (await challengeRes.json()).data;
    assert.equal(loginChallenge.options.length, 3);
    assert.equal(new Set(loginChallenge.options).size, 3);
    assert.ok(loginChallenge.options.includes(loginChallenge.challengeNumber));

    const ts = Date.now();
    const pollProof = crypto.sign(
      'sha256',
      Buffer.from(['AuthGuard-Pending-Poll', 'v1', paired.deviceId, ts].join('\n')),
      { key: mobileSigningKeys.privateKey, dsaEncoding: 'ieee-p1363' }
    );
    const pending = await fetch(base + '/end-users/push-login/pending', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        device_id: paired.deviceId,
        ts,
        signature: pollProof.toString('base64url'),
      }),
    });
    assert.equal(pending.status, 200);
    assert.equal((await pending.json()).data.challenges[0].challengeId, loginChallenge.challengeId);

    const decision = 'approved';
    const signedMessage = `AuthGuard-Push-Login\nv1\n${loginChallenge.challengeId}\n${loginChallenge.nonce}\n${decision}\n${loginChallenge.challengeNumber}\n${paired.deviceId}`;
    const signature = crypto
      .sign('sha256', Buffer.from(signedMessage), {
        key: mobileSigningKeys.privateKey,
        dsaEncoding: 'ieee-p1363',
      })
      .toString('base64url');
    const invalidResponse = await fetch(`${base}/end-users/push-login/respond`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        challenge_id: loginChallenge.challengeId,
        device_id: paired.deviceId,
        decision,
        chosen_number: loginChallenge.challengeNumber,
        signature: Buffer.alloc(64).toString('base64url'),
      }),
    });
    assert.equal(invalidResponse.status, 401);
    const responseRes = await fetch(`${base}/end-users/push-login/respond`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        challenge_id: loginChallenge.challengeId,
        device_id: paired.deviceId,
        decision,
        chosen_number: loginChallenge.challengeNumber,
        signature,
      }),
    });
    assert.equal(responseRes.status, 200);
    const pollRes = await fetch(
      `${base}/integration/push-login-challenges/${loginChallenge.challengeId}/poll`,
      {
        method: 'POST',
        headers: keyHeaders,
        body: JSON.stringify({ challenge_token: loginChallenge.challengeToken }),
      }
    );
    assert.equal(pollRes.status, 200);
    const pollData = (await pollRes.json()).data;
    assert.equal(pollData.status, 'approved');
    assert.equal(pollData.userId, mobileUser.id);
    const webhookEvents = await pool.query(
      `SELECT event, payload FROM webhook_outbox WHERE tenant_id = $1`,
      [tenantId]
    );
    assert.ok(webhookEvents.rows.some((row) => row.event === 'user.enrolled'));
    assert.ok(webhookEvents.rows.some((row) => row.event === 'login.approved'));
    const pollAgain = await fetch(
      `${base}/integration/push-login-challenges/${loginChallenge.challengeId}/poll`,
      {
        method: 'POST',
        headers: keyHeaders,
        body: JSON.stringify({ challenge_token: loginChallenge.challengeToken }),
      }
    );
    assert.equal((await pollAgain.json()).data.status, 'consumed');
    const replayResponse = await fetch(`${base}/end-users/push-login/respond`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        challenge_id: loginChallenge.challengeId,
        device_id: paired.deviceId,
        decision,
        chosen_number: loginChallenge.challengeNumber,
        signature,
      }),
    });
    assert.equal(replayResponse.status, 404);

    const integrationDevices = await fetch(`${base}/integration/users/${mobileUser.id}/devices`, {
      headers: keyHeaders,
    });
    assert.equal(integrationDevices.status, 200);
    assert.equal((await integrationDevices.json()).data.devices.length, 1);
    const setPolicy = (allowAuthGuardMobile, allowExternalAuthenticator, allowPushLogin) =>
      fetch(base + '/tenant/authentication-policy', {
        headers: ownerHeaders,
        method: 'PATCH',
        body: JSON.stringify({ allowAuthGuardMobile, allowExternalAuthenticator, allowPushLogin }),
      });
    const factorRequest = (path, body) =>
      fetch(base + '/integration/users/' + mobileUser.id + '/' + path, {
        headers: keyHeaders,
        method: 'POST',
        body: JSON.stringify(body),
      });
    await assert.rejects(
      pool.query("UPDATE tenants SET verification_mode='unsupported' WHERE id=$1", [tenantId]),
      { code: '23514' }
    );
    await assert.rejects(
      pool.query(
        "UPDATE end_user_login_challenges SET verification_mode='unsupported' WHERE id=$1",
        [loginChallenge.challengeId]
      ),
      { code: '23514' }
    );
    const saveVerification = (version, allowPushModeDowngrade = false) =>
      fetch(base + '/tenant/push-verification', {
        method: 'PATCH',
        headers: ownerHeaders,
        body: JSON.stringify({ verificationMode: 'number_entry', allowPushModeDowngrade, version }),
      });
    const concurrentSaves = await Promise.all([saveVerification(0), saveVerification(0)]);
    assert.deepEqual(concurrentSaves.map((r) => r.status).sort(), [200, 409]);
    const legacyBranding = await fetch(base + '/tenant/branding', {
      method: 'PATCH',
      headers: ownerHeaders,
      body: JSON.stringify({ issuerName: 'Legacy', verificationMode: 'number_choice' }),
    });
    assert.equal(legacyBranding.status, 400);
    const brandOnly = await fetch(base + '/tenant/branding', {
      method: 'PATCH',
      headers: ownerHeaders,
      body: JSON.stringify({ issuerName: 'Updated' }),
    });
    assert.equal((await brandOnly.json()).data.verificationMode, 'number_entry');
    const sendPush = (body) => factorRequest('push-login-challenges', body);
    const blocked = await sendPush({ verificationMode: 'number_choice' });
    assert.equal(blocked.status, 403);
    assert.equal((await blocked.json()).error.code, 'PUSH_VERIFICATION_DOWNGRADE_DENIED');
    const createDirect = () =>
      createPushLoginChallenge({
        userId: mobileUser.id,
        tenantId,
        req: { headers: {}, get: () => undefined, apiKey: { id: keyId } },
      });
    await assert.rejects(createDirect(), { code: 'PUSH_APP_UPDATE_REQUIRED' });
    const pollDevice = async (modern) => {
      const time = Date.now();
      const proof = crypto.sign(
        'sha256',
        Buffer.from(['AuthGuard-Pending-Poll', 'v1', paired.deviceId, time].join('\n')),
        { key: mobileSigningKeys.privateKey, dsaEncoding: 'ieee-p1363' }
      );
      const response = await fetch(base + '/end-users/push-login/pending', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(modern ? { 'X-AuthGuard-Number-Entry': '1' } : {}),
        },
        body: JSON.stringify({
          device_id: paired.deviceId,
          ts: time,
          signature: proof.toString('base64url'),
        }),
      });
      assert.equal(response.status, 200);
      return (await response.json()).data.challenges;
    };
    assert.deepEqual(await pollDevice(true), []);
    const typedResponse = await sendPush({});
    assert.equal(typedResponse.status, 201);
    const typed = (await typedResponse.json()).data;
    assert.equal(typed.verificationMode, 'number_entry');
    assert.deepEqual(typed.options, []);
    assert.deepEqual(await pollDevice(false), []);
    const [entry] = await pollDevice(true);
    assert.equal(entry.mode, 'number_entry');
    assert.deepEqual(entry.options, []);
    assert.equal(entry.challengeNumber, undefined);
    const answer = async (challenge, number) => {
      const message = [
        'AuthGuard-Push-Login',
        'v1',
        challenge.challengeId,
        challenge.nonce,
        'approved',
        number,
        paired.deviceId,
      ].join('\n');
      const proof = crypto.sign('sha256', Buffer.from(message), {
        key: mobileSigningKeys.privateKey,
        dsaEncoding: 'ieee-p1363',
      });
      const reply = await fetch(base + '/end-users/push-login/respond', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          challenge_id: challenge.challengeId,
          device_id: paired.deviceId,
          decision: 'approved',
          chosen_number: number,
          signature: proof.toString('base64url'),
        }),
      });
      assert.equal(reply.status, 200);
      return (await reply.json()).data;
    };
    const mismatch = await answer(typed, typed.challengeNumber === 10 ? 11 : 10);
    assert.equal(mismatch.status, 'denied');
    assert.equal(mismatch.numberMatched, false);
    const validTyped = await createDirect();
    assert.equal((await answer(validTyped, validTyped.challengeNumber)).status, 'approved');
    assert.equal((await saveVerification(1, true)).status, 200);
    const lessStrict = await sendPush({ verificationMode: 'number_choice' });
    assert.equal(lessStrict.status, 201);
    const choice = (await lessStrict.json()).data;
    assert.equal(choice.overridden, true);
    assert.equal(choice.options.length, 3);
    assert.equal((await setPolicy(false, false, false)).status, 400);
    assert.equal((await setPolicy(false, true, true)).status, 400);
    assert.equal((await setPolicy(false, true, false)).status, 200);
    assert.equal((await saveVerification(2)).status, 409);
    assert.equal((await factorRequest('enrollments', { mode: 'authguard_mobile' })).status, 403);
    assert.equal(
      (await factorRequest('totp/verify', { code: code(payload.secret, Date.now() + 30000) }))
        .status,
      404
    );
    assert.equal((await factorRequest('push-login-challenges', {})).status, 403);
    const newFactor = await factorRequest('enrollments', { mode: 'authenticator' });
    const external = (await newFactor.json()).data;
    assert.notEqual(external.secret, payload.secret);
    const activated = await factorRequest('enrollments/verify', {
      enrollmentId: external.enrollmentId,
      code: code(external.secret),
    });
    const { factorId } = (await activated.json()).data;
    assert.ok(factorId);
    assert.equal((await setPolicy(true, false, false)).status, 200);
    assert.equal((await factorRequest('enrollments', { mode: 'authenticator' })).status, 403);
    const check = async (secret) =>
      (
        await (
          await factorRequest('totp/verify', { code: code(secret, Date.now() + 30000) })
        ).json()
      ).data.valid;
    assert.equal(await check(external.secret), false);
    assert.equal((await setPolicy(true, true, true)).status, 200);
    assert.equal(await check(payload.secret), true);
    const signedRequest = (action, proof) =>
      fetch(base + '/end-users/push-login/' + action, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          device_id: paired.deviceId,
          ts,
          signature: proof.toString('base64url'),
        }),
      });
    assert.equal((await signedRequest('revoke', pollProof)).status, 401);
    const integrationDeviceRevoke = await fetch(
      `${base}/integration/users/${mobileUser.id}/devices/${paired.deviceId}`,
      { method: 'DELETE', headers: keyHeaders }
    );
    assert.equal(integrationDeviceRevoke.status, 200);
    assert.equal((await (await signedRequest('pending', pollProof)).json()).data.revoked, true);
    const revokeProof = crypto.sign(
      'sha256',
      Buffer.from(['AuthGuard-Revoke-Device', 'v1', paired.deviceId, ts].join('\n')),
      { key: mobileSigningKeys.privateKey, dsaEncoding: 'ieee-p1363' }
    );
    assert.equal((await signedRequest('revoke', revokeProof)).status, 200);

    assert.equal(await check(external.secret), true);
    const revokeExternal = await fetch(
      base + '/integration/users/' + mobileUser.id + '/devices/' + factorId,
      { method: 'DELETE', headers: keyHeaders }
    );
    assert.equal(revokeExternal.status, 200);
    const remaining = await fetch(base + '/end-users/' + mobileUser.id + '/devices', {
      headers: ownerHeaders,
    });
    const state = (await remaining.json()).data;
    assert.equal(state.authenticators.length, 0);
    assert.equal(state.twoFactorEnabled, false);

    const disable = await fetch(`${base}/end-users/${mobileUser.id}/status`, {
      method: 'PATCH',
      headers: ownerHeaders,
      body: JSON.stringify({ status: 'disabled' }),
    });
    assert.equal(disable.status, 200);

    const devicesAfterDisable = await fetch(`${base}/end-users/${mobileUser.id}/devices`, {
      headers: ownerHeaders,
    });
    assert.equal((await devicesAfterDisable.json()).data.devices.length, 0);

    const disabledTotp = await fetch(`${base}/integration/users/${mobileUser.id}/totp/verify`, {
      method: 'POST',
      headers: keyHeaders,
      body: JSON.stringify({
        code: code(payload.secret, Date.now() + 60_000),
      }),
    });
    assert.equal(disabledTotp.status, 403);

    const resetFactor = await fetch(`${base}/end-users/${mobileUser.id}/reset-2fa`, {
      method: 'POST',
      headers: ownerHeaders,
      body: '{}',
    });
    assert.equal(resetFactor.status, 200);
    assert.equal((await resetFactor.json()).data.twoFactorEnabled, false);

    const pairAgain = await fetch(`${base}/end-users/enrollments/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        enroll_token: payload.enroll_token,
        push_subscription: { type: 'mobile_poll', platform: 'android' },
        public_key: mobilePublicKey,
        device_name: 'E2E Mobile',
        totp_code: code(payload.secret),
      }),
    });
    assert.equal(pairAgain.status, 410);

    const audit = await pool.query(`SELECT event, metadata FROM audit_logs WHERE tenant_id = $1`, [
      tenantId,
    ]);
    assert.ok(audit.rows.some((row) => row.event === 'END_USER_CREATED'));
    assert.ok(audit.rows.some((row) => row.event === 'END_USER_MOBILE_DEVICE_PAIRED'));
    assert.ok(audit.rows.some((row) => row.event === 'END_USER_TOTP_VERIFIED'));
    assert.ok(audit.rows.some((row) => row.event === 'END_USER_2FA_RESET'));
    const savedTour = await pool.query(
      `SELECT status FROM member_tour_progress
        WHERE member_id = $1 AND tour_key = 'tenant.dashboard' AND tour_version = 1`,
      [ownerId]
    );
    assert.equal(savedTour.rows[0]?.status, 'completed');
    assert.equal(
      audit.rows.some((row) => JSON.stringify(row.metadata).includes(secret)),
      false
    );

    const rotate = await fetch(`${base}/api-keys/${keyId}/rotate`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({ gracePeriodHours: 1, expiresInDays: 30 }),
    });
    assert.equal(rotate.status, 201);
    const rotatedKey = (await rotate.json()).data.apiKey;
    const rotatedCheck = await fetch(
      `${base}/integration/users/status?email=${encodeURIComponent(`api-user-${suffix}@example.invalid`)}`,
      {
        headers: { 'X-API-Key': rotatedKey.secret },
      }
    );
    assert.equal(rotatedCheck.status, 200);
    const oldKeyGraceCheck = await fetch(
      `${base}/integration/users/status?email=${encodeURIComponent(`api-user-${suffix}@example.invalid`)}`,
      {
        headers: keyHeaders,
      }
    );
    assert.equal(oldKeyGraceCheck.status, 200);

    const revoke = await fetch(`${base}/api-keys/${keyId}`, {
      method: 'DELETE',
      headers: ownerHeaders,
    });
    assert.equal(revoke.status, 200);

    const rejected = await fetch(`${base}/integration/users/${userId}/totp/verify`, {
      method: 'POST',
      headers: keyHeaders,
      body: JSON.stringify({ code: code(secret, Date.now() + 60_000) }),
    });
    assert.equal(rejected.status, 401);
    const revokeRotated = await fetch(`${base}/api-keys/${rotatedKey.id}`, {
      method: 'DELETE',
      headers: ownerHeaders,
    });
    assert.equal(revokeRotated.status, 200);

    t.diagnostic(
      'HTTP/database flow passed: end-user onboarding/TOTP, mobile push approvals, tenant settings, webhook management/retry, audit records and API-key revocation.'
    );
  } finally {
    if (server) {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
    }
    await pool
      .query('DELETE FROM audit_logs WHERE tenant_id = ANY($1::varchar[])', [
        [tenantId, otherTenantId],
      ])
      .catch(() => {});
    await pool.query('DELETE FROM tenants WHERE id = $1', [otherTenantId]).catch(() => {});
    await pool.query('DELETE FROM tenants WHERE id = $1', [tenantId]).catch(() => {});
  }
});
