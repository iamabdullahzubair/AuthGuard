export async function up(client) {
  await client.query(`
    ALTER TABLE tenants
      ADD COLUMN IF NOT EXISTS allow_push_mode_downgrade BOOLEAN NOT NULL DEFAULT false;

    ALTER TABLE end_user_login_challenges
      ADD COLUMN IF NOT EXISTS verification_mode VARCHAR(16) NOT NULL DEFAULT 'number_choice';
  `);
}
