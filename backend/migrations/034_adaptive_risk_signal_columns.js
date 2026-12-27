export async function up(client) {
  await client.query(`
    ALTER TABLE end_user_login_challenges
      ADD COLUMN IF NOT EXISTS request_country TEXT,
      ADD COLUMN IF NOT EXISTS request_device_fingerprint_hash TEXT;
  `);
}

export async function down(client) {
  await client.query(`
    ALTER TABLE end_user_login_challenges
      DROP COLUMN IF EXISTS request_device_fingerprint_hash,
      DROP COLUMN IF EXISTS request_country;
  `);
}
