export async function up(client) {
  await client.query(`
    ALTER TABLE end_user_login_challenges
      ADD COLUMN IF NOT EXISTS request_ip text,
      ADD COLUMN IF NOT EXISTS request_user_agent text,
      ADD COLUMN IF NOT EXISTS request_location text;
  `);
}
