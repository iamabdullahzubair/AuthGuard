import { requestDb } from '../../db/requestTransaction.js';

export async function claimIdempotencyRecord({
  id,
  apiKeyId,
  tenantId,
  key,
  method,
  path,
  requestHash,
}) {
  const result = await requestDb().query(
    `WITH expired AS (
       SELECT id FROM api_idempotency_records
        WHERE expires_at <= NOW()
          AND NOT (api_key_id = $2 AND idempotency_key = $4)
        ORDER BY expires_at
        LIMIT 100
        FOR UPDATE SKIP LOCKED
     ), pruned AS (
       DELETE FROM api_idempotency_records record
        USING expired
        WHERE record.id = expired.id
        RETURNING record.id
     )
     INSERT INTO api_idempotency_records (
       id, api_key_id, tenant_id, idempotency_key, method, request_path,
       request_hash, state, expires_at
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'processing', NOW() + INTERVAL '24 hours')
     ON CONFLICT (api_key_id, idempotency_key, method, request_path)
     DO UPDATE SET
       id = EXCLUDED.id,
       request_hash = EXCLUDED.request_hash,
       state = 'processing',
       response_status = NULL,
       response_ciphertext = NULL,
       response_iv = NULL,
       response_tag = NULL,
       created_at = NOW(),
       expires_at = EXCLUDED.expires_at
     WHERE api_idempotency_records.expires_at <= NOW()
        OR (api_idempotency_records.state = 'processing'
            AND api_idempotency_records.request_hash = EXCLUDED.request_hash
            AND api_idempotency_records.created_at <= NOW() - INTERVAL '5 minutes')
     RETURNING id, request_hash, state, response_status,
               response_ciphertext, response_iv, response_tag`,
    [id, apiKeyId, tenantId, key, method, path, requestHash]
  );
  if (result.rowCount) return { claimed: true, record: result.rows[0] };

  const existing = await requestDb().query(
    `SELECT id, request_hash, state, response_status,
            response_ciphertext, response_iv, response_tag
       FROM api_idempotency_records
      WHERE api_key_id = $1 AND idempotency_key = $2 AND method = $3 AND request_path = $4`,
    [apiKeyId, key, method, path]
  );
  return { claimed: false, record: existing.rows[0] || null };
}

export async function completeIdempotencyRecord({ id, status, ciphertext, iv, tag }) {
  const result = await requestDb().query(
    `UPDATE api_idempotency_records
        SET state = 'completed', response_status = $2,
            response_ciphertext = $3, response_iv = $4, response_tag = $5
      WHERE id = $1 AND state = 'processing'`,
    [id, status, ciphertext, iv, tag]
  );
  if (result.rowCount !== 1) throw new Error('Idempotency claim lost');
}
