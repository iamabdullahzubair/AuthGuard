import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { test } from 'node:test';
import { deleteApp, getApp } from 'firebase-admin/app';
import { Messaging } from 'firebase-admin/messaging';

process.env.V2_DATABASE_URL = 'postgresql://localhost/test';
process.env.V2_ENCRYPTION_KEY = '0'.repeat(64);
process.env.V2_FCM_SERVICE_ACCOUNT_JSON = JSON.stringify({
  project_id: 'demo-authguard',
  client_email: 'test@example.com',
  private_key: generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({
    type: 'pkcs8',
    format: 'pem',
  }),
});

const { pool } = await import('../src/db/pool.js');
const { sendFcmPush } = await import('../src/modules/endUsers/fcmPush.js');
const repo = await import('../src/modules/endUsers/endUsers.repository.js');
const service = await import('../src/modules/endUsers/endUsers.service.js');
const { endUsersController, EndUserRequestError } = await import(
  '../src/modules/endUsers/endUsers.controller.js'
);

test('decidePushChallenge emits webhooks for login challenges and suppresses them for test challenges', async (t) => {
  const webhookInserts = [];
  let returnedPurpose = 'login';

  const fakeClient = {
    async query(sql, params) {
      if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') {
        return { command: sql, rows: [], rowCount: 0 };
      }
      if (sql.includes('UPDATE end_user_login_challenges')) {
        return {
          rowCount: 1,
          rows: [{ tenant_id: 'tenant-1', end_user_id: 'user-1', purpose: returnedPurpose }],
        };
      }
      if (sql.includes('SELECT u.email FROM end_users')) {
        return { rowCount: 1, rows: [{ email: 'alice@example.com' }] };
      }
      if (sql.includes('UPDATE end_user_devices SET last_used_at')) {
        return { rowCount: 1, rows: [] };
      }
      if (sql.includes('INSERT INTO webhook_outbox') || sql.includes('webhook_events')) {
        webhookInserts.push({ sql, params });
        return { rowCount: 1, rows: [{ id: 'evt-1' }] };
      }
      if (sql.includes('SELECT') && sql.includes('webhooks')) {
        return { rowCount: 0, rows: [] };
      }
      return { rowCount: 1, rows: [{ id: 'evt-1' }] };
    },
    release() {},
  };

  t.mock.method(pool, 'connect', async () => fakeClient);

  returnedPurpose = 'login';
  const loginRes = await repo.decidePushChallenge({
    challengeId: 'ch-login',
    deviceId: 'dev-1',
    decision: 'approved',
  });
  assert.equal(loginRes.purpose, 'login');
  assert.equal(webhookInserts.length, 1);
  assert.equal(webhookInserts[0].params[2], 'login.approved');

  webhookInserts.length = 0;
  returnedPurpose = 'test';
  const testApproved = await repo.decidePushChallenge({
    challengeId: 'ch-test-1',
    deviceId: 'dev-1',
    decision: 'approved',
  });
  assert.equal(testApproved.purpose, 'test');
  assert.equal(webhookInserts.length, 0);

  const testDenied = await repo.decidePushChallenge({
    challengeId: 'ch-test-2',
    deviceId: 'dev-1',
    decision: 'denied',
  });
  assert.equal(testDenied.purpose, 'test');
  assert.equal(webhookInserts.length, 0);
});

test('integration push endpoint rejects purpose spoofing and API-key requests always force login purpose', async (t) => {
  await assert.rejects(
    () =>
      endUsersController.createPushLoginChallenge(
        {
          tenant: { id: 'tenant-1' },
          params: { userId: 'user-1' },
          body: { purpose: 'test' },
          apiKey: { id: 'key-1' },
        },
        {}
      ),
    (err) => err instanceof EndUserRequestError && err.status === 400
  );

  let insertedPurpose = null;
  const fakeClient = {
    async query(sql, params) {
      if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') {
        return { command: sql, rows: [], rowCount: 0 };
      }
      if (sql.includes('INSERT INTO end_user_login_challenges')) {
        insertedPurpose = params[8];
        return { rowCount: 1, rows: [{ id: params[0] }] };
      }
      if (sql.includes('FROM end_users u') && sql.includes('JOIN tenants t')) {
        return {
          rowCount: 1,
          rows: [
            {
              id: 'user-1',
              tenant_id: 'tenant-1',
              email: 'alice@example.com',
              status: 'active',
              two_factor_enabled: true,
              push_enabled: true,
              verification_mode: 'number_choice',
              allow_push_mode_downgrade: false,
            },
          ],
        };
      }
      if (sql.includes('FROM end_user_devices')) {
        return {
          rowCount: 1,
          rows: [
            {
              id: 'dev-1',
              device_name: 'Phone',
              push_subscription: { type: 'mobile_poll', numberEntry: true },
            },
          ],
        };
      }
      return { rowCount: 1, rows: [] };
    },
    release() {},
  };

  t.mock.method(pool, 'connect', async () => fakeClient);
  t.mock.method(pool, 'query', async () => ({ rowCount: 1, rows: [] }));

  const reqBase = {
    headers: {},
    socket: { remoteAddress: '127.0.0.1' },
    get: () => undefined,
  };

  // Even if caller passes purpose: 'test', req.apiKey forces 'login'
  const apiResult = await service.createPushLoginChallenge({
    tenantId: 'tenant-1',
    userId: 'user-1',
    purpose: 'test',
    req: { ...reqBase, apiKey: { id: 'key-1' } },
  });
  assert.equal(insertedPurpose, 'login');
  assert.equal(apiResult.purpose, 'login');

  // Dashboard owner flow (no apiKey) with purpose: 'test' stores 'test'
  const testResult = await service.createPushLoginChallenge({
    tenantId: 'tenant-1',
    userId: 'user-1',
    purpose: 'test',
    req: { ...reqBase, member: { role: 'tenant_owner' } },
  });
  assert.equal(insertedPurpose, 'test');
  assert.equal(testResult.purpose, 'test');

  // Controller dashboard handler always sets purpose: 'test'
  let capturedBody = null;
  await endUsersController.createTestPushChallenge(
    {
      ...reqBase,
      tenant: { id: 'tenant-1' },
      params: { userId: 'user-1' },
      body: {},
      member: { role: 'tenant_owner' },
    },
    {
      status() {
        return this;
      },
      json(body) {
        capturedBody = body;
        return body;
      },
    }
  );
  assert.equal(insertedPurpose, 'test');
  assert.equal(capturedBody.data.purpose, 'test');
});

test('FCM data payload includes purpose defaulting to login', async (t) => {
  const seen = [];
  t.mock.method(Messaging.prototype, 'send', async (message) => {
    seen.push(message.data.purpose);
    return 'mock-message';
  });
  t.after(() => {
    try {
      deleteApp(getApp('authguard-push'));
    } catch {
      // app may not have been initialized
    }
  });

  await sendFcmPush('token-1', {});
  await sendFcmPush('token-2', { purpose: 'login' });
  await sendFcmPush('token-3', { purpose: 'test' });
  assert.deepEqual(seen, ['login', 'login', 'test']);
});
