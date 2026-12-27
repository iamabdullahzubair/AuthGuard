export async function up(client) {
  await client.query(`
    ALTER TABLE tenants
      ADD COLUMN IF NOT EXISTS adaptive_mfa_version INTEGER NOT NULL DEFAULT 1,
      ADD COLUMN IF NOT EXISTS mfa_bombing_version INTEGER NOT NULL DEFAULT 1,
      ADD COLUMN IF NOT EXISTS trusted_device_version INTEGER NOT NULL DEFAULT 1;
  `);
}

export async function down(client) {
  await client.query(`
    ALTER TABLE tenants
      DROP COLUMN IF EXISTS adaptive_mfa_version,
      DROP COLUMN IF EXISTS mfa_bombing_version,
      DROP COLUMN IF EXISTS trusted_device_version;
  `);
}
