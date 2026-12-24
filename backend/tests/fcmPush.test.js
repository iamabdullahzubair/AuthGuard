import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { test } from 'node:test';
import { deleteApp, getApp } from 'firebase-admin/app';
import { Messaging } from 'firebase-admin/messaging';

test('Firebase Admin initializes and handles delivery and stale tokens offline', async (t) => {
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
  const { sendFcmPush } = await import('../src/modules/endUsers/fcmPush.js');
  t.mock.method(Messaging.prototype, 'send', async ({ token, android }) => {
    assert.equal(android.notification.channelId, 'authguard_login_requests');
    assert.equal(android.notification.visibility, 'private');
    assert.equal(android.notification.icon, 'ic_login_request');
    if (token === 'stale') {
      throw Object.assign(new Error('Expired'), {
        code: 'messaging/registration-token-not-registered',
      });
    }
    assert.equal(token, 'valid');
    return 'mock-message';
  });
  assert.deepEqual(await sendFcmPush('valid', {}), { status: 200, expired: false });
  t.after(() => deleteApp(getApp('authguard-push')));
  assert.deepEqual(await sendFcmPush('stale', {}), { status: 410, expired: true });
});
