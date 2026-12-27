export async function up(client) {
  await client.query(`
    CREATE TABLE IF NOT EXISTS end_user_passkeys (
      id VARCHAR(64) PRIMARY KEY DEFAULT gen_random_uuid()::text,
      tenant_id VARCHAR(64) NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      end_user_id VARCHAR(64) NOT NULL REFERENCES end_users(id) ON DELETE CASCADE,
      credential_id TEXT NOT NULL,
      public_key_spki TEXT NOT NULL,
      cose_alg INTEGER NOT NULL CHECK (cose_alg IN (-7, -257)),
      sign_count BIGINT NOT NULL DEFAULT 0,
      transports TEXT[] NOT NULL DEFAULT '{}'::text[],
      device_label TEXT,
      aaguid TEXT,
      backup_eligible BOOLEAN NOT NULL DEFAULT FALSE,
      backup_state BOOLEAN NOT NULL DEFAULT FALSE,
      last_used_at TIMESTAMPTZ,
      revoked_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (tenant_id, credential_id)
    );

    CREATE INDEX IF NOT EXISTS idx_end_user_passkeys_active
      ON end_user_passkeys (tenant_id, end_user_id)
      WHERE revoked_at IS NULL;

    CREATE TABLE IF NOT EXISTS end_user_webauthn_challenges (
      id VARCHAR(64) PRIMARY KEY DEFAULT gen_random_uuid()::text,
      tenant_id VARCHAR(64) NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      end_user_id VARCHAR(64) NOT NULL REFERENCES end_users(id) ON DELETE CASCADE,
      purpose TEXT NOT NULL CHECK (purpose IN ('register', 'authenticate')),
      challenge TEXT NOT NULL,
      rp_id TEXT NOT NULL,
      expected_origin TEXT NOT NULL,
      expires_at TIMESTAMPTZ NOT NULL,
      consumed_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS idx_end_user_webauthn_challenges_active
      ON end_user_webauthn_challenges (tenant_id, end_user_id, purpose)
      WHERE consumed_at IS NULL;
  `);
}

export async function down(client) {
  await client.query(`
    DROP INDEX IF EXISTS idx_end_user_webauthn_challenges_active;
    DROP TABLE IF EXISTS end_user_webauthn_challenges;
    DROP INDEX IF EXISTS idx_end_user_passkeys_active;
    DROP TABLE IF EXISTS end_user_passkeys;
  `);
}
