export async function up(client) {
  await client.query(`
    ALTER TABLE api_keys
      ADD COLUMN scopes TEXT[] NOT NULL DEFAULT ARRAY[
        'users:read', 'users:write', 'users:manage', 'mfa:verify', 'push:request'
      ]::TEXT[],
      ADD COLUMN expires_at TIMESTAMPTZ;

    CREATE INDEX idx_api_keys_expiry ON api_keys(expires_at)
      WHERE expires_at IS NOT NULL AND revoked_at IS NULL;

    CREATE TABLE api_idempotency_records (
      id UUID PRIMARY KEY,
      api_key_id VARCHAR(64) NOT NULL REFERENCES api_keys(id) ON DELETE CASCADE,
      tenant_id VARCHAR(64) NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      idempotency_key VARCHAR(128) NOT NULL,
      method VARCHAR(8) NOT NULL,
      request_path TEXT NOT NULL,
      request_hash CHAR(64) NOT NULL,
      state TEXT NOT NULL DEFAULT 'processing' CHECK (state IN ('processing', 'completed')),
      response_status SMALLINT,
      response_ciphertext TEXT,
      response_iv TEXT,
      response_tag TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      expires_at TIMESTAMPTZ NOT NULL,
      UNIQUE (api_key_id, idempotency_key, method, request_path)
    );
    CREATE INDEX idx_api_idempotency_expiry ON api_idempotency_records(expires_at);
  `);
}
