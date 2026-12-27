# `@zunoo/authguard`

Zero-dependency Node.js (>= 20) SDK for the AuthGuard MFA integration API and webhook signature verification.

## Install

```bash
npm install @zunoo/authguard
```

## Quickstart

```js
import { AuthGuardClient, AuthGuardError, verifyWebhookSignature } from '@zunoo/authguard';

const client = new AuthGuardClient({
  apiKey: process.env.AUTHGUARD_API_KEY,
  baseUrl: 'https://authguard.example.com',
  timeoutMs: 10_000,
});

// 1. Enrollment & TOTP verification
const enrollment = await client.startEnrollment(userId, { mode: 'authenticator' });
await client.verifyEnrollment(userId, { enrollmentId: enrollment.enrollmentId, code: '123456' });
const totpResult = await client.verifyTotp(userId, { code: '654321' });

// 2. Push login challenge create & poll
const challenge = await client.createPushChallenge(userId, { verificationMode: 'number_choice' });
const status = await client.pollPushChallenge(challenge.challengeId, {
  challengeToken: challenge.challengeToken,
});

// 3. Recovery code verification
await client.verifyRecoveryCode(userId, { code: 'ABCD-EFGH-1234' });

// 4. Trusted devices (issue, verify, revoke)
const trusted = await client.issueTrustedDevice(userId, { deviceLabel: 'MacBook Pro' });
await client.verifyTrustedDevice(userId, { deviceToken: trusted.deviceToken });
await client.revokeTrustedDevice(userId, trusted.id);

// 5. Passkeys (WebAuthn)
const regOpts = await client.getPasskeyRegistrationOptions(userId, {
  rpId: 'example.com',
  origin: 'https://app.example.com',
  rpName: 'Example App',
});
await client.verifyPasskeyRegistration(userId, {
  challengeId: regOpts.challengeId,
  response: attestationResponse,
  deviceLabel: 'YubiKey',
});

const authOpts = await client.getPasskeyAuthenticationOptions(userId, {
  rpId: 'example.com',
  origin: 'https://app.example.com',
});
await client.verifyPasskeyAuthentication(userId, {
  challengeId: authOpts.challengeId,
  response: assertionResponse,
});
```

## Required API Key Scopes

Grant each API key only the scopes your integration needs:

| Scope | Operations |
| --- | --- |
| `users:read` | Look up user and enrollment status |
| `users:write` | Create users and `startEnrollment` |
| `users:manage` | Disable, delete, reset factors, revoke devices |
| `mfa:verify` | `verifyEnrollment`, `verifyTotp` |
| `recovery:verify` | `verifyRecoveryCode` |
| `trusted_devices:manage` | `issueTrustedDevice`, `verifyTrustedDevice`, `revokeTrustedDevice` |
| `passkeys:manage` | `getPasskeyRegistrationOptions`, `verifyPasskeyRegistration`, `getPasskeyAuthenticationOptions`, `verifyPasskeyAuthentication` |
| `push:request` | `createPushChallenge`, `pollPushChallenge` |

## Error Handling

All API errors throw `AuthGuardError` with `status`, `code`, `message`, `retryAfterSeconds` (populated on `429`), and `requestId`.

```js
try {
  await client.verifyTotp(userId, { code: '000000' });
} catch (err) {
  if (err instanceof AuthGuardError && err.status === 429) {
    console.log(`Rate limited; retry in ${err.retryAfterSeconds}s`);
  }
}
```

Every mutating request (`POST`, `PUT`, `PATCH`) automatically attaches a UUID `Idempotency-Key` header. Pass `{ idempotencyKey: 'your-key' }` in the final options argument to override it for safe retries.

## Webhook Verification

```js
const valid = verifyWebhookSignature({
  payload: rawBodyBuffer, // raw request body, NOT JSON.stringify(req.body)
  signature: req.headers['x-authguard-signature'],
  secret: process.env.AUTHGUARD_WEBHOOK_SECRET,
  timestamp: req.headers['x-authguard-timestamp'],
  toleranceSeconds: 300,
});
```
