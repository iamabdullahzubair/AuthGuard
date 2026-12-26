import { pool } from '../../db/pool.js';
import { getClientContext } from '../../common/clientContext.js';
import { recordAuditEvent } from '../audit/audit.service.js';

export async function getTenantSettings(tenantId) {
  const result = await pool.query(
    `SELECT id, name, slug, status, tier, branding, verification_mode, allow_push_mode_downgrade, push_policy_version,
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
