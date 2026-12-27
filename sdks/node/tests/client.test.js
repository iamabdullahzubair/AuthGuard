import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { describe, it } from 'node:test';
import {
  buildWebhookHeaders,
  buildWebhookPayload,
} from '../../../backend/src/modules/webhooks/webhookDeliveryUtils.js';
import { AuthGuardClient, AuthGuardError, verifyWebhookSignature } from '../src/index.js';

const BASE_URL = 'https://authguard.example.test///';
const API_KEY = `agv2_test_${'a'.repeat(44)}`;
const USER_ID = '11111111-1111-4111-8111-111111111111';
const DEVICE_ID = '22222222-2222-4222-8222-222222222222';
const CHALLENGE_ID = '33333333-3333-4333-8333-333333333333';

function jsonResponse(body, { status = 200, headers = {} } = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

describe('AuthGuardClient constructor validation', () => {
  it('rejects empty apiKey and invalid baseUrl', () => {
    assert.throws(() => new AuthGuardClient({ apiKey: '', baseUrl: BASE_URL }), TypeError);
    assert.throws(() => new AuthGuardClient({ apiKey: API_KEY, baseUrl: '' }), TypeError);
    assert.throws(
      () => new AuthGuardClient({ apiKey: API_KEY, baseUrl: 'ftp://example.com' }),
      TypeError
    );
  });

  it('normalizes trailing slashes from baseUrl', () => {
    const client = new AuthGuardClient({ apiKey: API_KEY, baseUrl: BASE_URL, fetch: async () => jsonResponse({}) });
    assert.equal(client.baseUrl, 'https://authguard.example.test');
  });
});

describe('AuthGuardClient requests & headers', () => {
  it('sends X-API-Key, exact route, and auto-generated Idempotency-Key on POST', async () => {
    const calls = [];
    const client = new AuthGuardClient({
      apiKey: API_KEY,
      baseUrl: BASE_URL,
      fetch: async (url, init) => {
        calls.push({ url, init });
        return jsonResponse({ success: true, message: 'ok', data: { verified: true } });
      },
    });

    const data = await client.verifyTotp(USER_ID, { code: '123456' });
    assert.deepEqual(data, { verified: true });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, `https://authguard.example.test/api/v2/integration/users/${USER_ID}/totp/verify`);
    assert.equal(calls[0].init.method, 'POST');
    assert.equal(calls[0].init.headers['X-API-Key'], API_KEY);
    assert.match(calls[0].init.headers['Idempotency-Key'], /^[0-9a-f-]{36}$/i);
    assert.deepEqual(JSON.parse(calls[0].init.body), { code: '123456' });
  });

  it('allows overriding Idempotency-Key and omits it on GET', async () => {
    const calls = [];
    const client = new AuthGuardClient({
      apiKey: API_KEY,
      baseUrl: 'https://authguard.example.test',
      fetch: async (url, init) => {
        calls.push({ url, init });
        return jsonResponse({ success: true, data: {} });
      },
    });

    await client.verifyRecoveryCode(USER_ID, { code: 'ABCD-1234' }, { idempotencyKey: 'custom-key-001' });
    assert.equal(calls[0].init.headers['Idempotency-Key'], 'custom-key-001');
    assert.equal(
      calls[0].url,
      `https://authguard.example.test/api/v2/integration/users/${USER_ID}/recovery-codes/verify`
    );

    await client.getUserStatus({ email: 'user@example.com' });
    assert.equal(calls[1].init.method, 'GET');
    assert.equal(calls[1].init.headers['Idempotency-Key'], undefined);
    assert.equal(
      calls[1].url,
      'https://authguard.example.test/api/v2/integration/users/status?email=user%40example.com'
    );
  });

  it('hits exact routes for enrollment, push, trusted devices, and passkeys', async () => {
    const calls = [];
    const client = new AuthGuardClient({
      apiKey: API_KEY,
      baseUrl: 'https://authguard.example.test',
      fetch: async (url, init) => {
        calls.push({ method: init.method, url, body: init.body ? JSON.parse(init.body) : undefined });
        return jsonResponse({ success: true, data: { ok: true } });
      },
    });

    await client.startEnrollment(USER_ID, { mode: 'authenticator' });
    await client.verifyEnrollment(USER_ID, { enrollmentId: CHALLENGE_ID, code: '123456' });
    await client.createPushChallenge(USER_ID, {
      verificationMode: 'number_choice',
      endUserContext: {
        ipAddress: '203.0.113.42',
        country: 'DE',
        locationLabel: 'Berlin, DE',
        userAgent: 'Mozilla/5.0',
        deviceFingerprint: 'fp_123',
      },
    });
    await client.pollPushChallenge(CHALLENGE_ID, { challengeToken: 'tok_'.padEnd(44, 'x') });
    await client.issueTrustedDevice(USER_ID, { deviceLabel: 'Laptop' });
    await client.verifyTrustedDevice(USER_ID, { deviceToken: 'dev_tok' });
    await client.revokeTrustedDevice(USER_ID, DEVICE_ID);
    await client.getPasskeyRegistrationOptions(USER_ID, { rpId: 'example.com', origin: 'https://example.com' });
    await client.verifyPasskeyRegistration(USER_ID, { challengeId: CHALLENGE_ID, response: { id: 'c1' } });
    await client.getPasskeyAuthenticationOptions(USER_ID, { rpId: 'example.com', origin: 'https://example.com' });
    await client.verifyPasskeyAuthentication(USER_ID, { challengeId: CHALLENGE_ID, response: { id: 'c1' } });

    assert.deepEqual(
      calls.map((c) => `${c.method} ${new URL(c.url).pathname}`),
      [
        `POST /api/v2/integration/users/${USER_ID}/enrollments`,
        `POST /api/v2/integration/users/${USER_ID}/enrollments/verify`,
        `POST /api/v2/integration/users/${USER_ID}/push-login-challenges`,
        `POST /api/v2/integration/push-login-challenges/${CHALLENGE_ID}/poll`,
        `POST /api/v2/integration/users/${USER_ID}/trusted-devices`,
        `POST /api/v2/integration/users/${USER_ID}/trusted-devices/verify`,
        `DELETE /api/v2/integration/users/${USER_ID}/trusted-devices/${DEVICE_ID}`,
        `POST /api/v2/integration/users/${USER_ID}/passkeys/register/options`,
        `POST /api/v2/integration/users/${USER_ID}/passkeys/register/verify`,
        `POST /api/v2/integration/users/${USER_ID}/passkeys/authenticate/options`,
        `POST /api/v2/integration/users/${USER_ID}/passkeys/authenticate/verify`,
      ]
    );
    assert.deepEqual(calls[2].body, {
      verificationMode: 'number_choice',
      endUserContext: {
        ipAddress: '203.0.113.42',
        country: 'DE',
        locationLabel: 'Berlin, DE',
        userAgent: 'Mozilla/5.0',
        deviceFingerprint: 'fp_123',
      },
    });
    assert.deepEqual(calls[3].body, { challenge_token: 'tok_'.padEnd(44, 'x') });

    // Reject literal dot-segments in URL path parameters
    assert.throws(() => client.listDevices('..'), TypeError);
    assert.throws(() => client.listDevices('.'), TypeError);
  });
});

