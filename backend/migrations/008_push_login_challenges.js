export async function up(client) {
  await client.query(`
    CREATE TABLE end_user_login_challenges (
      id VARCHAR(64) PRIMARY KEY,
      tenant_id VARCHAR(64) NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      end_user_id VARCHAR(64) NOT NULL REFERENCES end_users(id) ON DELETE CASCADE,
      token_hash CHAR(64) NOT NULL UNIQUE,
      nonce CHAR(64) NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'approved', 'denied', 'expired', 'cancelled', 'consumed')),
      expires_at TIMESTAMPTZ NOT NULL,
      responded_by_device_id VARCHAR(64) REFERENCES end_user_devices(id) ON DELETE SET NULL,
      responded_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX idx_end_user_login_challenges_pending
      ON end_user_login_challenges(expires_at) WHERE status = 'pending';
    CREATE INDEX idx_end_user_login_challenges_user
      ON end_user_login_challenges(end_user_id, created_at DESC);
  `);
}
