import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { app } from '../src/app.js';
import { pool } from '../src/db/pool.js';
import { closeRedis, connectRedis } from '../src/infra/redis/redisClient.js';

after(async () => {
  await closeRedis();
  await pool.end();
});

const uuid = () => crypto.randomUUID();

test('Super Admin tenant lifecycle, owner recovery, impersonation, analytics and system health', async () => {
  const suffix = uuid();
  const slug = `admin-e2e-${suffix.slice(0, 8)}`;
  let superAdminId;
  let superAdminEmail;
  let createdSuperAdmin = false;
  const sessionId = uuid();
  const token = crypto.randomBytes(32).toString('hex');
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  let server;
  let base;
  let createdTenantIdForCleanup = null;

  try {
    await connectRedis();
    const existingSuperAdmin = await pool.query(
      `SELECT id, email FROM tenant_members WHERE is_super_admin = true LIMIT 1`
    );
    if (existingSuperAdmin.rowCount) {
      superAdminId = existingSuperAdmin.rows[0].id;
      superAdminEmail = existingSuperAdmin.rows[0].email;
    } else {
      superAdminId = uuid();
      superAdminEmail = `super-${suffix}@example.invalid`;
      await pool.query(
        `INSERT INTO tenant_members(id, email, password_hash, role, is_super_admin)
         VALUES($1, $2, 'test-only-hash', 'super_admin', true)`,
        [superAdminId, superAdminEmail]
      );
      createdSuperAdmin = true;
    }
    await pool.query(
      `INSERT INTO auth_sessions(id, member_id, token_hash, expires_at, device_name, device_type)
       VALUES($1, $2, $3, NOW() + INTERVAL '1 hour', 'e2e admin', 'web')`,
      [sessionId, superAdminId, tokenHash]
    );
    server = app.listen(0, '127.0.0.1');
    await new Promise((resolve, reject) => {
      server.once('listening', resolve);
      server.once('error', reject);
    });
    base = `http://127.0.0.1:${server.address().port}/api/v2`;
    let adminToken = token;
    const headers = () => ({
      Authorization: `Bearer ${adminToken}`,
      'Content-Type': 'application/json',
    });

    const analytics = await fetch(`${base}/super-admin/overview`, { headers: headers() });
    assert.equal(analytics.status, 200);
    assert.ok((await analytics.json()).data.tenants.total >= 0);
    const health = await fetch(`${base}/super-admin/system-health`, { headers: headers() });
    assert.equal(health.status, 200);
    const healthData = (await health.json()).data;
    assert.equal(healthData.components.postgres.status, 'healthy');
    assert.equal(healthData.components.redis.status, 'healthy');

    const createdResponse = await fetch(`${base}/super-admin/tenants`, {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({
        name: 'Super Admin E2E',
        slug,
        ownerEmail: `owner-${suffix}@example.invalid`,
        initialPassword: 'Initial-E2E-Password-2026!',
        tier: 'developer',
      }),
    });
    const createdBody = await createdResponse.json();
    assert.equal(createdResponse.status, 201, JSON.stringify(createdBody));
    assert.equal(createdBody.data.ownerEmail, `owner-${suffix}@example.invalid`);
    const tenant = await pool.query('SELECT id FROM tenants WHERE slug = $1', [slug]);
    assert.equal(tenant.rowCount, 1);
    const createdTenantId = tenant.rows[0].id;
    createdTenantIdForCleanup = createdTenantId;

    const suspended = await fetch(`${base}/super-admin/tenants/${createdTenantId}`, {
      method: 'PATCH',
      headers: headers(),
      body: JSON.stringify({ status: 'suspended', tier: 'pro' }),
    });
    assert.equal(suspended.status, 200);
    assert.equal((await suspended.json()).data.tenant.status, 'suspended');
    const reactivated = await fetch(`${base}/super-admin/tenants/${createdTenantId}`, {
      method: 'PATCH',
      headers: headers(),
      body: JSON.stringify({ status: 'active' }),
    });
    assert.equal(reactivated.status, 200);

    const owner = await pool.query('SELECT id FROM tenant_members WHERE tenant_id = $1', [
      createdTenantId,
    ]);
    const ownerSessionId = uuid();
    await pool.query(
      `INSERT INTO auth_sessions(id, member_id, token_hash, expires_at)
       VALUES($1, $2, $3, NOW() + INTERVAL '1 hour')`,
      [ownerSessionId, owner.rows[0].id, crypto.createHash('sha256').update(uuid()).digest('hex')]
    );
    const reset = await fetch(
      `${base}/super-admin/tenants/${createdTenantId}/reset-owner-password`,
      {
        method: 'POST',
        headers: headers(),
        body: JSON.stringify({ newPassword: 'Reset-E2E-Password-2026!' }),
      }
    );
    assert.equal(reset.status, 200);
    assert.equal((await reset.json()).data.ownerEmail, `owner-${suffix}@example.invalid`);
    const ownerState = await pool.query(
      `SELECT member.must_change_password, session.revoked_at
         FROM tenant_members member JOIN auth_sessions session ON session.member_id = member.id
        WHERE member.id = $1 AND session.id = $2`,
      [owner.rows[0].id, ownerSessionId]
    );
    assert.equal(ownerState.rows[0].must_change_password, true);
    assert.ok(ownerState.rows[0].revoked_at);

    const impersonate = await fetch(`${base}/auth/impersonate/${createdTenantId}`, {
      method: 'POST',
      headers: headers(),
      body: '{}',
    });
    assert.equal(impersonate.status, 200);
    const impersonation = (await impersonate.json()).data;
    adminToken = impersonation.token;
    const profile = await fetch(`${base}/auth/me`, { headers: headers() });
    const profileData = (await profile.json()).data;
    assert.equal(profile.status, 200);
    assert.equal(profileData.tenant.id, createdTenantId);
    assert.equal(profileData.member.isSuperAdmin, true);
    const exit = await fetch(`${base}/auth/exit-impersonation`, {
      method: 'POST',
      headers: headers(),
      body: '{}',
    });
    assert.equal(exit.status, 200);
    adminToken = (await exit.json()).data.token;
    const homeProfile = await fetch(`${base}/auth/me`, { headers: headers() });
    assert.equal((await homeProfile.json()).data.tenant, null);

    const audit = await pool.query(
      `SELECT event FROM audit_logs WHERE tenant_id = $1 OR actor_email = $2`,
      [createdTenantId, superAdminEmail]
    );
    const events = new Set(audit.rows.map((row) => row.event));
    for (const event of [
      'SUPER_ADMIN_TENANT_CREATED',
      'SUPER_ADMIN_TENANT_UPDATED',
      'SUPER_ADMIN_TENANT_OWNER_PASSWORD_RESET',
      'SUPER_ADMIN_IMPERSONATION_STARTED',
      'SUPER_ADMIN_IMPERSONATION_ENDED',
    ]) {
      assert.ok(events.has(event), `expected audit event ${event}`);
    }
  } finally {
    if (server) {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
    }
    if (createdTenantIdForCleanup) {
      await pool
        .query('DELETE FROM audit_logs WHERE tenant_id = $1', [createdTenantIdForCleanup])
        .catch(() => {});
    }
    await pool.query('DELETE FROM auth_sessions WHERE id = $1', [sessionId]).catch(() => {});
    if (createdTenantIdForCleanup) {
      await pool
        .query('DELETE FROM tenants WHERE id = $1', [createdTenantIdForCleanup])
        .catch(() => {});
    }
    if (createdSuperAdmin) {
      await pool.query('DELETE FROM tenant_members WHERE id = $1', [superAdminId]).catch(() => {});
    }
  }
});
