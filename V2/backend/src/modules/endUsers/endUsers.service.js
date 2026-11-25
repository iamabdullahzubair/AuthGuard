import crypto from 'node:crypto';
import QRCode from 'qrcode';
import { env } from '../../config/env.js';
import { auditRequest } from '../audit/audit.service.js';
import { clearRateLimit } from '../auth/authRateLimitStore.js';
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
      'ENCRYPTION_NOT_CONFIGURED',
    );
  }

  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(
    'aes-256-gcm',
    Buffer.from(env.V2_ENCRYPTION_KEY, 'hex'),
    iv,
  );
  const ciphertext = Buffer.concat([
    cipher.update(secret, 'utf8'),
    cipher.final(),
  ]);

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
    Buffer.from(row.iv, 'base64'),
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
  return String((h.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(
    6,
    '0',
  );
}

function matchTotp(secret, code, now = Date.now(), lastCounter = null) {
  if (!/^\d{6}$/.test(code)) return null;

  const current = Math.floor(now / 30000);
  for (const counter of [current - 1, current, current + 1]) {
    if (
      counter > Number(lastCounter ?? -1) &&
      crypto.timingSafeEqual(
        Buffer.from(totp(secret, counter)),
        Buffer.from(code),
      )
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
        'END_USER_EXISTS',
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
        'END_USER_EXISTS',
      );
    }
    throw error;
  }

  if (!user) {
    throw new EndUserError(
      409,
      'This user was concurrently removed; retry onboarding',
      'END_USER_CONFLICT',
    );
  }
  if (!user.inserted) {
    throw new EndUserError(
      409,
      'This user already exists. Use the existing user ID to start or rotate enrollment.',
      'END_USER_EXISTS',
    );
  }
  if (user.status !== 'active') {
    throw new EndUserError(
      409,
      'This end user is disabled',
      'END_USER_DISABLED',
    );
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
    mode: 'authenticator',
    req,
  });

  return { user: cleanUser(user), enrollment };
}

