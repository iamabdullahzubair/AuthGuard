import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { pool } from '../src/db/pool.js';
import {
  createPasskey,
  revokePasskey,
  setUserStatus,
} from '../src/modules/endUsers/endUsers.repository.js';

const hasDb = Boolean(process.env.V2_DATABASE_URL);

after(async () => {
  await pool.end();
});

const uuid = () => crypto.randomUUID();

test(
  'P1.1 passkey MFA status consistency with refresh_auth_factors and trigger',
  { skip: hasDb ? false : 'V2_DATABASE_URL is not set' },
  async () => {
    const suffix = uuid();
    const tenantId = uuid();
    const userId = uuid();
    const passkeyId1 = uuid();
    const passkeyId2 = uuid();

    let seeded = false;
    try {
      await pool.query(
        `INSERT INTO tenants (id, name, slug, status, tier) VALUES ($1, $2, $3, 'active', 'test')`,
        [tenantId, 'MFA factor lifecycle test', `mfa-p11-${suffix}`]
      );
      seeded = true;
      await pool.query(
        `INSERT INTO end_users (id, tenant_id, email, status, two_factor_enabled)
         VALUES ($1, $2, $3, 'active', false)`,
        [userId, tenantId, `passkey-${suffix}@example.com`]
      );

      // Register passkey via repository (must rely on refresh_auth_factors)
      const created = await createPasskey({
        id: passkeyId1,
        tenantId,
        userId,
        credentialId: `cred-1-${suffix}`,
        publicKeySpki: 'MCowBQYDK2VwAyEAtest1',
        coseAlg: -7,
        signCount: 0,
        transports: ['internal'],
        deviceLabel: 'Laptop Touch ID',
        aaguid: null,
        backupEligible: true,
        backupState: true,
      });
      assert.equal(created.status, 'created');

      // Active passkey + calling refresh_auth_factors keeps two_factor_enabled = true
      await pool.query(`SELECT refresh_auth_factors($1, $2)`, [tenantId, userId]);
      let userRow = (
        await pool.query(
          `SELECT two_factor_enabled FROM end_users WHERE tenant_id = $1 AND id = $2`,
          [tenantId, userId]
        )
      ).rows[0];
      assert.equal(userRow.two_factor_enabled, true);

      // Revoking the last passkey via repository sets two_factor_enabled = false
      const revoked = await revokePasskey(tenantId, userId, passkeyId1);
      assert.ok(revoked);
      assert.equal(revoked.id, passkeyId1);

      userRow = (
        await pool.query(
          `SELECT two_factor_enabled FROM end_users WHERE tenant_id = $1 AND id = $2`,
          [tenantId, userId]
        )
      ).rows[0];
      assert.equal(userRow.two_factor_enabled, false);

      // Direct DB insert of active passkey triggers refresh_auth_factors -> true
      await pool.query(
        `INSERT INTO end_user_passkeys (
           id, tenant_id, end_user_id, credential_id, public_key_spki, cose_alg
         ) VALUES ($1, $2, $3, $4, $5, -7)`,
        [passkeyId2, tenantId, userId, `cred-2-${suffix}`, 'MCowBQYDK2VwAyEAtest2']
      );
      userRow = (
        await pool.query(
          `SELECT two_factor_enabled FROM end_users WHERE tenant_id = $1 AND id = $2`,
          [tenantId, userId]
        )
      ).rows[0];
      assert.equal(userRow.two_factor_enabled, true);

      // Direct DB revoke of last passkey triggers refresh_auth_factors -> false
      await pool.query(
        `UPDATE end_user_passkeys SET revoked_at = NOW() WHERE tenant_id = $1 AND id = $2`,
        [tenantId, passkeyId2]
      );
      userRow = (
        await pool.query(
          `SELECT two_factor_enabled FROM end_users WHERE tenant_id = $1 AND id = $2`,
          [tenantId, userId]
        )
      ).rows[0];
      assert.equal(userRow.two_factor_enabled, false);
    } finally {
      if (seeded) {
        await pool.query(`DELETE FROM tenants WHERE id = $1`, [tenantId]);
      }
    }
  }
);

