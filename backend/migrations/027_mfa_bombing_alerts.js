export async function up(client) {
  await client.query(`
    ALTER TABLE tenants
      ADD COLUMN IF NOT EXISTS mfa_bombing_policy JSONB NOT NULL
        DEFAULT '{"enabled":true,"threshold":3,"windowMinutes":5,"cooldownMinutes":15}'::jsonb;

    ALTER TABLE end_users
      ADD COLUMN IF NOT EXISTS push_cooldown_until TIMESTAMPTZ;

    CREATE TABLE IF NOT EXISTS security_alerts (
      id VARCHAR(64) PRIMARY KEY DEFAULT gen_random_uuid()::text,
      tenant_id VARCHAR(64) NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      end_user_id VARCHAR(64) REFERENCES end_users(id) ON DELETE CASCADE,
      alert_type TEXT NOT NULL,
      severity TEXT NOT NULL DEFAULT 'high' CHECK (severity IN ('low', 'medium', 'high', 'critical')),
      status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'acknowledged', 'resolved')),
      details JSONB NOT NULL DEFAULT '{}'::jsonb,
      acknowledged_by VARCHAR(64),
      acknowledged_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS idx_security_alerts_tenant_status_created
      ON security_alerts (tenant_id, status, created_at DESC);

    CREATE INDEX IF NOT EXISTS idx_security_alerts_tenant_user_created
      ON security_alerts (tenant_id, end_user_id, created_at DESC);
  `);
}

export async function down(client) {
  await client.query(`
    DROP INDEX IF EXISTS idx_security_alerts_tenant_user_created;
    DROP INDEX IF EXISTS idx_security_alerts_tenant_status_created;
    DROP TABLE IF EXISTS security_alerts;

    ALTER TABLE end_users
      DROP COLUMN IF EXISTS push_cooldown_until;

    ALTER TABLE tenants
      DROP COLUMN IF EXISTS mfa_bombing_policy;
  `);
}
