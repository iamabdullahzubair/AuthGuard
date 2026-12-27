import { pool } from '../../db/pool.js';
import { getClientContext } from '../../common/clientContext.js';
import { recordAuditEvent } from '../audit/audit.service.js';

export async function getTenantSettings(tenantId) {
  const result = await pool.query(
    `SELECT id, name, slug, status, tier, branding, verification_mode, allow_push_mode_downgrade, push_policy_version,
            adaptive_mfa_policy, adaptive_mfa_version,
            mfa_bombing_policy, mfa_bombing_version,
            trusted_device_policy, trusted_device_version,
            auth_policy, push_enabled, created_at
       FROM tenants WHERE id = $1`,
    [tenantId]
  );
  return result.rows[0] || null;
}

export async function updateTenantBranding({ tenantId, changes, actor, ipAddress, userAgent }) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const currentResult = await client.query(
      `SELECT branding FROM tenants WHERE id = $1 FOR UPDATE`,
      [tenantId]
    );
    if (!currentResult.rowCount) {
      await client.query('ROLLBACK');
      return null;
    }
    const current = currentResult.rows[0];
    const branding = { ...(current.branding || {}), ...(changes.branding || {}) };
    const updated = await client.query(
      `UPDATE tenants
          SET branding = $2::jsonb, updated_at = NOW()
        WHERE id = $1
        RETURNING id, name, slug, status, tier, branding, verification_mode, allow_push_mode_downgrade, created_at`,
      [tenantId, JSON.stringify(branding)]
    );
    await recordAuditEvent(
      {
        tenantId,
        actorId: actor.id,
        actorEmail: actor.email,
        actorRole: actor.isSuperAdmin ? 'super_admin' : actor.role,
        actorIsSuperAdmin: Boolean(actor.isSuperAdmin),
        event: 'TENANT_BRANDING_UPDATED',
        ipAddress,
        userAgent,
        metadata: {
          before: { branding: current.branding },
          after: { branding },
        },
      },
      client
    );
    await client.query('COMMIT');
    return updated.rows[0];
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export async function updateVerification(req, input) {
  const client = await pool.connect();
  const tenantId = req.tenant.id;
  try {
    await client.query('BEGIN');
    const {
      rows: [current],
    } = await client.query(
      'SELECT verification_mode, allow_push_mode_downgrade, push_policy_version, push_enabled FROM tenants WHERE id=$1 FOR UPDATE',
      [tenantId]
    );
    if (!current || !current.push_enabled || current.push_policy_version !== input.version) {
      await client.query('ROLLBACK');
      return current && !current.push_enabled ? 'disabled' : null;
    }
    await client.query(
      `UPDATE tenants SET verification_mode=$2, allow_push_mode_downgrade=$3,
       push_policy_version=push_policy_version+1, updated_at=NOW() WHERE id=$1`,
      [tenantId, input.verificationMode, input.allowPushModeDowngrade]
    );
    const context = getClientContext(req);
    const after = { ...input, version: input.version + 1 };
    await recordAuditEvent(
      {
        tenantId,
        actorId: req.member.id,
        actorEmail: req.member.email,
        actorRole: req.member.role,
        event: 'TENANT_PUSH_VERIFICATION_UPDATED',
        ipAddress: context.ipAddress,
        userAgent: context.userAgent,
        metadata: { before: current, after },
      },
      client
    );
    await client.query('COMMIT');
    return after;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export async function updateAdaptiveMfaPolicy(req, policy, expectedVersion) {
  const client = await pool.connect();
  const tenantId = req.tenant.id;
  try {
    await client.query('BEGIN');
    const {
      rows: [current],
    } = await client.query(
      'SELECT adaptive_mfa_policy, adaptive_mfa_version FROM tenants WHERE id = $1 FOR UPDATE',
      [tenantId]
    );
    if (!current) {
      await client.query('ROLLBACK');
      return null;
    }
    const currentVersion = Number(current.adaptive_mfa_version);
    if (expectedVersion !== undefined && currentVersion !== expectedVersion) {
      await client.query('ROLLBACK');
      return { conflict: true, currentVersion };
    }
    const {
      rows: [updated],
    } = await client.query(
      `UPDATE tenants
          SET adaptive_mfa_policy = $2::jsonb,
              adaptive_mfa_version = adaptive_mfa_version + 1,
              updated_at = NOW()
        WHERE id = $1
        RETURNING adaptive_mfa_version`,
      [tenantId, JSON.stringify(policy)]
    );
    const nextVersion = Number(updated.adaptive_mfa_version);
    const context = getClientContext(req);
    await recordAuditEvent(
      {
        tenantId,
        actorId: req.member.id,
        actorEmail: req.member.email,
        actorRole: req.member.role,
        event: 'TENANT_ADAPTIVE_MFA_UPDATED',
        ipAddress: context.ipAddress,
        userAgent: context.userAgent,
        metadata: {
          before: current.adaptive_mfa_policy,
          after: policy,
          version: nextVersion,
        },
      },
      client
    );
    await client.query('COMMIT');
    return { policy, version: nextVersion };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export async function updateMfaBombingPolicy(req, policy, expectedVersion) {
  const client = await pool.connect();
  const tenantId = req.tenant.id;
  try {
    await client.query('BEGIN');
    const {
      rows: [current],
    } = await client.query(
      'SELECT mfa_bombing_policy, mfa_bombing_version FROM tenants WHERE id = $1 FOR UPDATE',
      [tenantId]
    );
    if (!current) {
      await client.query('ROLLBACK');
      return null;
    }
    const currentVersion = Number(current.mfa_bombing_version);
    if (expectedVersion !== undefined && currentVersion !== expectedVersion) {
      await client.query('ROLLBACK');
      return { conflict: true, currentVersion };
    }
    const {
      rows: [updated],
    } = await client.query(
      `UPDATE tenants
          SET mfa_bombing_policy = $2::jsonb,
              mfa_bombing_version = mfa_bombing_version + 1,
              updated_at = NOW()
        WHERE id = $1
        RETURNING mfa_bombing_version`,
      [tenantId, JSON.stringify(policy)]
    );
    const nextVersion = Number(updated.mfa_bombing_version);
    const context = getClientContext(req);
    await recordAuditEvent(
      {
        tenantId,
        actorId: req.member.id,
        actorEmail: req.member.email,
        actorRole: req.member.role,
        event: 'TENANT_MFA_BOMBING_POLICY_UPDATED',
        ipAddress: context.ipAddress,
        userAgent: context.userAgent,
        metadata: {
          before: current.mfa_bombing_policy,
          after: policy,
          version: nextVersion,
        },
      },
      client
    );
    await client.query('COMMIT');
    return { policy, version: nextVersion };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export async function updateTrustedDevicePolicy(req, policy, expectedVersion) {
  const client = await pool.connect();
  const tenantId = req.tenant.id;
  try {
    await client.query('BEGIN');
    const {
      rows: [current],
    } = await client.query(
      'SELECT trusted_device_policy, trusted_device_version FROM tenants WHERE id = $1 FOR UPDATE',
      [tenantId]
    );
    if (!current) {
      await client.query('ROLLBACK');
      return null;
    }
    const currentVersion = Number(current.trusted_device_version);
    if (expectedVersion !== undefined && currentVersion !== expectedVersion) {
      await client.query('ROLLBACK');
      return { conflict: true, currentVersion };
    }
    const {
      rows: [updated],
    } = await client.query(
      `UPDATE tenants
          SET trusted_device_policy = $2::jsonb,
              trusted_device_version = trusted_device_version + 1,
              updated_at = NOW()
        WHERE id = $1
        RETURNING trusted_device_version`,
      [tenantId, JSON.stringify(policy)]
    );
    const nextVersion = Number(updated.trusted_device_version);
    const context = getClientContext(req);
    await recordAuditEvent(
      {
        tenantId,
        actorId: req.member.id,
        actorEmail: req.member.email,
        actorRole: req.member.role,
        event: 'TENANT_TRUSTED_DEVICE_POLICY_UPDATED',
        ipAddress: context.ipAddress,
        userAgent: context.userAgent,
        metadata: {
          before: current.trusted_device_policy,
          after: policy,
          version: nextVersion,
        },
      },
      client
    );
    await client.query('COMMIT');
    return { policy, version: nextVersion };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export async function listSecurityAlerts(tenantId, { status, limit = 25, offset = 0 }) {
  const params = [tenantId];
  let where = 'a.tenant_id = $1';
  if (status) {
    params.push(status);
    where += ` AND a.status = $${params.length}`;
  }
  const listParams = [...params, limit, offset];
  const [rows, count] = await Promise.all([
    pool.query(
      `SELECT a.id, a.tenant_id, a.end_user_id, u.email AS end_user_email,
              a.alert_type, a.severity, a.status, a.details,
              a.acknowledged_by, a.acknowledged_at, a.created_at
         FROM security_alerts a
         LEFT JOIN end_users u ON u.id = a.end_user_id AND u.tenant_id = a.tenant_id
        WHERE ${where}
        ORDER BY a.created_at DESC, a.id DESC
        LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      listParams
    ),
    pool.query(`SELECT COUNT(*)::int AS total FROM security_alerts a WHERE ${where}`, params),
  ]);
  return { alerts: rows.rows, total: count.rows[0].total };
}

export async function updateSecurityAlertStatus(req, { alertId, status }) {
  const client = await pool.connect();
  const tenantId = req.tenant.id;
  try {
    await client.query('BEGIN');
    const existing = await client.query(
      `SELECT a.id, a.status, a.end_user_id, u.email AS end_user_email, a.alert_type, a.severity
         FROM security_alerts a
         LEFT JOIN end_users u ON u.id = a.end_user_id AND u.tenant_id = a.tenant_id
        WHERE a.tenant_id = $1 AND a.id = $2
        FOR UPDATE OF a`,
      [tenantId, alertId]
    );
    if (!existing.rowCount) {
      await client.query('ROLLBACK');
      return null;
    }
    const before = existing.rows[0];
    const shouldStampAck = status === 'acknowledged' || status === 'resolved';
    const updated = await client.query(
      `UPDATE security_alerts
          SET status = $3,
              acknowledged_by = CASE WHEN $4 THEN $5::uuid ELSE NULL END,
              acknowledged_at = CASE WHEN $4 THEN COALESCE(acknowledged_at, NOW()) ELSE NULL END
        WHERE tenant_id = $1 AND id = $2
        RETURNING id, tenant_id, end_user_id, alert_type, severity, status, details,
                  acknowledged_by, acknowledged_at, created_at`,
      [tenantId, alertId, status, shouldStampAck, req.member.id]
    );
    const context = getClientContext(req);
    await recordAuditEvent(
      {
        tenantId,
        actorId: req.member.id,
        actorEmail: req.member.email,
        actorRole: req.member.role,
        targetEmail: before.end_user_email || undefined,
        event: 'SECURITY_ALERT_UPDATED',
        ipAddress: context.ipAddress,
        userAgent: context.userAgent,
        metadata: {
          alertId,
          alertType: before.alert_type,
          beforeStatus: before.status,
          afterStatus: status,
        },
      },
      client
    );
    await client.query('COMMIT');
    return {
      ...updated.rows[0],
      end_user_email: before.end_user_email || null,
    };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export async function getTenantStats(tenantId) {
  const [users, devices, keys, hooks, challenges, activity] = await Promise.all([
    pool.query(
      `SELECT COUNT(*)::int AS total,
              COUNT(*) FILTER (WHERE status = 'active')::int AS active,
              COUNT(*) FILTER (WHERE status = 'disabled')::int AS disabled,
              COUNT(*) FILTER (WHERE two_factor_enabled)::int AS protected
         FROM end_users WHERE tenant_id = $1`,
      [tenantId]
    ),
    pool.query(
      `SELECT COUNT(*)::int AS total FROM end_user_devices
        WHERE tenant_id = $1 AND device_type = 'mobile' AND status = 'active' AND revoked_at IS NULL`,
      [tenantId]
    ),
    pool.query(
      `SELECT COUNT(*)::int AS total FROM api_keys
        WHERE tenant_id = $1 AND is_active = true AND revoked_at IS NULL`,
      [tenantId]
    ),
    pool.query(
      `SELECT COUNT(*)::int AS total FROM tenant_webhooks
        WHERE tenant_id = $1 AND is_active = true`,
      [tenantId]
    ),
    pool.query(
      `SELECT COUNT(*)::int AS total,
              COUNT(*) FILTER (WHERE status = 'approved')::int AS approved,
              COUNT(*) FILTER (WHERE status = 'denied')::int AS denied,
              COUNT(*) FILTER (WHERE status = 'pending' AND expires_at > NOW())::int AS pending
         FROM end_user_login_challenges
        WHERE tenant_id = $1 AND created_at >= NOW() - INTERVAL '30 days'`,
      [tenantId]
    ),
    pool.query(
      `SELECT id, event, target_email, outcome, ip_address, created_at, metadata
         FROM audit_logs
        WHERE tenant_id = $1
          AND event IN (
            'END_USER_PUSH_LOGIN_REQUESTED', 'END_USER_PUSH_LOGIN_APPROVED',
            'END_USER_PUSH_LOGIN_DENIED', 'END_USER_PUSH_LOGIN_RESPONSE_FAILED',
            'END_USER_TOTP_VERIFIED', 'END_USER_TOTP_VERIFICATION_FAILED'
          )
        ORDER BY created_at DESC LIMIT 10`,
      [tenantId]
    ),
  ]);
  const challenge = challenges.rows[0];
  const completed = challenge.approved + challenge.denied;
  return {
    users: users.rows[0],
    activeDevices: devices.rows[0].total,
    activeApiKeys: keys.rows[0].total,
    activeWebhooks: hooks.rows[0].total,
    pushLogin: {
      last30Days: challenge.total,
      approved: challenge.approved,
      denied: challenge.denied,
      pending: challenge.pending,
      approvalRate: completed ? Math.round((challenge.approved / completed) * 100) : null,
    },
    recentActivity: activity.rows,
  };
}

export async function setPolicy(req, policy, push) {
  const tenantId = req.tenant.id;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const {
      rows: [before],
    } = await client.query('SELECT auth_policy,push_enabled FROM tenants WHERE id=$1 FOR UPDATE', [
      tenantId,
    ]);
    await client.query(
      'UPDATE tenants SET auth_policy=$2, push_enabled=$3, updated_at=NOW() WHERE id=$1',
      [tenantId, policy, push]
    );
    await client.query(
      `UPDATE end_user_enrollments SET completed_at=NOW()
      WHERE tenant_id=$1 AND completed_at IS NULL AND
      (($2='mobile' AND mode='authenticator') OR ($2='external' AND mode='authguard_mobile'))`,
      [tenantId, policy]
    );
    if (!push)
      await client.query(
        `UPDATE end_user_login_challenges SET status='cancelled'
      WHERE tenant_id=$1 AND status IN ('pending','approved')`,
        [tenantId]
      );
    await client.query('SELECT refresh_auth_factors($1,NULL)', [tenantId]);
    const clientMeta = getClientContext(req);
    await recordAuditEvent(
      {
        tenantId,
        actorId: req.member.id,
        actorEmail: req.member.email,
        actorRole: req.member.role,
        event: 'TENANT_AUTH_POLICY_UPDATED',
        ipAddress: clientMeta.ipAddress,
        userAgent: clientMeta.userAgent,
        metadata: {
          before,
          after: { auth_policy: policy, push_enabled: push },
          ...(clientMeta.location ? { location: clientMeta.location } : {}),
        },
      },
      client
    );
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