describe('AuthGuardClient error handling', () => {
  it('parses 429 Retry-After into retryAfterSeconds and captures requestId', async () => {
    const client = new AuthGuardClient({
      apiKey: API_KEY,
      baseUrl: 'https://authguard.example.test',
      fetch: async () =>
        jsonResponse(
          {
            success: false,
            message: 'Push MFA cooldown active',
            error: { code: 'PUSH_MFA_COOLDOWN' },
          },
          {
            status: 429,
            headers: {
              'Retry-After': '45',
              'X-Request-Id': 'req_abc123',
            },
          }
        ),
    });

    await assert.rejects(
      () => client.createPushChallenge(USER_ID),
      (err) => {
        assert.ok(err instanceof AuthGuardError);
        assert.equal(err.status, 429);
        assert.equal(err.code, 'PUSH_MFA_COOLDOWN');
        assert.equal(err.message, 'Push MFA cooldown active');
        assert.equal(err.retryAfterSeconds, 45);
        assert.equal(err.requestId, 'req_abc123');
        return true;
      }
    );
  });

  it('throws AuthGuardError with REQUEST_TIMEOUT when request exceeds timeoutMs', async () => {
    const client = new AuthGuardClient({
      apiKey: API_KEY,
      baseUrl: 'https://authguard.example.test',
      timeoutMs: 25,
      fetch: async (_url, { signal }) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => {
            const err = new Error('The operation was aborted.');
            err.name = 'AbortError';
            reject(err);
          });
        }),
    });

    await assert.rejects(
      () => client.getUserStatus({ email: 'slow@example.com' }),
      (err) => {
        assert.ok(err instanceof AuthGuardError);
        assert.equal(err.code, 'REQUEST_TIMEOUT');
        assert.equal(err.status, 0);
        return true;
      }
    );
  });
});

