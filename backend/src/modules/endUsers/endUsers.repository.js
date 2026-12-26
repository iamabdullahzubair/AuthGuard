import crypto from 'node:crypto';
import { requestDb, beginOperation } from '../../db/requestTransaction.js';
import { recordWebhookEvent } from '../webhooks/webhookEventService.js';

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
      `SELECT u.id, u.external_id, u.email, u.status, u.two_factor_enabled, u.created_at, u.updated_at,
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
    `SELECT u.id, u.tenant_id, u.external_id, u.email, u.status, u.two_factor_enabled, u.created_at, u.updated_at,
            t.name AS tenant_name, t.auth_policy, t.push_enabled, t.verification_mode, t.allow_push_mode_downgrade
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

    if (status === 'disabled') {
      await client.query(
        `UPDATE end_user_devices
         SET status = 'revoked', revoked_at = NOW()
         WHERE end_user_id = $1 AND revoked_at IS NULL`,
        [userId]
      );
      await client.query(
        `UPDATE end_user_enrollments
            SET completed_at = COALESCE(completed_at, NOW())
          WHERE tenant_id = $1 AND end_user_id = $2 AND completed_at IS NULL`,
        [tenantId, userId]
      );
      await client.query(
        `UPDATE end_user_login_challenges SET status = 'cancelled'
          WHERE tenant_id = $1 AND end_user_id = $2 AND status = 'pending'`,
        [tenantId, userId]
      );
    }

    await client.query('SELECT refresh_auth_factors($1,$2)', [tenantId,userId]);
    const updated=await client.query('SELECT * FROM end_users WHERE tenant_id=$1 AND id=$2',[tenantId,userId]);
    await op.commit();
    return updated.rows[0];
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
    `SELECT e.*, u.email, u.status AS user_status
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
    };
  } catch (error) {
    await op.rollback();
    throw error;
  } finally {
    op.release();
  }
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
  expiresAt,
  requestIp = null,
  requestUserAgent = null,
  requestLocation = null,
}) {
  const result = await requestDb().query(
    `INSERT INTO end_user_login_challenges (
       id, tenant_id, end_user_id, token_hash, nonce, challenge_number, challenge_options,
       verification_mode, expires_at, request_ip, request_user_agent, request_location
     )
     SELECT $1, u.tenant_id, u.id, $4, $5, $6, $7::jsonb, $8, $9, $10, $11, $12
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
      expiresAt,
      requestIp,
      requestUserAgent,
      requestLocation,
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
      `SELECT c.status, c.expires_at, u.id AS user_id, u.email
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
            c.challenge_options, c.verification_mode, c.status, c.expires_at,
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
    `SELECT id, nonce, challenge_options, verification_mode, expires_at,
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
      RETURNING tenant_id, end_user_id`,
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
