export async function up(client) {
  await client.query(`
    ALTER TABLE api_keys
      ADD COLUMN IF NOT EXISTS ip_allowlist TEXT[] NOT NULL DEFAULT '{}'::text[],
      ADD COLUMN IF NOT EXISTS expiry_warning_sent_at TIMESTAMPTZ;

    CREATE INDEX IF NOT EXISTS idx_api_keys_expiry_warning
      ON api_keys(expires_at)
      WHERE expires_at IS NOT NULL
        AND is_active = true
        AND revoked_at IS NULL
        AND expiry_warning_sent_at IS NULL;
  `);
}

export async function down(client) {
  await client.query(`
    DROP INDEX IF EXISTS idx_api_keys_expiry_warning;

    ALTER TABLE api_keys
      DROP COLUMN IF EXISTS expiry_warning_sent_at,
      DROP COLUMN IF EXISTS ip_allowlist;
  `);
}
