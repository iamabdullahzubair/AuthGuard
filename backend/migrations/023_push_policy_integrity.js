export async function up(client) {
  await client.query(`
    ALTER TABLE tenants
      ADD COLUMN push_policy_version INTEGER NOT NULL DEFAULT 0,
      ADD CONSTRAINT tenants_push_mode_valid CHECK (verification_mode IN ('number_choice','number_entry'));
    ALTER TABLE end_user_login_challenges
      ADD CONSTRAINT challenges_push_mode_valid CHECK (verification_mode IN ('number_choice','number_entry'));
  `);
}
