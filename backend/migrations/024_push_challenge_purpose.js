export async function up(client) {
  await client.query(`
    ALTER TABLE end_user_login_challenges
      ADD COLUMN IF NOT EXISTS purpose TEXT NOT NULL DEFAULT 'login';

    DO $$
    BEGIN
      IF NOT EXISTS (
        SELECT 1
          FROM pg_constraint
         WHERE conname = 'challenges_push_purpose_valid'
           AND conrelid = 'end_user_login_challenges'::regclass
      ) THEN
        ALTER TABLE end_user_login_challenges
          ADD CONSTRAINT challenges_push_purpose_valid
            CHECK (purpose IN ('login', 'test'));
      END IF;
    END $$;
  `);
}