export async function beginEnrollment({
  tenantId,
  userId,
  mode,
  memberId,
  req,
}) {
  if (mode === 'authguard_pwa' && !env.V2_PUBLIC_API_BASE_URL) {
    throw new EndUserError(
      503,
      'Set V2_PUBLIC_API_BASE_URL before starting PWA pairing',
      'PWA_URL_NOT_CONFIGURED',
    );
  }
  if (mode === 'authguard_pwa' && !env.V2_VAPID_PUBLIC_KEY) {
    throw new EndUserError(
      503,
      'Set V2_VAPID_PUBLIC_KEY before starting PWA pairing',
      'PUSH_NOT_CONFIGURED',
    );
  }

  const user = await repo.findEndUser(tenantId, userId);
  if (!user) {
    throw new EndUserError(404, 'End user not found', 'END_USER_NOT_FOUND');
  }
  if (user.status !== 'active') {
    throw new EndUserError(
      409,
      'Enable this user before enrolling a factor',
      'END_USER_DISABLED',
    );
  }

  const active =
    mode === 'authguard_pwa' && user.two_factor_enabled
      ? await repo.findActiveFactor(tenantId, userId)
      : null;
  const reusesActiveSecret = Boolean(active);
  const secret = active
    ? decrypt({
        encrypted_secret: active.encrypted_secret,
        iv: active.iv,
        tag: active.tag,
      })
    : secretOf();

  const id = crypto.randomUUID();
  const token = crypto.randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + 10 * 60_000);
  const encrypted = active
    ? { ciphertext: active.encrypted_secret, iv: active.iv, tag: active.tag }
    : encrypt(secret);

  const created = await repo.createEnrollment({
    id,
    tenantId,
    userId,
    tokenHash: crypto.createHash('sha256').update(token).digest('hex'),
    mode,
    encrypted,
    expiresAt,
    memberId,
    reusesActiveSecret,
    lastVerifiedCounter: active?.last_verified_counter ?? null,
  });

  if (!created) {
    throw new EndUserError(404, 'End user not found', 'END_USER_NOT_FOUND');
  }

  const issuer = user.tenant_name || 'AuthGuard';
  const uri = provision(secret, user.email, issuer);
  const provisioningQr = await qr(uri);
  const data = {
    enrollmentId: id,
    expiresAt: expiresAt.toISOString(),
    provisioningUri: uri,
    provisioningQr,
    secret,
  };

  if (mode === 'authguard_pwa') {
    const server = env.V2_PUBLIC_API_BASE_URL.replace(/\/$/, '');
    const payload = JSON.stringify({
      server,
      api_base_url: `${server}/api/v2`,
      enroll_token: token,
      secret,
      account: user.email,
      issuer,
      version: 2,
    });
    data.pwaQr = await qr(payload);
    data.pwaPayload = payload;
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

async function validateAndActivate({
  tenantId,
  userId,
  enrollment,
  code,
  device,
  req,
}) {
  if (enrollment.user_status === 'disabled') {
    throw new EndUserError(403, 'End user is disabled', 'END_USER_DISABLED');
  }

  const secret = decrypt(enrollment);
  const counter = matchTotp(
    secret,
    code,
    Date.now(),
    enrollment.last_verified_counter,
  );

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
      attempts >= 10 ? 'ENROLLMENT_ATTEMPTS_EXCEEDED' : 'INVALID_TOTP',
    );
  }

  const completed = await repo.completeAuthenticatorEnrollment({
    enrollment,
    counter,
    device,
  });

  if (completed === 'inactive') {
    throw new EndUserError(
      403,
      'End user or tenant is disabled',
      'END_USER_DISABLED',
    );
  }
  if (!completed) {
    throw new EndUserError(
      410,
      'Enrollment expired or already used',
      'ENROLLMENT_EXPIRED',
    );
  }

  if (req?.totpRateLimitKey) {
    await clearRateLimit(req.totpRateLimitKey);
  }

  return {
    userId,
    enrolled: true,
    devicePaired: Boolean(device),
    deviceId: completed.deviceId,
  };
}

export async function verifyEnrollment({
  tenantId,
  userId,
  enrollmentId,
  code,
  req,
}) {
  const enrollment = await repo.getEnrollment(tenantId, userId, enrollmentId);
  if (!enrollment) {
    throw new EndUserError(
      410,
      'Enrollment expired or no longer active',
      'ENROLLMENT_EXPIRED',
    );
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

export async function completePwaEnrollment({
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
    throw new EndUserError(
      410,
      'Enrollment QR expired or already used',
      'ENROLLMENT_EXPIRED',
    );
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
    event: 'END_USER_PWA_DEVICE_PAIRED',
    tenantId: enrollment.tenant_id,
    targetEmail: enrollment.email,
    actorRole: 'end_user_device',
    metadata: { deviceName, deviceId: result.deviceId },
  });

  return result;
}

export async function verifyTotp({ tenantId, userId, code, req }) {
  const record = await repo.findActiveTotp(tenantId, userId);
  if (!record || !record.two_factor_enabled) {
    throw new EndUserError(
      404,
      'Active authenticator not found',
      'TOTP_NOT_ENROLLED',
    );
  }
  if (record.status !== 'active') {
    throw new EndUserError(403, 'End user is disabled', 'END_USER_DISABLED');
  }

  const secret = decrypt({
    encrypted_secret: record.encrypted_secret,
    iv: record.iv,
    tag: record.tag,
  });
  const counter = matchTotp(
    secret,
    code,
    Date.now(),
    record.last_verified_counter,
  );

  if (counter === null) {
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

  const accepted = await repo.acceptTotpCounter(tenantId, userId, counter);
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
    await clearRateLimit(req.totpRateLimitKey);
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

export async function getDevices({ tenantId, userId }) {
  if (!(await repo.findEndUser(tenantId, userId))) {
    throw new EndUserError(404, 'End user not found', 'END_USER_NOT_FOUND');
  }
  return { devices: await repo.listDevices(tenantId, userId) };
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