describe('verifyWebhookSignature', () => {
  it('matches backend buildWebhookHeaders signing format exactly', () => {
    const secret = 'whsec_test_secret_value_12345';
    const timestamp = '2026-12-26T23:54:00.000Z';
    const payload = buildWebhookPayload(
      {
        outboxId: 'evt_001',
        event: 'mfa.verified',
        tenantId: 'tenant_123',
        data: { userId: USER_ID },
      },
      timestamp
    );
    const headers = buildWebhookHeaders({}, secret, payload, 'mfa.verified', 'tenant_123', timestamp, 'evt_001');

    const nowMs = Date.parse(timestamp) + 10_000;
    assert.equal(
      verifyWebhookSignature({
        payload,
        signature: headers['X-AuthGuard-Signature'],
        secret,
        timestamp: headers['X-AuthGuard-Timestamp'],
        toleranceSeconds: 300,
        nowMs,
      }),
      true
    );

    // Tampered payload
    assert.equal(
      verifyWebhookSignature({
        payload: `${payload} `,
        signature: headers['X-AuthGuard-Signature'],
        secret,
      }),
      false
    );

    // Wrong secret
    assert.equal(
      verifyWebhookSignature({
        payload,
        signature: headers['X-AuthGuard-Signature'],
        secret: 'wrong_secret',
      }),
      false
    );

    // Replay window expired
    assert.equal(
      verifyWebhookSignature({
        payload,
        signature: headers['X-AuthGuard-Signature'],
        secret,
        timestamp: headers['X-AuthGuard-Timestamp'],
        toleranceSeconds: 5,
        nowMs,
      }),
      false
    );

    // Malformed signature
    assert.equal(
      verifyWebhookSignature({
        payload,
        signature: 'sha256=not-hex',
        secret,
      }),
      false
    );

    // Missing timestamp when toleranceSeconds is specified must fail closed
    assert.equal(
      verifyWebhookSignature({
        payload,
        signature: headers['X-AuthGuard-Signature'],
        secret,
        toleranceSeconds: 300,
        nowMs,
      }),
      false
    );
    assert.equal(
      verifyWebhookSignature({
        payload,
        signature: headers['X-AuthGuard-Signature'],
        secret,
        timestamp: '',
        toleranceSeconds: 300,
        nowMs,
      }),
      false
    );

    // Raw hex signature without prefix also accepted
    const rawHex = crypto.createHmac('sha256', secret).update(payload).digest('hex');
    assert.equal(verifyWebhookSignature({ payload, signature: rawHex, secret }), true);
  });
});
