export async function up(client) {
  await client.query(`
    ALTER TABLE tenants
      ADD COLUMN IF NOT EXISTS trusted_device_policy JSONB NOT NULL
        DEFAULT '{"enabled":false,"durationDays":30,"maxDevicesPerUser":5}'::jsonb;

    CREATE TABLE IF NOT EXISTS end_user_trusted_devices (
      id VARCHAR(64) PRIMARY KEY DEFAULT gen_random_uuid()::text,
      tenant_id VARCHAR(64) NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      end_user_id VARCHAR(64) NOT NULL REFERENCES end_users(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL UNIQUE,
      device_label TEXT,
      ip_address TEXT,
      user_agent TEXT,
      expires_at TIMESTAMPTZ NOT NULL,
      last_used_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      revoked_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS idx_end_user_trusted_devices_active
      ON end_user_trusted_devices (tenant_id, end_user_id)
      WHERE revoked_at IS NULL;
  `);
}

export async function down(client) {
  await client.query(`
    DROP INDEX IF EXISTS idx_end_user_trusted_devices_active;
    DROP TABLE IF EXISTS end_user_trusted_devices;

    ALTER TABLE tenants
      DROP COLUMN IF EXISTS trusted_device_policy;
  `);
}