test(
  'P1.4 disabling an account revokes all credentials/challenges and re-enabling does not resurrect them',
  { skip: hasDb ? false : 'V2_DATABASE_URL is not set' },
  async () => {
    const suffix = uuid();
    const tenantId = uuid();
    const otherTenantId = uuid();
    const userId = uuid();
    const otherUserId = uuid();
    const passkeyId = uuid();
    const otherPasskeyId = uuid();
    const trustedDeviceId = uuid();
    const batchId = uuid();
    const recoveryCode1Id = uuid();
    const recoveryCode2Id = uuid();
    const challengeId = uuid();

    let seededTenant = false;
    let seededOtherTenant = false;
    try {
      await pool.query(
        `INSERT INTO tenants (id, name, slug, status, tier) VALUES ($1, $2, $3, 'active', 'test')`,
        [tenantId, 'Disable lifecycle tenant', `mfa-p14-${suffix}`]
      );
      seededTenant = true;
      await pool.query(
        `INSERT INTO tenants (id, name, slug, status, tier) VALUES ($1, $2, $3, 'active', 'test')`,
        [otherTenantId, 'Other tenant', `mfa-p14-other-${suffix}`]
      );
      seededOtherTenant = true;
      await pool.query(
        `INSERT INTO end_users (id, tenant_id, email, status, two_factor_enabled)
         VALUES ($1, $2, $3, 'active', true)`,
        [userId, tenantId, `disable-${suffix}@example.com`]
      );
      await pool.query(
        `INSERT INTO end_users (id, tenant_id, email, status, two_factor_enabled)
         VALUES ($1, $2, $3, 'active', true)`,
        [otherUserId, otherTenantId, `other-${suffix}@example.com`]
      );

      // Seed active passkey, trusted device, 2 unused recovery codes, and 1 open WebAuthn challenge
      await pool.query(
        `INSERT INTO end_user_passkeys (
           id, tenant_id, end_user_id, credential_id, public_key_spki, cose_alg
         ) VALUES ($1, $2, $3, $4, $5, -7)`,
        [passkeyId, tenantId, userId, `cred-disable-${suffix}`, 'MCowBQYDK2VwAyEAtest3']
      );
      await pool.query(
        `INSERT INTO end_user_passkeys (
           id, tenant_id, end_user_id, credential_id, public_key_spki, cose_alg
         ) VALUES ($1, $2, $3, $4, $5, -7)`,
        [otherPasskeyId, otherTenantId, otherUserId, `cred-other-${suffix}`, 'MCowBQYDK2VwAyEAtest4']
      );
      await pool.query(
        `INSERT INTO end_user_trusted_devices (
           id, tenant_id, end_user_id, token_hash, device_label, expires_at
         ) VALUES ($1, $2, $3, $4, 'Work MacBook', NOW() + INTERVAL '30 days')`,
        [trustedDeviceId, tenantId, userId, `hash-td-${suffix}`]
      );
      await pool.query(
        `INSERT INTO end_user_recovery_codes (id, tenant_id, end_user_id, code_hash, batch_id)
         VALUES ($1, $2, $3, $4, $6), ($5, $2, $3, $7, $6)`,
        [
          recoveryCode1Id,
          tenantId,
          userId,
          `rc-hash-1-${suffix}`,
          recoveryCode2Id,
          batchId,
          `rc-hash-2-${suffix}`,
        ]
      );
      await pool.query(
        `INSERT INTO end_user_webauthn_challenges (
           id, tenant_id, end_user_id, purpose, challenge, rp_id, expected_origin, expires_at
         ) VALUES ($1, $2, $3, 'authenticate', $4, 'localhost', 'http://localhost', NOW() + INTERVAL '5 minutes')`,
        [challengeId, tenantId, userId, `chal-${suffix}`]
      );

      // Disable user
      const disabled = await setUserStatus(tenantId, userId, 'disabled');
      assert.ok(disabled);
      assert.equal(disabled.status, 'disabled');
      assert.equal(disabled.two_factor_enabled, false);
      assert.equal(disabled.revokedPasskeyCount, 1);
      assert.equal(disabled.revokedTrustedDeviceCount, 1);
      assert.equal(disabled.revokedRecoveryCodeCount, 2);
      assert.equal(disabled.cancelledWebauthnChallengeCount, 1);

      // Verify all credentials/challenges are revoked/consumed
      const passkeyRow = (
        await pool.query(`SELECT revoked_at FROM end_user_passkeys WHERE id = $1`, [passkeyId])
      ).rows[0];
      assert.ok(passkeyRow.revoked_at);

      const tdRow = (
        await pool.query(`SELECT revoked_at FROM end_user_trusted_devices WHERE id = $1`, [
          trustedDeviceId,
        ])
      ).rows[0];
      assert.ok(tdRow.revoked_at);

      const activeRcCount = (
        await pool.query(
          `SELECT COUNT(*)::int AS cnt FROM end_user_recovery_codes
            WHERE tenant_id = $1 AND end_user_id = $2 AND used_at IS NULL AND revoked_at IS NULL`,
          [tenantId, userId]
        )
      ).rows[0].cnt;
      assert.equal(activeRcCount, 0);

      const challengeRow = (
        await pool.query(`SELECT consumed_at FROM end_user_webauthn_challenges WHERE id = $1`, [
          challengeId,
        ])
      ).rows[0];
      assert.ok(challengeRow.consumed_at);

      // Verify other tenant's passkey was not touched
      const otherPasskeyRow = (
        await pool.query(`SELECT revoked_at FROM end_user_passkeys WHERE id = $1`, [
          otherPasskeyId,
        ])
      ).rows[0];
      assert.equal(otherPasskeyRow.revoked_at, null);

      // Re-enable user: old credentials stay revoked and two_factor_enabled stays false
      const reenabled = await setUserStatus(tenantId, userId, 'active');
      assert.ok(reenabled);
      assert.equal(reenabled.status, 'active');
      assert.equal(reenabled.two_factor_enabled, false);

      const passkeyAfter = (
        await pool.query(`SELECT revoked_at FROM end_user_passkeys WHERE id = $1`, [passkeyId])
      ).rows[0];
      assert.ok(passkeyAfter.revoked_at);

      const tdAfter = (
        await pool.query(`SELECT revoked_at FROM end_user_trusted_devices WHERE id = $1`, [
          trustedDeviceId,
        ])
      ).rows[0];
      assert.ok(tdAfter.revoked_at);

      const activeRcAfter = (
        await pool.query(
          `SELECT COUNT(*)::int AS cnt FROM end_user_recovery_codes
            WHERE tenant_id = $1 AND end_user_id = $2 AND used_at IS NULL AND revoked_at IS NULL`,
          [tenantId, userId]
        )
      ).rows[0].cnt;
      assert.equal(activeRcAfter, 0);
    } finally {
      if (seededTenant) {
        await pool.query(`DELETE FROM tenants WHERE id = $1`, [tenantId]);
      }
      if (seededOtherTenant) {
        await pool.query(`DELETE FROM tenants WHERE id = $1`, [otherTenantId]);
      }
    }
  }
);
