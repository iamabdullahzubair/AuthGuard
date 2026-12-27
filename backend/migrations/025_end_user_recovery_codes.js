export async function up(client) {
  await client.query(`
    CREATE TABLE IF NOT EXISTS end_user_recovery_codes (
      id VARCHAR(64) PRIMARY KEY DEFAULT gen_random_uuid()::text,
      tenant_id VARCHAR(64) NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      end_user_id VARCHAR(64) NOT NULL REFERENCES end_users(id) ON DELETE CASCADE,
      code_hash TEXT NOT NULL,
      batch_id VARCHAR(64) NOT NULL,
      used_at TIMESTAMPTZ,
      revoked_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS idx_end_user_recovery_codes_active
      ON end_user_recovery_codes (tenant_id, end_user_id)
      WHERE used_at IS NULL AND revoked_at IS NULL;
  `);
}

export async function down(client) {
  await client.query(`DROP TABLE IF EXISTS end_user_recovery_codes;`);
}
