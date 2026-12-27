export async function up(client) {
  await client.query(`
    ALTER TABLE tenants
      ADD COLUMN IF NOT EXISTS adaptive_mfa_policy JSONB NOT NULL DEFAULT '{"enabled":false}'::jsonb;

    ALTER TABLE end_user_login_challenges
      ADD COLUMN IF NOT EXISTS risk_level TEXT,
      ADD COLUMN IF NOT EXISTS risk_reasons JSONB NOT NULL DEFAULT '[]'::jsonb,
      ADD COLUMN IF NOT EXISTS risk_escalated BOOLEAN NOT NULL DEFAULT FALSE;

    DO $$
    BEGIN
      IF NOT EXISTS (
        SELECT 1
          FROM pg_constraint
         WHERE conname = 'challenges_risk_level_valid'
           AND conrelid = 'end_user_login_challenges'::regclass
      ) THEN
        ALTER TABLE end_user_login_challenges
          ADD CONSTRAINT challenges_risk_level_valid
            CHECK (risk_level IS NULL OR risk_level IN ('low', 'medium', 'high'));
      END IF;
    END $$;
  `);
}

export async function down(client) {
  await client.query(`
    ALTER TABLE end_user_login_challenges
      DROP CONSTRAINT IF EXISTS challenges_risk_level_valid,
      DROP COLUMN IF EXISTS risk_escalated,
      DROP COLUMN IF EXISTS risk_reasons,
      DROP COLUMN IF EXISTS risk_level;

    ALTER TABLE tenants
      DROP COLUMN IF EXISTS adaptive_mfa_policy;
  `);
}
