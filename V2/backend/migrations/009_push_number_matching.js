export async function up(client) {
  await client.query(`
    ALTER TABLE end_user_login_challenges
      ADD COLUMN challenge_number SMALLINT,
      ADD COLUMN challenge_options JSONB;

    ALTER TABLE end_user_login_challenges
      ADD CONSTRAINT chk_login_challenge_number
        CHECK (challenge_number IS NULL OR challenge_number BETWEEN 10 AND 99),
      ADD CONSTRAINT chk_login_challenge_options
        CHECK (challenge_options IS NULL OR jsonb_typeof(challenge_options) = 'array');
  `);
}
