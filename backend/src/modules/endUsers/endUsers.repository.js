import crypto from 'node:crypto';
import { requestDb, beginOperation } from '../../db/requestTransaction.js';
import { recordWebhookEvent } from '../webhooks/webhookEventService.js';
import {
  extractCountryFromLocation,
  hashDeviceSignal,
  normalizeCountrySignal,
  normalizeDeviceFingerprint,
} from './adaptiveRiskPolicy.js';
import { safeCompareHex } from './recoveryCodes.js';
import {
  computeTrustedDeviceExpiry,
  evaluateTrustedDeviceVerification,
  normalizeTrustedDevicePolicy,
  selectDevicesToEvict,
} from './trustedDevices.js';

export async function listEndUsers(tenantId, { search, limit, offset }) {
  const params = [tenantId];
  let where = 'tenant_id = $1';

  if (search) {
    params.push(`%${search}%`);
    where += ` AND (email ILIKE $${params.length} OR COALESCE(external_id, '') ILIKE $${params.length})`;
  }

  const listParams = [...params, limit, offset];
  const [rows, count] = await Promise.all([
    requestDb().query(
      `SELECT u.id, u.external_id, u.email, u.status, u.two_factor_enabled, u.push_cooldown_until,
              u.created_at, u.updated_at,
        (SELECT COUNT(*)::int FROM end_user_devices d WHERE d.end_user_id = u.id AND d.status = 'active' AND d.revoked_at IS NULL AND d.device_type = 'mobile') AS active_devices
       FROM end_users u
       WHERE ${where}
       ORDER BY u.created_at DESC, u.id DESC
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      listParams
    ),
    requestDb().query(`SELECT COUNT(*)::int AS total FROM end_users WHERE ${where}`, params),
  ]);

  return { users: rows.rows, total: count.rows[0].total };
}

export async function findEndUser(tenantId, userId, lockPolicy = false) {
  const result = await requestDb().query(
    `SELECT u.id, u.tenant_id, u.external_id, u.email, u.status, u.two_factor_enabled,
            u.push_cooldown_until, u.created_at, u.updated_at,
            t.name AS tenant_name, t.slug AS tenant_slug, t.branding AS tenant_branding,
            t.auth_policy, t.push_enabled, t.verification_mode, t.allow_push_mode_downgrade,
            t.adaptive_mfa_policy, t.mfa_bombing_policy, t.trusted_device_policy
     FROM end_users u
     JOIN tenants t ON t.id = u.tenant_id
     WHERE u.tenant_id = $1 AND u.id = $2 ${lockPolicy ? 'FOR SHARE OF t' : ''}`,
    [tenantId, userId]
  );
  return result.rows[0] || null;
}

export async function getEndUserStatus(tenantId, identifier) {
  const result = await requestDb().query(
    `SELECT u.id, u.email, u.external_id, u.status, u.two_factor_enabled,
            EXISTS(SELECT 1 FROM allowed_totp_factors f WHERE f.end_user_id = u.id) AS has_totp,
            COUNT(d.id) FILTER (
              WHERE d.status = 'active' AND d.revoked_at IS NULL AND d.device_type = 'mobile'
                AND d.push_subscription IS NOT NULL AND (SELECT push_enabled FROM tenants WHERE id = u.tenant_id)
            )::int AS active_devices
       FROM end_users u
       LEFT JOIN end_user_devices d ON d.tenant_id = u.tenant_id AND d.end_user_id = u.id
      WHERE u.tenant_id = $1
        AND (lower(u.email) = lower($2) OR u.external_id = $2)
      GROUP BY u.id
      LIMIT 1`,
    [tenantId, identifier]
  );
  return result.rows[0] || null;
}

export async function createEndUser({ tenantId, email, externalId }) {
  const id = crypto.randomUUID();
  const result = await requestDb().query(
    `INSERT INTO end_users (id, tenant_id, email, external_id)
     VALUES ($1, $2, $3, $4)
     RETURNING id, tenant_id, external_id, email, status, two_factor_enabled, created_at, updated_at`,
    [id, tenantId, email, externalId || null]
  );
  return result.rows[0];
}

export async function findOrCreateExternalUser({ tenantId, email, externalId }) {
  const id = crypto.randomUUID();
  const result = await requestDb().query(
    `INSERT INTO end_users (id, tenant_id, email, external_id)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT DO NOTHING
     RETURNING id, tenant_id, external_id, email, status, two_factor_enabled, created_at, updated_at`,
    [id, tenantId, email, externalId || null]
  );

  if (result.rowCount) return { ...result.rows[0], inserted: true };

  const existing = await requestDb().query(
    `SELECT id, tenant_id, external_id, email, status, two_factor_enabled, created_at, updated_at
     FROM end_users
     WHERE tenant_id = $1 AND (lower(email) = lower($2) OR ($3::text IS NOT NULL AND external_id = $3))
     LIMIT 1`,
    [tenantId, email, externalId || null]
  );

  return existing.rows[0] ? { ...existing.rows[0], inserted: false } : null;
}

export async function setUserStatus(tenantId, userId, status) {
  const op = await beginOperation();
  const { client } = op;
  try {

    const result = await client.query(
      `UPDATE end_users
       SET status = $3, updated_at = NOW()
       WHERE tenant_id = $1 AND id = $2
       RETURNING id, external_id, email, status, two_factor_enabled, created_at, updated_at`,
      [tenantId, userId, status]
    );

    if (!result.rowCount) {
      await op.rollback();
      return null;
    }

    let lifecycleCounts = {
      revokedDeviceCount: 0,
      cancelledEnrollmentCount: 0,
      cancelledChallengeCount: 0,
      revokedPasskeyCount: 0,
      revokedTrustedDeviceCount: 0,
      revokedRecoveryCodeCount: 0,
      cancelledWebauthnChallengeCount: 0,
    };

    if (status === 'disabled') {
      const revokedDevices = await client.query(
        `UPDATE end_user_devices
         SET status = 'revoked', revoked_at = NOW()
         WHERE tenant_id = $1 AND end_user_id = $2 AND revoked_at IS NULL`,
        [tenantId, userId]
      );
      const cancelledEnrollments = await client.query(
        `UPDATE end_user_enrollments
            SET completed_at = COALESCE(completed_at, NOW())
          WHERE tenant_id = $1 AND end_user_id = $2 AND completed_at IS NULL`,
        [tenantId, userId]
      );
      const cancelledChallenges = await client.query(
        `UPDATE end_user_login_challenges SET status = 'cancelled'
          WHERE tenant_id = $1 AND end_user_id = $2 AND status = 'pending'`,
        [tenantId, userId]
      );
      const revokedPasskeys = await client.query(
        `UPDATE end_user_passkeys
            SET revoked_at = NOW()
          WHERE tenant_id = $1 AND end_user_id = $2 AND revoked_at IS NULL`,
        [tenantId, userId]
      );
      const revokedTrustedDevices = await client.query(
        `UPDATE end_user_trusted_devices
            SET revoked_at = NOW()
          WHERE tenant_id = $1 AND end_user_id = $2 AND revoked_at IS NULL`,
        [tenantId, userId]
      );
      const revokedRecoveryCodes = await client.query(
        `UPDATE end_user_recovery_codes
            SET revoked_at = NOW()
          WHERE tenant_id = $1 AND end_user_id = $2 AND used_at IS NULL AND revoked_at IS NULL`,
        [tenantId, userId]
      );
      const cancelledWebauthnChallenges = await client.query(
        `UPDATE end_user_webauthn_challenges
            SET consumed_at = NOW()
          WHERE tenant_id = $1 AND end_user_id = $2 AND consumed_at IS NULL`,
        [tenantId, userId]
      );

      lifecycleCounts = {
        revokedDeviceCount: revokedDevices.rowCount,
        cancelledEnrollmentCount: cancelledEnrollments.rowCount,
        cancelledChallengeCount: cancelledChallenges.rowCount,
        revokedPasskeyCount: revokedPasskeys.rowCount,
        revokedTrustedDeviceCount: revokedTrustedDevices.rowCount,
        revokedRecoveryCodeCount: revokedRecoveryCodes.rowCount,
        cancelledWebauthnChallengeCount: cancelledWebauthnChallenges.rowCount,
      };
    }

    await client.query('SELECT refresh_auth_factors($1,$2)', [tenantId,userId]);
    const updated=await client.query('SELECT * FROM end_users WHERE tenant_id=$1 AND id=$2',[tenantId,userId]);
    await op.commit();
    return {
      ...updated.rows[0],
      ...lifecycleCounts,
    };
  } catch (error) {
    await op.rollback();
    throw error;
  } finally {
    op.release();
  }
}

export async function deleteEndUser(tenantId, userId) {
  const result = await requestDb().query(
    `DELETE FROM end_users WHERE tenant_id = $1 AND id = $2 RETURNING id, email`,
    [tenantId, userId]
  );
  return result.rows[0] || null;
}

export async function createEnrollment({
  id,
  tenantId,
  userId,
  tokenHash,
  mode,
  encrypted,
  expiresAt,
  memberId,
  reusesActiveSecret = false,
  lastVerifiedCounter = null,
}) {
  const op = await beginOperation();
  const { client } = op;
  try {

    const user = await client.query(
      `SELECT id FROM end_users WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
      [tenantId, userId]
    );
    if (!user.rowCount) {
      await op.rollback();
      return null;
    }

    await client.query(
      `UPDATE end_user_enrollments
       SET completed_at = COALESCE(completed_at, NOW())
       WHERE end_user_id = $1 AND completed_at IS NULL`,
      [userId]
    );

    await client.query(
      `INSERT INTO end_user_enrollments (
         id, tenant_id, end_user_id, token_hash, mode, reuses_active_secret,
         encrypted_secret, iv, tag, expires_at, created_by_member_id, last_verified_counter
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
      [
        id,
        tenantId,
        userId,
        tokenHash,
        mode,
        reusesActiveSecret,
        encrypted.ciphertext,
        encrypted.iv,
        encrypted.tag,
        expiresAt,
        memberId || null,
        lastVerifiedCounter,
      ]
    );

    await op.commit();
    return true;
  } catch (error) {
    await op.rollback();
    throw error;
  } finally {
    op.release();
  }
}

export async function getEnrollment(tenantId, userId, enrollmentId) {
  const result = await requestDb().query(
    `SELECT e.*, u.email, u.status AS user_status
     FROM end_user_enrollments e
     JOIN end_users u ON u.id = e.end_user_id
     WHERE e.tenant_id = $1
       AND e.end_user_id = $2
       AND e.id = $3
       AND e.mode = 'authenticator'
       AND e.completed_at IS NULL
       AND e.expires_at > NOW()
       AND e.attempts < 10`,
    [tenantId, userId, enrollmentId]
  );
  return result.rows[0] || null;
}

export async function completeAuthenticatorEnrollment({ enrollment, counter, device }) {
  const op = await beginOperation();
  const { client } = op;
  try {

    const scope = await client.query(
      `SELECT u.status AS user_status, t.status AS tenant_status, t.auth_policy
       FROM end_users u
       JOIN tenants t ON t.id = u.tenant_id
       WHERE u.id = $1 AND u.tenant_id = $2
       FOR UPDATE OF u, t`,
      [enrollment.end_user_id, enrollment.tenant_id]
    );

    if (
      !scope.rowCount ||
      scope.rows[0].user_status !== 'active' ||
      scope.rows[0].tenant_status !== 'active'
    ) {
      await op.rollback();
      return 'inactive';
    }

    const policy = scope.rows[0].auth_policy;
    if (policy !== 'both' && policy !== (device ? 'mobile' : 'external')) {
      await op.rollback();
      return 'disallowed';
    }
    const locked = await client.query(
      `SELECT id FROM end_user_enrollments
       WHERE id = $1 AND completed_at IS NULL AND expires_at > NOW() AND NOT reuses_active_secret
       FOR UPDATE`,
      [enrollment.id]
    );

    if (!locked.rowCount) {
      await op.rollback();
      return false;
    }

    const deviceId = device ? await insertDevice(client, enrollment, device) : null;
    const factorId = crypto.randomUUID();
    await client.query(
      `INSERT INTO end_user_totp (id, tenant_id, end_user_id, device_id, encrypted_secret, iv, tag, last_verified_counter)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [factorId, enrollment.tenant_id, enrollment.end_user_id, deviceId,
        enrollment.encrypted_secret, enrollment.iv, enrollment.tag, counter]
    );

    await client.query(
      `UPDATE end_users SET two_factor_enabled = true, updated_at = NOW() WHERE id = $1`,
      [enrollment.end_user_id]
    );
    await client.query(`UPDATE end_user_enrollments SET completed_at = NOW() WHERE id = $1`, [
      enrollment.id,
    ]);
    await client.query(
      `UPDATE end_user_enrollments SET completed_at = NOW() WHERE end_user_id = $1 AND id <> $2 AND completed_at IS NULL`,
      [enrollment.end_user_id, enrollment.id]
    );

    await recordWebhookEvent(client, {
      tenantId: enrollment.tenant_id,
      event: 'user.enrolled',
      data: { userId: enrollment.end_user_id, email: enrollment.email, method: enrollment.mode },
    });

    await op.commit();
    return { deviceId, factorId };
  } catch (error) {
    await op.rollback();
    throw error;
  } finally {
    op.release();
  }
}

async function insertDevice(client, enrollment, device) {
  const id = crypto.randomUUID();
  await client.query(
    `INSERT INTO end_user_devices (id, tenant_id, end_user_id, device_name, device_type, push_subscription, public_key, status)
     VALUES ($1, $2, $3, $4, 'mobile', $5::jsonb, $6::jsonb, 'active')`,
    [
      id,
      enrollment.tenant_id,
      enrollment.end_user_id,
      device.name,
      JSON.stringify(device.subscription),
      JSON.stringify(device.publicKey),
    ]
  );
  return id;
}

export async function findEnrollmentByToken(tokenHash) {
  const result = await requestDb().query(
    `SELECT e.*, u.email, u.status AS user_status,
            t.name AS tenant_name, t.slug AS tenant_slug, t.branding AS tenant_branding
     FROM end_user_enrollments e
     JOIN end_users u ON u.id = e.end_user_id
     JOIN tenants t ON t.id = e.tenant_id
     WHERE e.token_hash = $1
       AND e.mode = 'authguard_mobile'
       AND e.completed_at IS NULL
       AND e.expires_at > NOW()
       AND e.attempts < 10
       AND u.status = 'active'
       AND t.status = 'active'`,
    [tokenHash]
  );
  return result.rows[0] || null;
}

export async function incrementEnrollmentAttempt(enrollmentId) {
  const result = await requestDb().query(
    `UPDATE end_user_enrollments
     SET attempts = attempts + 1,
         completed_at = CASE WHEN attempts >= 9 THEN NOW() ELSE completed_at END
     WHERE id = $1 AND completed_at IS NULL
     RETURNING attempts`,
    [enrollmentId]
  );
  return result.rows[0]?.attempts ?? 10;
}

export async function findActiveTotp(tenantId, userId) {
  const result = await requestDb().query(
    `SELECT f.* FROM allowed_totp_factors f WHERE tenant_id=$1 AND end_user_id=$2`,
    [tenantId,userId]
  );
  return result.rows;
}

export async function acceptTotpCounter(tenantId,userId,factorId,counter) {
  const result = await requestDb().query(
    `UPDATE end_user_totp f SET last_verified_counter=$4
       FROM end_users u JOIN tenants t ON t.id=u.tenant_id
      WHERE u.id=$2 AND u.tenant_id=$1 AND f.end_user_id=u.id AND f.id=$3
        AND u.status='active' AND t.status='active' AND u.two_factor_enabled
        AND EXISTS (SELECT 1 FROM allowed_totp_factors a WHERE a.id=f.id)
        AND (f.last_verified_counter IS NULL OR f.last_verified_counter < $4)`,
    [tenantId,userId,factorId,counter]
  );
  return result.rowCount === 1;
}

export async function listAuthenticators(tenantId,userId) {
  const {rows} = await requestDb().query(
    `SELECT f.id, f.created_at, f.legacy_shared, (a.id IS NOT NULL) AS allowed
     FROM end_user_totp f LEFT JOIN allowed_totp_factors a ON a.id=f.id
     WHERE f.tenant_id=$1 AND f.end_user_id=$2 AND f.device_id IS NULL
     ORDER BY f.created_at DESC`,[tenantId,userId]);
  return rows;
}

export async function listDevices(tenantId, userId) {
  const result = await requestDb().query(
    `SELECT id, device_name, device_type, status, last_used_at, created_at, legacy_pairing
     FROM end_user_devices
     WHERE tenant_id = $1 AND end_user_id = $2 AND revoked_at IS NULL AND device_type = 'mobile'
     ORDER BY created_at DESC`,
    [tenantId, userId]
  );
  return result.rows;
}

export async function revokeDevice(tenantId,userId,deviceId) {
  const op = await beginOperation();
  const { client } = op;
  try {
    await client.query('SELECT id FROM end_users WHERE tenant_id=$1 AND id=$2 FOR UPDATE',[tenantId,userId]);
    const args=[tenantId,userId,deviceId];
    const device=await client.query(
      `UPDATE end_user_devices SET status='revoked', revoked_at=NOW()
       WHERE tenant_id=$1 AND end_user_id=$2 AND id=$3 AND revoked_at IS NULL`,args);
    const removed = device.rowCount || (await client.query(
      `DELETE FROM end_user_totp WHERE tenant_id=$1 AND end_user_id=$2 AND id=$3 AND device_id IS NULL`,args)).rowCount;
    if(removed) await client.query('SELECT refresh_auth_factors($1,$2)',[tenantId,userId]);
    await op.commit();
    return Boolean(removed);
  } catch(error) {
    await op.rollback();
    throw error;
  } finally {op.release();}
}

export async function resetEndUserFactor(tenantId, userId) {
  const op = await beginOperation();
  const { client } = op;
  try {
    const user = await client.query(
      `SELECT id, email FROM end_users WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
      [tenantId, userId]
    );
    if (!user.rowCount) {
      await op.rollback();
      return null;
    }
    await client.query(`DELETE FROM end_user_totp WHERE tenant_id = $1 AND end_user_id = $2`, [
      tenantId,
      userId,
    ]);
    const revoked = await client.query(
      `UPDATE end_user_devices SET status = 'revoked', revoked_at = NOW()
        WHERE tenant_id = $1 AND end_user_id = $2 AND revoked_at IS NULL`,
      [tenantId, userId]
    );
    const cancelledEnrollments = await client.query(
      `UPDATE end_user_enrollments SET completed_at = NOW()
        WHERE tenant_id = $1 AND end_user_id = $2 AND completed_at IS NULL`,
      [tenantId, userId]
    );
    const cancelledChallenges = await client.query(
      `UPDATE end_user_login_challenges SET status = 'cancelled'
        WHERE tenant_id = $1 AND end_user_id = $2 AND status = 'pending'`,
      [tenantId, userId]
    );
    const revokedRecoveryCodes = await client.query(
      `UPDATE end_user_recovery_codes SET revoked_at = NOW()
        WHERE tenant_id = $1 AND end_user_id = $2 AND used_at IS NULL AND revoked_at IS NULL`,
      [tenantId, userId]
    );
    const revokedTrustedDevices = await client.query(
      `UPDATE end_user_trusted_devices SET revoked_at = NOW()
        WHERE tenant_id = $1 AND end_user_id = $2 AND revoked_at IS NULL`,
      [tenantId, userId]
    );
    const revokedPasskeys = await client.query(
      `UPDATE end_user_passkeys SET revoked_at = NOW()
        WHERE tenant_id = $1 AND end_user_id = $2 AND revoked_at IS NULL`,
      [tenantId, userId]
    );
    await client.query(
      `UPDATE end_user_webauthn_challenges SET consumed_at = COALESCE(consumed_at, NOW())
        WHERE tenant_id = $1 AND end_user_id = $2 AND consumed_at IS NULL`,
      [tenantId, userId]
    );
    await client.query(
      `UPDATE end_users SET two_factor_enabled = false, updated_at = NOW()
        WHERE tenant_id = $1 AND id = $2`,
      [tenantId, userId]
    );
    await op.commit();
    return {
      ...user.rows[0],
      revokedDeviceCount: revoked.rowCount,
      cancelledEnrollmentCount: cancelledEnrollments.rowCount,
      cancelledChallengeCount: cancelledChallenges.rowCount,
      revokedRecoveryCodeCount: revokedRecoveryCodes.rowCount,
      revokedTrustedDeviceCount: revokedTrustedDevices.rowCount,
      revokedPasskeyCount: revokedPasskeys.rowCount,
    };
  } catch (error) {
    await op.rollback();
    throw error;
  } finally {
    op.release();
  }
}

export async function getUserLoginRiskSignals(tenantId, endUserId, failureWindowMinutes = 60) {
  const safeWindowMinutes = Math.min(1440, Math.max(5, Math.trunc(Number(failureWindowMinutes) || 60)));
  const db = requestDb();
  const baselineResult = await db.query(
    `SELECT COUNT(*)::int AS approved_count,
            ARRAY_AGG(DISTINCT request_ip) FILTER (WHERE request_ip IS NOT NULL) AS known_ips,
            ARRAY_AGG(DISTINCT request_country) FILTER (WHERE request_country IS NOT NULL) AS known_countries,
            ARRAY_AGG(DISTINCT request_location) FILTER (WHERE request_location IS NOT NULL AND request_country IS NULL) AS known_locations,
            ARRAY_AGG(DISTINCT request_device_fingerprint_hash) FILTER (WHERE request_device_fingerprint_hash IS NOT NULL) AS known_device_hashes,
            ARRAY_AGG(DISTINCT request_user_agent) FILTER (WHERE request_user_agent IS NOT NULL AND request_device_fingerprint_hash IS NULL) AS known_user_agents
       FROM end_user_login_challenges
      WHERE tenant_id = $1
        AND end_user_id = $2
        AND purpose = 'login'
        AND status IN ('approved', 'consumed')
        AND created_at >= NOW() - INTERVAL '90 days'`,
    [tenantId, endUserId]
  );
  const failuresResult = await db.query(
    `SELECT COUNT(*)::int AS failed_count
       FROM end_user_login_challenges
      WHERE tenant_id = $1
        AND end_user_id = $2
        AND purpose = 'login'
        AND (
          status IN ('denied', 'expired')
          OR (status = 'pending' AND expires_at <= NOW())
        )
        AND created_at >= NOW() - ($3::int * INTERVAL '1 minute')`,
    [tenantId, endUserId, safeWindowMinutes]
  );

  const baseline = baselineResult.rows[0] || {};
  const approvedCount = Number(baseline.approved_count || 0);
  const knownCountries = [
    ...new Set([
      ...(Array.isArray(baseline.known_countries) ? baseline.known_countries : [])
        .map(normalizeCountrySignal)
        .filter(Boolean),
      ...(Array.isArray(baseline.known_locations) ? baseline.known_locations : [])
        .map(extractCountryFromLocation)
        .filter(Boolean),
    ]),
  ];
  const knownDeviceFingerprints = [
    ...new Set([
      ...(Array.isArray(baseline.known_device_hashes) ? baseline.known_device_hashes : [])
        .map(normalizeDeviceFingerprint)
        .filter(Boolean),
      ...(Array.isArray(baseline.known_user_agents) ? baseline.known_user_agents : [])
        .map(hashDeviceSignal)
        .filter(Boolean),
    ]),
  ];

  return {
    hasBaseline: approvedCount > 0,
    approvedCount,
    knownIps: Array.isArray(baseline.known_ips) ? baseline.known_ips : [],
    knownCountries,
    knownDeviceFingerprints,
    recentFailedAttempts: Number(failuresResult.rows[0]?.failed_count || 0),
  };
}

export async function countRecentFailedPushLogins(tenantId, endUserId, windowMinutes = 5) {
  const safeWindowMinutes = Math.min(60, Math.max(1, Math.trunc(Number(windowMinutes) || 5)));
  const result = await requestDb().query(
    `SELECT COUNT(*)::int AS failed_count
       FROM end_user_login_challenges
      WHERE tenant_id = $1
        AND end_user_id = $2
        AND purpose = 'login'
        AND (
          status IN ('denied', 'expired')
          OR (status = 'pending' AND expires_at <= NOW())
        )
        AND created_at >= NOW() - ($3::int * INTERVAL '1 minute')`,
    [tenantId, endUserId, safeWindowMinutes]
  );
  return Number(result.rows[0]?.failed_count || 0);
}

export async function applyPushCooldownAndRecordAlert({
  tenantId,
  endUserId,
  email,
  cooldownUntil,
  details,
}) {
  const db = requestDb();
  const lockedUser = await db.query(
    `SELECT push_cooldown_until
       FROM end_users
      WHERE tenant_id = $1 AND id = $2
      FOR UPDATE`,
    [tenantId, endUserId]
  );
  const existingCooldown = lockedUser.rows[0]?.push_cooldown_until;
  if (existingCooldown && new Date(existingCooldown).getTime() > Date.now()) {
    return {
      alert: null,
      createdAlert: false,
      alreadyInCooldown: true,
      cooldownUntil: new Date(existingCooldown),
    };
  }

  const cooldownIso =
    cooldownUntil instanceof Date ? cooldownUntil.toISOString() : String(cooldownUntil);

  await db.query(
    `UPDATE end_users
        SET push_cooldown_until = $3::timestamptz,
            updated_at = NOW()
      WHERE tenant_id = $1 AND id = $2`,
    [tenantId, endUserId, cooldownIso]
  );

  // Deduplicate: do not spam open alerts if one already exists within the cooldown window.
  const cooldownMinutes = Math.min(
    1440,
    Math.max(1, Math.trunc(Number(details?.cooldownMinutes) || 15))
  );
  const existing = await db.query(
    `SELECT id, tenant_id, end_user_id, alert_type, severity, status, details, created_at
       FROM security_alerts
      WHERE tenant_id = $1
        AND end_user_id = $2
        AND alert_type = 'mfa_bombing'
        AND status = 'open'
        AND created_at >= NOW() - ($3::int * INTERVAL '1 minute')
      ORDER BY created_at DESC
      LIMIT 1`,
    [tenantId, endUserId, cooldownMinutes]
  );

  if (existing.rowCount > 0) {
    return { alert: existing.rows[0], createdAlert: false };
  }

  const safeDetails = {
    deniedOrExpiredCount: Number(details?.deniedOrExpiredCount || 0),
    threshold: Number(details?.threshold || 0),
    windowMinutes: Number(details?.windowMinutes || 0),
    cooldownMinutes,
    cooldownUntil: cooldownIso,
  };

  const inserted = await db.query(
    `INSERT INTO security_alerts (tenant_id, end_user_id, alert_type, severity, status, details)
     VALUES ($1, $2, 'mfa_bombing', 'high', 'open', $3::jsonb)
     RETURNING id, tenant_id, end_user_id, alert_type, severity, status, details, created_at`,
    [tenantId, endUserId, JSON.stringify(safeDetails)]
  );
  const alert = inserted.rows[0];

  await recordWebhookEvent(db, {
    tenantId,
    event: 'security.mfa_bombing_detected',
    data: {
      alertId: alert.id,
      userId: endUserId,
      email,
      severity: alert.severity,
      ...safeDetails,
    },
  });

  return { alert, createdAlert: true };
}

export async function clearEndUserPushCooldown(tenantId, userId) {
  const result = await requestDb().query(
    `UPDATE end_users
        SET push_cooldown_until = NULL,
            updated_at = NOW()
      WHERE tenant_id = $1 AND id = $2
      RETURNING id, email, push_cooldown_until`,
    [tenantId, userId]
  );
  return result.rows[0] || null;
}

export async function createPushLoginChallenge({
  id,
  tenantId,
  userId,
  tokenHash,
  nonce,
  challengeNumber,
  challengeOptions,
  verificationMode = 'number_choice',
  purpose = 'login',
  expiresAt,
  requestIp = null,
  requestCountry = null,
  requestUserAgent = null,
  requestLocation = null,
  requestDeviceFingerprintHash = null,
  riskLevel = null,
  riskReasons = [],
  riskEscalated = false,
}) {
  const result = await requestDb().query(
    `INSERT INTO end_user_login_challenges (
       id, tenant_id, end_user_id, token_hash, nonce, challenge_number, challenge_options,
       verification_mode, purpose, expires_at, request_ip, request_country, request_user_agent,
       request_location, request_device_fingerprint_hash, risk_level, risk_reasons, risk_escalated
     )
     SELECT $1, u.tenant_id, u.id, $4, $5, $6, $7::jsonb, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17::jsonb, $18
       FROM end_users u
       JOIN tenants t ON t.id = u.tenant_id
      WHERE u.tenant_id = $2 AND u.id = $3
        AND u.status = 'active' AND u.two_factor_enabled = true AND t.status = 'active' AND t.push_enabled
     RETURNING id`,
    [
      id,
      tenantId,
      userId,
      tokenHash,
      nonce,
      challengeNumber,
      JSON.stringify(challengeOptions),
      verificationMode,
      purpose,
      expiresAt,
      requestIp,
      requestCountry,
      requestUserAgent,
      requestLocation,
      requestDeviceFingerprintHash,
      riskLevel,
      JSON.stringify(Array.isArray(riskReasons) ? riskReasons : []),
      Boolean(riskEscalated),
    ]
  );
  if (!result.rowCount) return null;

  const devices = await requestDb().query(
    `SELECT id, device_name, push_subscription
       FROM end_user_devices
      WHERE tenant_id = $1 AND end_user_id = $2
        AND status = 'active' AND revoked_at IS NULL
        AND device_type = 'mobile' AND push_subscription IS NOT NULL AND public_key IS NOT NULL`,
    [tenantId, userId]
  );
  return devices.rows;
}

export async function getPushChallengeForPoll({ challengeId, tokenHash, tenantId }) {
  const op = await beginOperation();
  const { client } = op;
  try {
    const result = await client.query(
      `SELECT c.status, c.purpose, c.expires_at, u.id AS user_id, u.email
         FROM end_user_login_challenges c
         JOIN end_users u ON u.id = c.end_user_id
         JOIN tenants t ON t.id = c.tenant_id
        WHERE c.id = $1 AND c.token_hash = $2 AND c.tenant_id = $3
          AND u.status = 'active' AND t.status = 'active' AND t.push_enabled
        FOR UPDATE OF c`,
      [challengeId, tokenHash, tenantId]
    );
    const challenge = result.rows[0];
    if (!challenge) {
      await op.commit();
      return null;
    }
    if (challenge.status === 'pending' && new Date(challenge.expires_at) <= new Date()) {
      await client.query(
        `UPDATE end_user_login_challenges SET status = 'expired'
          WHERE id = $1 AND status = 'pending' AND expires_at <= NOW()`,
        [challengeId]
      );
      challenge.status = 'expired';
    } else if (challenge.status === 'approved') {
      await client.query(`UPDATE end_user_login_challenges SET status = 'consumed' WHERE id = $1`, [
        challengeId,
      ]);
      challenge.status = 'approved';
    }
    await op.commit();
    return challenge;
  } catch (error) {
    await op.rollback();
    throw error;
  } finally {
    op.release();
  }
}

export async function getPushChallengeForResponse(challengeId, deviceId) {
  const result = await requestDb().query(
    `SELECT c.id, c.tenant_id, c.end_user_id, c.nonce, c.challenge_number,
            c.challenge_options, c.verification_mode, c.purpose, c.status, c.expires_at,
            u.email, d.public_key, d.device_name
       FROM end_user_login_challenges c
       JOIN end_users u ON u.id = c.end_user_id
       JOIN tenants t ON t.id = c.tenant_id
       JOIN end_user_devices d ON d.end_user_id = c.end_user_id
      WHERE c.id = $1 AND d.id = $2 AND d.tenant_id = c.tenant_id
        AND c.status = 'pending' AND c.expires_at > NOW()
        AND u.status = 'active' AND u.two_factor_enabled = true
        AND t.status = 'active' AND t.push_enabled AND d.status = 'active' AND d.revoked_at IS NULL AND d.device_type = 'mobile'`,
    [challengeId, deviceId]
  );
  return result.rows[0] || null;
}

export async function getDeviceForProof(deviceId) {
  const result = await requestDb().query(
    `SELECT d.id, d.tenant_id, d.end_user_id, d.public_key, u.email, d.revoked_at, d.push_subscription->>'numberEntry' AS number_entry,
            (u.status='active' AND u.two_factor_enabled AND t.status='active'
             AND t.push_enabled AND d.status='active') AS can_poll
       FROM end_user_devices d
       JOIN end_users u ON u.id = d.end_user_id
       JOIN tenants t ON t.id = d.tenant_id
      WHERE d.id = $1 AND d.device_type='mobile'`,
    [deviceId]
  );
  return result.rows[0] || null;
}

export async function setEntryCapability(deviceId, supported) {
  await requestDb().query(
    `UPDATE end_user_devices SET push_subscription=jsonb_set(push_subscription,'{numberEntry}',to_jsonb($2::boolean))
       WHERE id=$1 AND revoked_at IS NULL AND push_subscription IS NOT NULL`,
    [deviceId,supported]
  );
}

export async function listPendingPushChallengesForUser(tenantId, userId, supportsEntry) {
  const result = await requestDb().query(
    `SELECT id, nonce, challenge_options, verification_mode, purpose, expires_at,
            request_ip, request_user_agent, request_location
       FROM end_user_login_challenges
      WHERE tenant_id = $1 AND end_user_id = $2
        AND status = 'pending' AND expires_at > NOW()
        AND (verification_mode='number_choice' OR $3::boolean)
      ORDER BY created_at DESC
      LIMIT 5`,
    [tenantId, userId, supportsEntry]
  );
  return result.rows;
}

export async function decidePushChallenge({ challengeId, deviceId, decision }) {
  const op = await beginOperation();
  const { client } = op;
  try {
    const result = await client.query(
      `UPDATE end_user_login_challenges
        SET status = $3, responded_by_device_id = $2, responded_at = NOW()
      WHERE id = $1 AND status = 'pending' AND expires_at > NOW()
        AND EXISTS (
          SELECT 1
            FROM end_user_devices d
            JOIN end_users u ON u.id = d.end_user_id
            JOIN tenants t ON t.id = d.tenant_id
           WHERE d.id = $2
             AND d.end_user_id = end_user_login_challenges.end_user_id
             AND d.tenant_id = end_user_login_challenges.tenant_id
             AND d.status = 'active' AND d.revoked_at IS NULL AND d.device_type = 'mobile'
             AND u.status = 'active' AND u.two_factor_enabled = true
             AND t.status = 'active' AND t.push_enabled
        )
      RETURNING tenant_id, end_user_id, purpose`,
      [challengeId, deviceId, decision]
    );
    if (!result.rowCount) {
      await op.rollback();
      return null;
    }
    const challenge = await client.query(`SELECT u.email FROM end_users u WHERE u.id = $1`, [
      result.rows[0].end_user_id,
    ]);
    await client.query(`UPDATE end_user_devices SET last_used_at = NOW() WHERE id = $1`, [
      deviceId,
    ]);
    if (result.rows[0].purpose !== 'test') {
      await recordWebhookEvent(client, {
        tenantId: result.rows[0].tenant_id,
        event: decision === 'approved' ? 'login.approved' : 'login.denied',
        data: {
          userId: result.rows[0].end_user_id,
          email: challenge.rows[0]?.email,
          deviceId,
          reason: decision === 'denied' ? 'user_denied_or_number_mismatch' : undefined,
        },
      });
    }
    await op.commit();
    return result.rows[0];
  } catch (error) {
    await op.rollback();
    throw error;
  } finally {
    op.release();
  }
}

export async function cancelPushChallenge(challengeId) {
  await requestDb().query(
    `UPDATE end_user_login_challenges SET status = 'cancelled'
      WHERE id = $1 AND status = 'pending'`,
    [challengeId]
  );
}

export async function usePollingFallback(deviceId) {
  await requestDb().query(
    `UPDATE end_user_devices SET push_subscription = jsonb_build_object('type','mobile_poll','numberEntry',push_subscription->'numberEntry')
      WHERE id=$1 AND revoked_at IS NULL AND push_subscription->>'type'='fcm'`,[deviceId]);
}

export async function replaceRecoveryCodes({ tenantId, userId, batchId, codeHashes }) {
  const op = await beginOperation();
  const { client } = op;
  try {
    const user = await client.query(
      `SELECT id, email, status FROM end_users WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
      [tenantId, userId]
    );
    if (!user.rowCount) {
      await op.rollback();
      return null;
    }
    if (user.rows[0].status !== 'active') {
      await op.rollback();
      return { disabled: true, email: user.rows[0].email };
    }

    const revoked = await client.query(
      `UPDATE end_user_recovery_codes
          SET revoked_at = NOW()
        WHERE tenant_id = $1
          AND end_user_id = $2
          AND used_at IS NULL
          AND revoked_at IS NULL`,
      [tenantId, userId]
    );

    const values = [];
    const placeholders = codeHashes.map((hash, index) => {
      const base = index * 5;
      values.push(crypto.randomUUID(), tenantId, userId, hash, batchId);
      return `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5})`;
    });

    const inserted = await client.query(
      `INSERT INTO end_user_recovery_codes (id, tenant_id, end_user_id, code_hash, batch_id)
       VALUES ${placeholders.join(', ')}
       RETURNING created_at`,
      values
    );

    await op.commit();
    return {
      email: user.rows[0].email,
      batchId,
      revokedPreviousCount: revoked.rowCount,
      createdAt: inserted.rows[0]?.created_at || new Date(),
    };
  } catch (error) {
    await op.rollback();
    throw error;
  } finally {
    op.release();
  }
}

export async function getRecoveryCodesStatus(tenantId, userId) {
  const result = await requestDb().query(
    `SELECT
       COUNT(*) FILTER (WHERE used_at IS NULL AND revoked_at IS NULL)::int AS remaining_count,
       COUNT(*) FILTER (WHERE revoked_at IS NULL)::int AS total_active,
       COUNT(*) FILTER (WHERE used_at IS NOT NULL)::int AS used_count,
       MAX(created_at) AS last_generated_at
     FROM end_user_recovery_codes
     WHERE tenant_id = $1 AND end_user_id = $2`,
    [tenantId, userId]
  );
  const row = result.rows[0];
  return {
    remainingCount: row?.remaining_count ?? 0,
    totalActive: row?.total_active ?? 0,
    usedCount: row?.used_count ?? 0,
    lastGeneratedAt: row?.last_generated_at || null,
  };
}

export async function consumeRecoveryCode({ tenantId, userId, codeHash }) {
  const op = await beginOperation();
  const { client } = op;
  try {
    const userResult = await client.query(
      `SELECT id, email, status, two_factor_enabled FROM end_users WHERE tenant_id = $1 AND id = $2 FOR SHARE`,
      [tenantId, userId]
    );
    const user = userResult.rows[0];
    if (!user) {
      await op.rollback();
      return { status: 'not_found' };
    }
    if (user.status !== 'active') {
      await op.rollback();
      return { status: 'disabled', email: user.email };
    }
    if (!user.two_factor_enabled) {
      await op.rollback();
      return { status: 'mfa_disabled', email: user.email };
    }

    const active = await client.query(
      `SELECT id, code_hash, batch_id
         FROM end_user_recovery_codes
        WHERE tenant_id = $1
          AND end_user_id = $2
          AND used_at IS NULL
          AND revoked_at IS NULL
        FOR UPDATE`,
      [tenantId, userId]
    );

    let matched = null;
    for (const row of active.rows) {
      if (safeCompareHex(codeHash, row.code_hash)) {
        matched = row;
      }
    }

    if (!matched) {
      await op.rollback();
      return { status: 'invalid', email: user.email };
    }

    const updated = await client.query(
      `UPDATE end_user_recovery_codes
          SET used_at = NOW()
        WHERE id = $1
          AND tenant_id = $2
          AND end_user_id = $3
          AND used_at IS NULL
          AND revoked_at IS NULL
        RETURNING id, batch_id`,
      [matched.id, tenantId, userId]
    );

    if (updated.rowCount !== 1) {
      await op.rollback();
      return { status: 'invalid', email: user.email };
    }

    const remainingResult = await client.query(
      `SELECT COUNT(*)::int AS remaining_count
         FROM end_user_recovery_codes
        WHERE tenant_id = $1
          AND end_user_id = $2
          AND used_at IS NULL
          AND revoked_at IS NULL`,
      [tenantId, userId]
    );
    const remainingCount = remainingResult.rows[0]?.remaining_count ?? 0;

    await recordWebhookEvent(client, {
      tenantId,
      event: 'login.approved',
      data: {
        userId,
        email: user.email,
        method: 'recovery_code',
        remainingRecoveryCodes: remainingCount,
      },
    });

    await op.commit();
    return {
      status: 'consumed',
      email: user.email,
      codeId: updated.rows[0].id,
      batchId: updated.rows[0].batch_id,
      remainingCount,
    };
  } catch (error) {
    await op.rollback();
    throw error;
  } finally {
    op.release();
  }
}

export async function listTrustedDevices(tenantId, userId) {
  const result = await requestDb().query(
    `SELECT id, device_label, ip_address, user_agent, expires_at, last_used_at, revoked_at, created_at
       FROM end_user_trusted_devices
      WHERE tenant_id = $1 AND end_user_id = $2
      ORDER BY (revoked_at IS NULL AND expires_at > NOW()) DESC,
               last_used_at DESC,
               created_at DESC
      LIMIT 50`,
    [tenantId, userId]
  );
  return result.rows;
}

export async function revokeTrustedDevice(tenantId, userId, deviceId) {
  const result = await requestDb().query(
    `UPDATE end_user_trusted_devices
        SET revoked_at = NOW()
      WHERE tenant_id = $1
        AND end_user_id = $2
        AND id = $3
        AND revoked_at IS NULL
      RETURNING id, device_label`,
    [tenantId, userId, deviceId]
  );
  return result.rows[0] || null;
}

export async function issueTrustedDevice({
  id,
  tenantId,
  userId,
  tokenHash,
  deviceLabel,
  ipAddress,
  userAgent,
}) {
  const op = await beginOperation();
  const { client } = op;
  try {
    const scopeResult = await client.query(
      `SELECT u.id, u.email, u.status, u.two_factor_enabled,
              t.status AS tenant_status, t.trusted_device_policy
         FROM end_users u
         JOIN tenants t ON t.id = u.tenant_id
        WHERE u.tenant_id = $1 AND u.id = $2
        FOR UPDATE OF u`,
      [tenantId, userId]
    );
    const scope = scopeResult.rows[0];
    if (!scope) {
      await op.rollback();
      return { status: 'not_found' };
    }
    if (scope.tenant_status !== 'active' || scope.status !== 'active') {
      await op.rollback();
      return { status: 'user_disabled', email: scope.email };
    }
    if (!scope.two_factor_enabled) {
      await op.rollback();
      return { status: 'mfa_disabled', email: scope.email };
    }

    const policy = normalizeTrustedDevicePolicy(scope.trusted_device_policy);
    if (!policy.enabled) {
      await op.rollback();
      return { status: 'policy_disabled', email: scope.email };
    }

    const activeResult = await client.query(
      `SELECT id, last_used_at, created_at
         FROM end_user_trusted_devices
        WHERE tenant_id = $1
          AND end_user_id = $2
          AND revoked_at IS NULL
          AND expires_at > NOW()
        ORDER BY last_used_at ASC, created_at ASC, id ASC
        FOR UPDATE`,
      [tenantId, userId]
    );

    const toEvict = selectDevicesToEvict(activeResult.rows, policy.maxDevicesPerUser);
    if (toEvict.length > 0) {
      await client.query(
        `UPDATE end_user_trusted_devices
            SET revoked_at = NOW()
          WHERE tenant_id = $1
            AND end_user_id = $2
            AND id = ANY($3::uuid[])
            AND revoked_at IS NULL`,
        [tenantId, userId, toEvict]
      );
    }

    const expiresAt = computeTrustedDeviceExpiry(policy.durationDays);
    const inserted = await client.query(
      `INSERT INTO end_user_trusted_devices (
         id, tenant_id, end_user_id, token_hash, device_label, ip_address, user_agent, expires_at
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING id, device_label, ip_address, expires_at, last_used_at, created_at`,
      [id, tenantId, userId, tokenHash, deviceLabel, ipAddress, userAgent, expiresAt]
    );

    await op.commit();
    return {
      status: 'issued',
      email: scope.email,
      device: inserted.rows[0],
      evictedCount: toEvict.length,
    };
  } catch (error) {
    await op.rollback();
    throw error;
  } finally {
    op.release();
  }
}

export async function verifyAndTouchTrustedDevice({ tenantId, userId, tokenHash }) {
  const op = await beginOperation();
  const { client } = op;
  try {
    const scopeResult = await client.query(
      `SELECT u.id, u.email, u.status, u.two_factor_enabled,
              t.status AS tenant_status, t.trusted_device_policy
         FROM end_users u
         JOIN tenants t ON t.id = u.tenant_id
        WHERE u.tenant_id = $1 AND u.id = $2`,
      [tenantId, userId]
    );
    const scope = scopeResult.rows[0];
    if (!scope) {
      await op.rollback();
      return { trusted: false, reason: 'invalid_token', email: null };
    }
    if (scope.tenant_status !== 'active') {
      await op.rollback();
      return { trusted: false, reason: 'policy_disabled', email: scope.email };
    }

    const deviceResult = await client.query(
      `SELECT id, tenant_id, end_user_id, token_hash, device_label, expires_at, revoked_at
         FROM end_user_trusted_devices
        WHERE tenant_id = $1
          AND end_user_id = $2
          AND token_hash = $3
        FOR UPDATE`,
      [tenantId, userId, tokenHash]
    );
    const device = deviceResult.rows[0] || null;

    const decision = evaluateTrustedDeviceVerification({
      policy: scope.trusted_device_policy,
      tenantId,
      userId,
      user: {
        status: scope.status,
        two_factor_enabled: scope.two_factor_enabled,
      },
      device,
      tokenHash,
    });

    if (!decision.trusted) {
      await op.rollback();
      return { ...decision, email: scope.email };
    }

    const updated = await client.query(
      `UPDATE end_user_trusted_devices
          SET last_used_at = NOW()
        WHERE id = $1
          AND tenant_id = $2
          AND end_user_id = $3
          AND revoked_at IS NULL
          AND expires_at > NOW()
        RETURNING id, device_label, expires_at, last_used_at`,
      [device.id, tenantId, userId]
    );

    if (updated.rowCount !== 1) {
      await op.rollback();
      return { trusted: false, reason: 'invalid_token', email: scope.email };
    }

    await op.commit();
    return {
      trusted: true,
      deviceId: updated.rows[0].id,
      expiresAt: updated.rows[0].expires_at,
      deviceLabel: updated.rows[0].device_label || null,
      email: scope.email,
    };
  } catch (error) {
    await op.rollback();
    throw error;
  } finally {
    op.release();
  }
}

export async function listPasskeys(tenantId, userId) {
  const result = await requestDb().query(
    `SELECT id, credential_id, cose_alg, sign_count, transports, device_label,
            aaguid, backup_eligible, backup_state, last_used_at, created_at
       FROM end_user_passkeys
      WHERE tenant_id = $1 AND end_user_id = $2 AND revoked_at IS NULL
      ORDER BY created_at DESC`,
    [tenantId, userId]
  );
  return result.rows;
}

export async function findActivePasskeyByCredentialId(tenantId, userId, credentialId) {
  const result = await requestDb().query(
    `SELECT id, tenant_id, end_user_id, credential_id, public_key_spki, cose_alg,
            sign_count, transports, device_label, aaguid, backup_eligible, backup_state,
            last_used_at, created_at
       FROM end_user_passkeys
      WHERE tenant_id = $1
        AND end_user_id = $2
        AND credential_id = $3
        AND revoked_at IS NULL
      LIMIT 1`,
    [tenantId, userId, credentialId]
  );
  return result.rows[0] || null;
}

export async function revokePasskey(tenantId, userId, passkeyId) {
  const op = await beginOperation();
  const { client } = op;
  try {
    const result = await client.query(
      `UPDATE end_user_passkeys
          SET revoked_at = NOW()
        WHERE tenant_id = $1
          AND end_user_id = $2
          AND id = $3
          AND revoked_at IS NULL
        RETURNING id, credential_id, device_label`,
      [tenantId, userId, passkeyId]
    );
    if (!result.rowCount) {
      await op.rollback();
      return null;
    }
    await client.query(`SELECT refresh_auth_factors($1, $2)`, [tenantId, userId]);
    await client.query(
      `UPDATE end_users SET updated_at = NOW()
        WHERE tenant_id = $1 AND id = $2`,
      [tenantId, userId]
    );
    await op.commit();
    return result.rows[0];
  } catch (error) {
    await op.rollback();
    throw error;
  } finally {
    op.release();
  }
}

export async function createWebAuthnChallenge({
  id,
  tenantId,
  userId,
  purpose,
  challenge,
  rpId,
  expectedOrigin,
  expiresAt,
}) {
  const result = await requestDb().query(
    `INSERT INTO end_user_webauthn_challenges (
       id, tenant_id, end_user_id, purpose, challenge, rp_id, expected_origin, expires_at
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     RETURNING id, purpose, challenge, rp_id, expected_origin, expires_at, created_at`,
    [id, tenantId, userId, purpose, challenge, rpId, expectedOrigin, expiresAt]
  );
  return result.rows[0];
}

export async function consumeWebAuthnChallenge({ tenantId, userId, challengeId, purpose }) {
  const result = await requestDb().query(
    `UPDATE end_user_webauthn_challenges
        SET consumed_at = NOW()
      WHERE id = $1
        AND tenant_id = $2
        AND end_user_id = $3
        AND purpose = $4
        AND consumed_at IS NULL
        AND expires_at > NOW()
      RETURNING id, challenge, rp_id, expected_origin, expires_at`,
    [challengeId, tenantId, userId, purpose]
  );
  return result.rows[0] || null;
}

export async function createPasskey({
  id,
  tenantId,
  userId,
  credentialId,
  publicKeySpki,
  coseAlg,
  signCount,
  transports,
  deviceLabel,
  aaguid,
  backupEligible,
  backupState,
}) {
  const op = await beginOperation();
  const { client } = op;
  try {
    const userResult = await client.query(
      `SELECT id, email, status FROM end_users WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
      [tenantId, userId]
    );
    const user = userResult.rows[0];
    if (!user) {
      await op.rollback();
      return { status: 'not_found' };
    }
    if (user.status !== 'active') {
      await op.rollback();
      return { status: 'user_disabled', email: user.email };
    }

    const inserted = await client.query(
      `INSERT INTO end_user_passkeys (
         id, tenant_id, end_user_id, credential_id, public_key_spki, cose_alg,
         sign_count, transports, device_label, aaguid, backup_eligible, backup_state
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::text[], $9, $10, $11, $12)
       RETURNING id, credential_id, cose_alg, sign_count, transports, device_label,
                 aaguid, backup_eligible, backup_state, last_used_at, created_at`,
      [
        id,
        tenantId,
        userId,
        credentialId,
        publicKeySpki,
        coseAlg,
        signCount,
        transports,
        deviceLabel,
        aaguid,
        Boolean(backupEligible),
        Boolean(backupState),
      ]
    );

    await client.query(`SELECT refresh_auth_factors($1, $2)`, [tenantId, userId]);
    await client.query(
      `UPDATE end_users SET updated_at = NOW()
        WHERE tenant_id = $1 AND id = $2`,
      [tenantId, userId]
    );

    await op.commit();
    return {
      status: 'created',
      email: user.email,
      passkey: inserted.rows[0],
    };
  } catch (error) {
    await op.rollback();
    throw error;
  } finally {
    op.release();
  }
}

export async function recordPasskeyAuthentication({
  tenantId,
  userId,
  passkeyId,
  newSignCount,
  backupEligible,
  backupState,
  email,
}) {
  const op = await beginOperation();
  const { client } = op;
  try {
    const updated = await client.query(
      `UPDATE end_user_passkeys
          SET sign_count = $4,
              backup_eligible = $5,
              backup_state = $6,
              last_used_at = NOW()
        WHERE id = $1
          AND tenant_id = $2
          AND end_user_id = $3
          AND revoked_at IS NULL
        RETURNING id, credential_id, cose_alg, sign_count, transports, device_label,
                  backup_eligible, backup_state, last_used_at, created_at`,
      [
        passkeyId,
        tenantId,
        userId,
        newSignCount,
        Boolean(backupEligible),
        Boolean(backupState),
      ]
    );
    if (updated.rowCount !== 1) {
      await op.rollback();
      return null;
    }

    await recordWebhookEvent(client, {
      tenantId,
      event: 'login.approved',
      data: {
        userId,
        email,
        method: 'passkey',
        passkeyId,
      },
    });

    await op.commit();
    return updated.rows[0];
  } catch (error) {
    await op.rollback();
    throw error;
  } finally {
    op.release();
  }
}
