export async function up(client) {
  await client.query(`
    ALTER TABLE end_users ADD COLUMN status TEXT NOT NULL DEFAULT 'active'
      CHECK (status IN ('active', 'disabled'));
    ALTER TABLE end_user_totp ADD COLUMN last_verified_counter BIGINT;
    ALTER TABLE end_user_devices ALTER COLUMN push_subscription DROP NOT NULL;
    ALTER TABLE end_user_devices ALTER COLUMN public_key DROP NOT NULL;
    ALTER TABLE end_user_devices ADD COLUMN revoked_at TIMESTAMPTZ;
    ALTER TABLE api_keys ADD COLUMN revoked_at TIMESTAMPTZ;
    CREATE UNIQUE INDEX uq_end_users_tenant_email_ci ON end_users(tenant_id, lower(email));
    CREATE UNIQUE INDEX uq_end_users_tenant_external_id ON end_users(tenant_id, external_id) WHERE external_id IS NOT NULL;
    CREATE TABLE end_user_enrollments (
      id VARCHAR(64) PRIMARY KEY,
      tenant_id VARCHAR(64) NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      end_user_id VARCHAR(64) NOT NULL REFERENCES end_users(id) ON DELETE CASCADE,
      token_hash CHAR(64) NOT NULL UNIQUE,
      mode TEXT NOT NULL CHECK (mode IN ('authguard_pwa', 'authenticator')),
      reuses_active_secret BOOLEAN NOT NULL DEFAULT FALSE,
      encrypted_secret TEXT NOT NULL,
      iv TEXT NOT NULL,
      tag TEXT NOT NULL,
      expires_at TIMESTAMPTZ NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
      last_verified_counter BIGINT,
      completed_at TIMESTAMPTZ,
      created_by_member_id VARCHAR(64) REFERENCES tenant_members(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX idx_enrollments_pending_expiry ON end_user_enrollments(expires_at)
      WHERE completed_at IS NULL;
    CREATE INDEX idx_end_users_tenant_created ON end_users(tenant_id, created_at DESC, id DESC);
    CREATE INDEX idx_api_keys_active_tenant ON api_keys(tenant_id, id) WHERE is_active = true AND revoked_at IS NULL;
  `);
}
