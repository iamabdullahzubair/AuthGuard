import { deferUntilCommit, inRequestTransaction } from '../../db/requestTransaction.js';
import crypto from 'node:crypto';
import QRCode from 'qrcode';
import { env } from '../../config/env.js';
import { getClientContext } from '../../common/clientContext.js';
import { auditRequest } from '../audit/audit.service.js';
import { clearRateLimit } from '../auth/authRateLimitStore.js';
import { sendFcmPush } from './fcmPush.js';
import { resolvePushVerificationMode } from './pushVerificationPolicy.js';
import * as repo from './endUsers.repository.js';

export class EndUserError extends Error {
  constructor(status, message, code = 'END_USER_ERROR') {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const b32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

const toBase32 = (buffer) => {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buffer) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += b32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits) {
    out += b32[(value << (5 - bits)) & 31];
  }
  return out;
};

function fromBase32(value) {
  let bits = 0;
  let acc = 0;
  const out = [];
  for (const ch of value.replace(/=+$/, '').toUpperCase()) {
    const n = b32.indexOf(ch);
    if (n < 0) throw new Error('Invalid base32 secret');
    acc = (acc << 5) | n;
    bits += 5;
    if (bits >= 8) {
      out.push((acc >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

function encrypt(secret) {
  if (!env.V2_ENCRYPTION_KEY) {
    throw new EndUserError(
      503,
      'End-user enrollment is not configured: set V2_ENCRYPTION_KEY',
      'ENCRYPTION_NOT_CONFIGURED'
    );
  }

  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(
    'aes-256-gcm',
    Buffer.from(env.V2_ENCRYPTION_KEY, 'hex'),
    iv
  );
  const ciphertext = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);

  return {
    ciphertext: ciphertext.toString('base64'),
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
  };
}

function decrypt(row) {
  const decipher = crypto.createDecipheriv(
    'aes-256-gcm',
    Buffer.from(env.V2_ENCRYPTION_KEY, 'hex'),
    Buffer.from(row.iv, 'base64')
  );
  decipher.setAuthTag(Buffer.from(row.tag, 'base64'));
  return Buffer.concat([
    decipher.update(Buffer.from(row.encrypted_secret, 'base64')),
    decipher.final(),
  ]).toString('utf8');
}

function totp(secret, counter) {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const h = crypto.createHmac('sha1', fromBase32(secret)).update(msg).digest();
  const offset = h[h.length - 1] & 15;
  return String((h.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

function matchTotp(secret, code, now = Date.now(), lastCounter = null) {
  if (!/^\d{6}$/.test(code)) return null;

  const current = Math.floor(now / 30000);
  for (const counter of [current - 1, current, current + 1]) {
    if (
      counter > Number(lastCounter ?? -1) &&
      crypto.timingSafeEqual(Buffer.from(totp(secret, counter)), Buffer.from(code))
    ) {
      return counter;
    }
  }
  return null;
}

const secretOf = () => toBase32(crypto.randomBytes(20));

function provision(secret, email, issuer) {
  const label = `${encodeURIComponent(issuer)}:${encodeURIComponent(email)}`;
  return `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
}

const qr = (text) =>
  QRCode.toDataURL(text, {
    errorCorrectionLevel: 'M',
    margin: 2,
    width: 280,
    color: { dark: '#18382e', light: '#ffffff' },
  });

const cleanUser = (row) => ({
  id: row.id,
  email: row.email,
  externalId: row.external_id,
  status: row.status,
  twoFactorEnabled: row.two_factor_enabled,
  activeDevices: row.active_devices ?? undefined,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

export async function listUsers(tenantId, filters) {
  const result = await repo.listEndUsers(tenantId, filters);
  return {
    users: result.users.map(cleanUser),
    pagination: {
      total: result.total,
      limit: filters.limit,
      offset: filters.offset,
      hasMore: filters.offset + result.users.length < result.total,
    },
  };
}

export async function getUserEnrollmentStatus(tenantId, identifier) {
  const user = await repo.getEndUserStatus(tenantId, identifier);
  if (!user) {
    return {
      enrolled: false,
      username: identifier,
      tenantId,
      factors: [],
      activeDevices: 0,
      twoFactorEnabled: false,
      status: 'not_found',
    };
  }
  const activeDevices = user.status === 'active' ? user.active_devices : 0;
  const factors = [];
  if (user.status === 'active' && user.has_totp) factors.push('totp');
  if (activeDevices > 0) factors.push('push');
  return {
    enrolled: factors.length > 0,
    userId: user.id,
    username: user.email,
    externalId: user.external_id,
    tenantId,
    factors,
    activeDevices,
    twoFactorEnabled: user.status === 'active' && user.two_factor_enabled,
    status: user.status,
  };
}

export async function createUser({ tenantId, email, externalId, req }) {
  let user;
  try {
    user = await repo.createEndUser({
      tenantId,
      email: email.toLowerCase(),
      externalId,
    });
  } catch (error) {
    if (error.code === '23505') {
      throw new EndUserError(
        409,
        'A user with this email or external ID already exists in this tenant',
        'END_USER_EXISTS'
      );
    }
    throw error;
  }

  await auditRequest(req, {
    event: 'END_USER_CREATED',
    tenantId,
    targetEmail: user.email,
    actorRole: req?.apiKey ? 'api_key' : undefined,
    metadata: {
      externalId: user.external_id,
      source: req?.apiKey ? 'api_key' : 'dashboard',
      apiKeyId: req?.apiKey?.id,
    },
  });

  return { user: cleanUser(user) };
}

export async function onboardViaApi({ tenantId, email, externalId, req }) {
  let user;
  try {
    user = await repo.findOrCreateExternalUser({
      tenantId,
      email: email.toLowerCase(),
      externalId,
    });
  } catch (error) {
    if (error.code === '23505') {
      throw new EndUserError(
        409,
        'This external ID is already linked to another user',
        'END_USER_EXISTS'
      );
    }
    throw error;
  }

  if (!user) {
    throw new EndUserError(
      409,
      'This user was concurrently removed; retry onboarding',
      'END_USER_CONFLICT'
    );
  }
  if (!user.inserted) {
    throw new EndUserError(
      409,
      'This user already exists. Use the existing user ID to add another factor.',
      'END_USER_EXISTS'
    );
  }
  if (user.status !== 'active') {
    throw new EndUserError(409, 'This end user is disabled', 'END_USER_DISABLED');
  }

  await auditRequest(req, {
    event: 'END_USER_CREATED',
    tenantId,
    targetEmail: user.email,
    actorRole: 'api_key',
    metadata: {
      externalId: user.external_id,
      source: 'api_key',
      apiKeyId: req.apiKey.id,
    },
  });

  const enrollment = await beginEnrollment({
    tenantId,
    userId: user.id,
    req,
  });

  return { user: cleanUser(user), enrollment };
}

export async function beginEnrollment({ tenantId, userId, mode, memberId, req }) {
  const user = await repo.findEndUser(tenantId, userId);
  if (!user) {
    throw new EndUserError(404, 'End user not found', 'END_USER_NOT_FOUND');
  }
  if (user.status !== 'active') {
    throw new EndUserError(409, 'Enable this user before enrolling a factor', 'END_USER_DISABLED');
  }

  mode ??= user.auth_policy === 'mobile' ? 'authguard_mobile' : 'authenticator';
  if (
    (mode === 'authenticator' && user.auth_policy === 'mobile') ||
    (mode === 'authguard_mobile' && user.auth_policy === 'external')
  ) {
    throw new EndUserError(
      403,
      'This enrollment method is disabled by workspace policy',
      'FACTOR_NOT_ALLOWED'
    );
  }
  const secret = secretOf();

  const id = crypto.randomUUID();
  const token = crypto.randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + 10 * 60_000);
  const encrypted = encrypt(secret);

  const created = await repo.createEnrollment({
    id,
    tenantId,
    userId,
    tokenHash: crypto.createHash('sha256').update(token).digest('hex'),
    mode,
    encrypted,
    expiresAt,
    memberId,
  });

  if (!created) {
    throw new EndUserError(404, 'End user not found', 'END_USER_NOT_FOUND');
  }

  const issuer = user.tenant_name || 'AuthGuard';
  const uri = provision(secret, user.email, issuer);
  const provisioningQr = await qr(uri);
  const data = {
    enrollmentId: id,
    mode,
    expiresAt: expiresAt.toISOString(),
    provisioningUri: uri,
    provisioningQr,
    secret,
  };

  if (mode === 'authguard_mobile') {
    const payload = JSON.stringify({
      enroll_token: token,
      secret,
      account: user.email,
      issuer,
      version: 2,
    });
    data.mobileQr = await qr(payload);
    data.mobilePayload = payload;
  }

  if (req) {
    await auditRequest(req, {
      event: 'END_USER_ENROLLMENT_STARTED',
      tenantId,
      targetEmail: user.email,
      actorRole: req.apiKey ? 'api_key' : undefined,
      metadata: {
        mode,
        enrollmentId: id,
        expiresAt: expiresAt.toISOString(),
        apiKeyId: req.apiKey?.id,
      },
    });
  }

  return data;
}

async function validateAndActivate({ tenantId, userId, enrollment, code, device, req }) {
  if (enrollment.user_status === 'disabled') {
    throw new EndUserError(403, 'End user is disabled', 'END_USER_DISABLED');
  }

  const secret = decrypt(enrollment);
  const counter = matchTotp(secret, code, Date.now(), enrollment.last_verified_counter);

  if (counter === null) {
    const attempts = await repo.incrementEnrollmentAttempt(enrollment.id);
    if (req) {
      await auditRequest(req, {
        event: 'END_USER_TOTP_ENROLLMENT_FAILED',
        tenantId,
        targetEmail: enrollment.email,
        outcome: 'failure',
        metadata: { enrollmentId: enrollment.id, attempt: attempts },
      });
    }
    throw new EndUserError(
      attempts >= 10 ? 429 : 400,
      attempts >= 10
        ? 'Enrollment expired after too many invalid codes'
        : 'Invalid or expired authenticator code',
      attempts >= 10 ? 'ENROLLMENT_ATTEMPTS_EXCEEDED' : 'INVALID_TOTP'
    );
  }

  const completed = await repo.completeAuthenticatorEnrollment({
    enrollment,
    counter,
    device,
  });

  if (completed === 'disallowed')
    throw new EndUserError(403, 'Method disabled by workspace policy', 'FACTOR_NOT_ALLOWED');
  if (completed === 'inactive') {
    throw new EndUserError(403, 'End user or tenant is disabled', 'END_USER_DISABLED');
  }
  if (!completed) {
    throw new EndUserError(410, 'Enrollment expired or already used', 'ENROLLMENT_EXPIRED');
  }

  if (req?.totpRateLimitKey) {
    const clear = () => clearRateLimit(req.totpRateLimitKey);
    if (!deferUntilCommit(clear)) await clear();
  }

  return {
    userId,
    enrolled: true,
    devicePaired: Boolean(device),
    deviceId: completed.deviceId,
    factorId: completed.deviceId || completed.factorId,
  };
}

export async function verifyEnrollment({ tenantId, userId, enrollmentId, code, req }) {
  const enrollment = await repo.getEnrollment(tenantId, userId, enrollmentId);
  if (!enrollment) {
    throw new EndUserError(410, 'Enrollment expired or no longer active', 'ENROLLMENT_EXPIRED');
  }

  const result = await validateAndActivate({
    tenantId,
    userId,
    enrollment,
    code,
    req,
  });

  if (req) {
    await auditRequest(req, {
      event: 'END_USER_TOTP_ENROLLED',
      tenantId,
      targetEmail: enrollment.email,
      actorRole: req.apiKey ? 'api_key' : undefined,
      metadata: { enrollmentId, apiKeyId: req.apiKey?.id },
    });
  }

  return result;
}

export async function completeMobileEnrollment({
  token,
  subscription,
  publicKey,
  deviceName,
  code,
  req,
}) {
  const hash = crypto.createHash('sha256').update(token).digest('hex');
  const enrollment = await repo.findEnrollmentByToken(hash);
  if (!enrollment) {
    throw new EndUserError(410, 'Enrollment QR expired or already used', 'ENROLLMENT_EXPIRED');
  }

  const result = await validateAndActivate({
    tenantId: enrollment.tenant_id,
    userId: enrollment.end_user_id,
    enrollment,
    code,
    device: { name: deviceName, subscription, publicKey },
    req,
  });

  await auditRequest(req, {
    event: 'END_USER_MOBILE_DEVICE_PAIRED',
    tenantId: enrollment.tenant_id,
    targetEmail: enrollment.email,
    actorRole: 'end_user_device',
    metadata: { deviceName, deviceId: result.deviceId },
  });

  return result;
}

export async function verifyTotp({ tenantId, userId, code, req }) {
  const record = await repo.findEndUser(tenantId, userId);
  if (record && record.status !== 'active') {
    throw new EndUserError(403, 'End user is disabled', 'END_USER_DISABLED');
  }
  const factors = await repo.findActiveTotp(tenantId, userId);
  if (!record?.two_factor_enabled || !factors.length) {
    throw new EndUserError(404, 'Active authenticator not found', 'TOTP_NOT_ENROLLED');
  }
  const now = Date.now();
  const matches = factors
    .map((factor) => ({
      id: factor.id,
      counter: matchTotp(decrypt(factor), code, now),
      previous: Number(factor.last_verified_counter ?? -1),
    }))
    .filter((match) => match.counter !== null);
  if (matches.length !== 1 || matches[0].counter <= matches[0].previous) {
    if (req) {
      await auditRequest(req, {
        event: 'END_USER_TOTP_VERIFICATION_FAILED',
        tenantId,
        targetEmail: record.email,
        outcome: 'failure',
        metadata: { reason: 'invalid_or_replayed_code' },
      });
    }
    return { valid: false };
  }

  const accepted = await repo.acceptTotpCounter(
    tenantId,
    userId,
    matches[0].id,
    matches[0].counter
  );
  if (!accepted) {
    if (req) {
      await auditRequest(req, {
        event: 'END_USER_TOTP_VERIFICATION_FAILED',
        tenantId,
        targetEmail: record.email,
        outcome: 'failure',
        metadata: { reason: 'replay_or_state_changed' },
      });
    }
    return { valid: false };
  }

  if (req?.totpRateLimitKey) {
    const clear = () => clearRateLimit(req.totpRateLimitKey);
    if (!deferUntilCommit(clear)) await clear();
  }

  if (req) {
    await auditRequest(req, {
      event: 'END_USER_TOTP_VERIFIED',
      tenantId,
      targetEmail: record.email,
      metadata: { result: 'success' },
    });
  }

  return { valid: true };
}

export async function changeUserStatus({ tenantId, userId, status, req }) {
  const user = await repo.setUserStatus(tenantId, userId, status);
  if (!user) {
    throw new EndUserError(404, 'End user not found', 'END_USER_NOT_FOUND');
  }

  await auditRequest(req, {
    event: status === 'disabled' ? 'END_USER_DISABLED' : 'END_USER_ENABLED',
    tenantId,
    targetEmail: user.email,
  });

  return { user: cleanUser(user) };
}

export async function removeUser({ tenantId, userId, req }) {
  const user = await repo.deleteEndUser(tenantId, userId);
  if (!user) {
    throw new EndUserError(404, 'End user not found', 'END_USER_NOT_FOUND');
  }

  await auditRequest(req, {
    event: 'END_USER_REMOVED',
    tenantId,
    targetEmail: user.email,
  });

  return null;
}

export async function resetUserFactor({ tenantId, userId, req }) {
  const result = await repo.resetEndUserFactor(tenantId, userId);
  if (!result) throw new EndUserError(404, 'End user not found', 'END_USER_NOT_FOUND');
  await auditRequest(req, {
    event: 'END_USER_2FA_RESET',
    tenantId,
    targetEmail: result.email,
    metadata: {
      revokedDeviceCount: result.revokedDeviceCount,
      cancelledEnrollmentCount: result.cancelledEnrollmentCount,
      cancelledChallengeCount: result.cancelledChallengeCount,
    },
  });
  return { userId, twoFactorEnabled: false, revokedDeviceCount: result.revokedDeviceCount };
}

export async function getDevices({ tenantId, userId }) {
  const user = await repo.findEndUser(tenantId, userId);
  if (!user) throw new EndUserError(404, 'End user not found', 'END_USER_NOT_FOUND');
  return {
    twoFactorEnabled: user.two_factor_enabled,
    devices: await repo.listDevices(tenantId, userId),
    authenticators: await repo.listAuthenticators(tenantId, userId),
  };
}

export async function removeDevice({ tenantId, userId, deviceId, req }) {
  if (!(await repo.revokeDevice(tenantId, userId, deviceId))) {
    throw new EndUserError(404, 'Device not found', 'DEVICE_NOT_FOUND');
  }

  await auditRequest(req, {
    event: 'END_USER_DEVICE_REVOKED',
    tenantId,
    metadata: { userId, deviceId },
  });

  return null;
}

const pushDecisionMessage = (challengeId, nonce, decision, chosenNumber, deviceId) =>
  `AuthGuard-Push-Login\nv1\n${challengeId}\n${nonce}\n${decision}\n${chosenNumber}\n${deviceId}`;

const pendingPollMessage = (deviceId, ts) => `AuthGuard-Pending-Poll\nv1\n${deviceId}\n${ts}`;

export async function createPushLoginChallenge({
  tenantId,
  userId,
  verificationMode: requestedMode,
  req,
}) {
  // Keep the tenant policy lock through insertion. Reuse the idempotency
  // transaction, or commit before contacting notification providers.
  const created = await inRequestTransaction(async () => {
    const policyUser = await repo.findEndUser(tenantId, userId, true);
    if (!policyUser) throw new EndUserError(404, 'End user not found', 'END_USER_NOT_FOUND');
    if (!policyUser.push_enabled) {
      throw new EndUserError(403, 'Push login disabled by workspace policy', 'PUSH_DISABLED');
    }
    const policy = resolvePushVerificationMode({
      tenantMode: policyUser.verification_mode,
      allowDowngrade: Boolean(policyUser.allow_push_mode_downgrade),
      requestedMode,
    });
    if (!policy.allowed) {
      throw new EndUserError(
        403,
        'Workspace policy requires typed number entry and does not allow downgrading this request',
        'PUSH_VERIFICATION_DOWNGRADE_DENIED'
      );
    }
    const verificationMode = policy.mode;
    const id = crypto.randomUUID();
    const challengeToken = crypto.randomBytes(32).toString('base64url');
    const nonce = crypto.randomBytes(32).toString('hex');
    const challengeNumber = crypto.randomInt(10, 100);
    let challengeOptions = [];
    if (verificationMode === 'number_choice') {
      const options = new Set([challengeNumber]);
      while (options.size < 3) options.add(crypto.randomInt(10, 100));
      challengeOptions = [...options];
      for (let index = challengeOptions.length - 1; index > 0; index -= 1) {
        const otherIndex = crypto.randomInt(index + 1);
        [challengeOptions[index], challengeOptions[otherIndex]] = [
          challengeOptions[otherIndex],
          challengeOptions[index],
        ];
      }
    }
    const expiresAt = new Date(Date.now() + 60_000);
    const client = getClientContext(req);
    const requestLocation = client.location?.label || null;
    const paired = await repo.createPushLoginChallenge({
      id,
      tenantId,
      userId,
      tokenHash: crypto.createHash('sha256').update(challengeToken).digest('hex'),
      nonce,
      challengeNumber,
      challengeOptions,
      verificationMode,
      expiresAt,
      requestIp: client.ipAddress,
      requestUserAgent: client.userAgent,
      requestLocation,
    });
    if (!paired) {
      if (policyUser.status !== 'active')
        throw new EndUserError(403, 'End user is disabled', 'END_USER_DISABLED');
      throw new EndUserError(
        409,
        'Enable an authenticator and pair an active mobile device before push login',
        'PUSH_LOGIN_UNAVAILABLE'
      );
    }
    if (!paired.length) {
      throw new EndUserError(409, 'No active push devices are paired', 'PUSH_DEVICE_REQUIRED');
    }

    const devices =
      verificationMode === 'number_entry'
        ? paired.filter((device) => device.push_subscription.numberEntry === true)
        : paired;
    if (!devices.length) {
      throw new EndUserError(
        409,
        'Update AuthGuard Mobile and open it to enable typed approvals.',
        'PUSH_APP_UPDATE_REQUIRED'
      );
    }
    return {
      devices,
      endUser: policyUser,
      id,
      challengeToken,
      nonce,
      challengeNumber,
      challengeOptions,
      verificationMode,
      policy,
      expiresAt,
      client,
      requestLocation,
    };
  });
  const {
    devices,
    endUser,
    id,
    challengeToken,
    nonce,
    challengeNumber,
    challengeOptions,
    verificationMode,
    policy,
    expiresAt,
    client,
    requestLocation,
  } = created;
  let pendingNotifications = 0;
  const deliveries = await Promise.allSettled(
    devices.map(async (device) => {
      if (device.push_subscription?.type === 'mobile_poll') {
        return device.id;
      }
      if (device.push_subscription?.type !== 'fcm') {
        throw new Error('Unsupported push subscription type');
      }
      const contextHint = [requestLocation, client.ipAddress].filter(Boolean).join(' · ');
      const pushPayload = {
        type: 'login_request',
        challenge_id: id,
        nonce,
        mode: verificationMode,
        ...(verificationMode === 'number_choice' ? { options: challengeOptions } : {}),
        expires_at: expiresAt.toISOString(),
        user_id: userId,
        account: endUser?.email,
        device_id: device.id,
        ...(client.ipAddress ? { ip_address: client.ipAddress } : {}),
        ...(client.userAgent ? { user_agent: client.userAgent } : {}),
        ...(requestLocation ? { location: requestLocation } : {}),
        title: 'AuthGuard sign-in request',
        body: contextHint
          ? `Review sign-in from ${contextHint}. Deny if this was not you.`
          : 'Tap to review this sign-in. Deny it if you did not request it.',
      };
      // Paired FCM devices can also retrieve the committed challenge by polling.
      // Do not notify them before the challenge and replay response are durable.
      const notify = async () => {
        if (Date.now() >= expiresAt.getTime()) return;
        const result = await sendFcmPush(device.push_subscription.token, pushPayload);
        if (result.expired) {
          await repo.usePollingFallback(device.id);
        } else if (result.status < 200 || result.status >= 300) {
          throw new Error('Push delivery failed');
        }
      };
      if (deferUntilCommit(notify)) {
        pendingNotifications++;
      } else {
        await notify();
      }
      return device.id;
    })
  );
  const delivered = deliveries.filter((result) => result.status === 'fulfilled').length;
  const failed = deliveries.length - delivered;
  // Only record provider codes. Raw errors can contain registration tokens or credentials.
  const failureCodes = deliveries.flatMap((result) => {
    if (result.status !== 'rejected') return [];
    const code = result.reason?.code;
    return [
      typeof code === 'string' && /^(messaging|app)\/[a-z-]{1,64}$/.test(code)
        ? code
        : 'push-delivery-error',
    ];
  });
  await auditRequest(req, {
    event: 'END_USER_PUSH_LOGIN_REQUESTED',
    tenantId,
    targetEmail: endUser?.email,
    actorRole: req.apiKey ? 'api_key' : req.member?.role || 'tenant_owner',
    metadata: {
      challengeId: id,
      deviceCount: devices.length,
      delivered: delivered - pendingNotifications,
      pendingNotifications,
      failed,
      failureCodes,
      verificationMode,
      overridden: policy.overridden,
    },
  });
  if (!delivered) {
    await repo.cancelPushChallenge(id);
    throw new EndUserError(
      503,
      'Could not deliver a push request to any paired device',
      'PUSH_DELIVERY_FAILED'
    );
  }
  return {
    challengeId: id,
    challengeToken,
    nonce,
    challengeNumber,
    verificationMode,
    overridden: policy.overridden,
    options: challengeOptions,
    status: 'pending',
    expiresAt: expiresAt.toISOString(),
    delivery: {
      delivered: delivered - pendingNotifications,
      failed,
      ...(pendingNotifications ? { pendingNotifications } : {}),
    },
    poll: `/api/v2/integration/push-login-challenges/${id}/poll`,
  };
}

export async function pollPushLoginChallenge({ tenantId, challengeId, challengeToken }) {
  const tokenHash = crypto.createHash('sha256').update(challengeToken).digest('hex');
  const challenge = await repo.getPushChallengeForPoll({ challengeId, tokenHash, tenantId });
  if (!challenge) throw new EndUserError(404, 'Login challenge not found', 'CHALLENGE_NOT_FOUND');
  return {
    status: challenge.status,
    ...(challenge.status === 'approved' ? { userId: challenge.user_id } : {}),
    expiresAt: challenge.expires_at,
  };
}

async function verifyDeviceProof({ deviceId, ts, signature }, revoke) {
  if (Math.abs(Date.now() - ts) > 60_000) {
    throw new EndUserError(401, 'Poll request timestamp expired', 'POLL_TIMESTAMP_EXPIRED');
  }
  const device = await repo.getDeviceForProof(deviceId);
  if (!device) {
    throw new EndUserError(404, 'Paired device not found or revoked', 'DEVICE_NOT_FOUND');
  }
  let publicKey;
  try {
    publicKey = crypto.createPublicKey({ key: device.public_key, format: 'jwk' });
  } catch {
    throw new EndUserError(400, 'Paired device key is invalid', 'INVALID_DEVICE_KEY');
  }
  const signed = Buffer.from(
    revoke
      ? ['AuthGuard-Revoke-Device', 'v1', deviceId, ts].join('\n')
      : pendingPollMessage(deviceId, ts)
  );
  const signatureBytes = Buffer.from(signature, 'base64url');
  const valid =
    signatureBytes.length === 64 &&
    crypto.verify('sha256', signed, { key: publicKey, dsaEncoding: 'ieee-p1363' }, signatureBytes);
  if (!valid) {
    throw new EndUserError(401, 'Device proof is invalid', 'INVALID_DEVICE_PROOF');
  }

  return device;
}

export async function revokeOwnDevice(input, req) {
  const device = await verifyDeviceProof(input, true);
  if (!device.revoked_at) {
    await removeDevice({
      tenantId: device.tenant_id,
      userId: device.end_user_id,
      deviceId: device.id,
      req,
    });
  }
  return { revoked: true, deviceId: device.id };
}

export async function getPendingPushChallenges(input) {
  const device = await verifyDeviceProof(input, false);
  if (device.revoked_at) return { revoked: true, deviceId: device.id, challenges: [] };
  if (!device.can_poll) return { challenges: [] };
  const supportsEntry = input.supportsEntry === true;
  if ((device.number_entry === 'true') !== supportsEntry) {
    await repo.setEntryCapability(device.id, supportsEntry);
  }
  const rows = await repo.listPendingPushChallengesForUser(
    device.tenant_id,
    device.end_user_id,
    supportsEntry
  );
  return {
    challenges: rows.map((row) => {
      const mode = row.verification_mode === 'number_entry' ? 'number_entry' : 'number_choice';
      return {
        challengeId: row.id,
        nonce: row.nonce,
        mode,
        options: mode === 'number_entry' ? [] : row.challenge_options,
        expiresAt: row.expires_at,
        userId: device.end_user_id,
        account: device.email,
        ipAddress: row.request_ip || null,
        userAgent: row.request_user_agent || null,
        location: row.request_location || null,
      };
    }),
  };
}

export async function respondToPushLogin({
  challengeId,
  deviceId,
  decision,
  chosenNumber,
  signature,
  req,
}) {
  const challenge = await repo.getPushChallengeForResponse(challengeId, deviceId);
  if (!challenge) {
    throw new EndUserError(404, 'Login request is expired or unavailable', 'CHALLENGE_NOT_FOUND');
  }
  let publicKey;
  try {
    publicKey = crypto.createPublicKey({ key: challenge.public_key, format: 'jwk' });
  } catch {
    throw new EndUserError(400, 'Paired device key is invalid', 'INVALID_DEVICE_KEY');
  }
  const signed = Buffer.from(
    pushDecisionMessage(challengeId, challenge.nonce, decision, chosenNumber, deviceId)
  );
  const signatureBytes = Buffer.from(signature, 'base64url');
  const valid =
    signatureBytes.length === 64 &&
    crypto.verify('sha256', signed, { key: publicKey, dsaEncoding: 'ieee-p1363' }, signatureBytes);
  if (!valid) {
    await auditRequest(req, {
      event: 'END_USER_PUSH_LOGIN_RESPONSE_FAILED',
      tenantId: challenge.tenant_id,
      targetEmail: challenge.email,
      actorRole: 'end_user_device',
      outcome: 'failure',
      metadata: { challengeId, deviceId, reason: 'invalid_signature' },
    });
    throw new EndUserError(401, 'Device proof is invalid', 'INVALID_DEVICE_PROOF');
  }
  const numberMatched = decision === 'denied' || chosenNumber === challenge.challenge_number;
  const effectiveDecision = numberMatched ? decision : 'denied';
  const result = await repo.decidePushChallenge({
    challengeId,
    deviceId,
    decision: effectiveDecision,
  });
  if (!result)
    throw new EndUserError(410, 'Login request was already answered or expired', 'CHALLENGE_USED');
  await auditRequest(req, {
    event:
      effectiveDecision === 'approved'
        ? 'END_USER_PUSH_LOGIN_APPROVED'
        : 'END_USER_PUSH_LOGIN_DENIED',
    tenantId: challenge.tenant_id,
    targetEmail: challenge.email,
    actorRole: 'end_user_device',
    metadata: {
      challengeId,
      deviceId,
      deviceName: challenge.device_name,
      verificationMode: challenge.verification_mode || 'number_choice',
      ...(numberMatched ? {} : { reason: 'number_mismatch' }),
    },
  });
  return { challengeId, status: effectiveDecision, numberMatched };
}
