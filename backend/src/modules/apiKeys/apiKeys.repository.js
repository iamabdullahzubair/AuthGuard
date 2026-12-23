import crypto from 'node:crypto';
import { pool } from '../../db/pool.js';

export async function insertApiKey({
  tenantId,
  name,
  prefix,
  hash,
  environment,
  scopes,
  expiresAt,
}) {
  const result = await pool.query(
    `INSERT INTO api_keys (
       id, tenant_id, name, key_prefix, key_hash, environment, is_active, scopes, expires_at
     ) VALUES ($1, $2, $3, $4, $5, $6, true, $7::text[], $8)
     RETURNING id, name, key_prefix, environment, is_active, scopes, expires_at,
               COALESCE(expires_at <= NOW(), false) AS is_expired,
               last_used_at, created_at, revoked_at`,
    [crypto.randomUUID(), tenantId, name, prefix, hash, environment, scopes, expiresAt]
  );
  return result.rows[0];
}

export async function listApiKeys(tenantId, { search, status, environment }) {
  const values = [tenantId];
  const where = ['tenant_id = $1'];
  const add = (value) => {
    values.push(value);
    return `$${values.length}`;
  };
  if (search) {
    const pattern = add(`%${search}%`);
    where.push(`(name ILIKE ${pattern} OR key_prefix ILIKE ${pattern})`);
  }
  if (environment !== 'all') where.push(`environment = ${add(environment)}`);
  if (status === 'active')
    where.push(
      'is_active = true AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > NOW())'
    );
  if (status === 'revoked') where.push('(is_active = false OR revoked_at IS NOT NULL)');
  if (status === 'expired')
    where.push('is_active = true AND revoked_at IS NULL AND expires_at <= NOW()');

  const result = await pool.query(
    `SELECT id, name, key_prefix, environment, is_active, scopes, expires_at,
            COALESCE(expires_at <= NOW(), false) AS is_expired,
            last_used_at, created_at, revoked_at,
            COUNT(*) OVER()::int AS total_count
       FROM api_keys
      WHERE ${where.join(' AND ')}
      ORDER BY created_at DESC`,
    values
  );
  const total = result.rows[0]?.total_count || 0;
  return { keys: result.rows.map(({ total_count, ...key }) => key), total };
}

export async function rotateApiKey({ tenantId, keyId, replacement, gracePeriodHours }) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const current = await client.query(
      `SELECT id, name, environment, scopes, expires_at
         FROM api_keys
        WHERE tenant_id = $1 AND id = $2 AND is_active = true AND revoked_at IS NULL
          AND (expires_at IS NULL OR expires_at > NOW())
        FOR UPDATE`,
      [tenantId, keyId]
    );
    if (!current.rowCount) {
      await client.query('ROLLBACK');
      return null;
    }
    const oldKey = current.rows[0];
    const inserted = await client.query(
      `INSERT INTO api_keys (
         id, tenant_id, name, key_prefix, key_hash, environment, is_active, scopes, expires_at
       ) VALUES ($1, $2, $3, $4, $5, $6, true, $7::text[], $8)
       RETURNING id, name, key_prefix, environment, is_active, scopes, expires_at,
                 COALESCE(expires_at <= NOW(), false) AS is_expired,
                 last_used_at, created_at, revoked_at`,
      [
        replacement.id,
        tenantId,
        oldKey.name,
        replacement.prefix,
        replacement.hash,
        oldKey.environment,
        oldKey.scopes,
        replacement.expiresAt,
      ]
    );
    const updated = await client.query(
      `UPDATE api_keys
          SET is_active = CASE WHEN $3 = 0 THEN false ELSE is_active END,
              revoked_at = CASE WHEN $3 = 0 THEN NOW() ELSE revoked_at END,
              expires_at = CASE WHEN $3 = 0 THEN expires_at
                                ELSE LEAST(COALESCE(expires_at, $4), $4) END
        WHERE tenant_id = $1 AND id = $2
        RETURNING id, name, key_prefix, environment, is_active, scopes, expires_at,
                  COALESCE(expires_at <= NOW(), false) AS is_expired,
                  last_used_at, created_at, revoked_at`,
      [tenantId, keyId, gracePeriodHours, new Date(Date.now() + gracePeriodHours * 60 * 60 * 1000)]
    );
    await client.query('COMMIT');
    return { oldKey: updated.rows[0], newKey: inserted.rows[0] };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export async function findApiKeyForRotation(tenantId, keyId) {
  const result = await pool.query(
    `SELECT id, environment
       FROM api_keys
      WHERE tenant_id = $1 AND id = $2 AND is_active = true AND revoked_at IS NULL
        AND (expires_at IS NULL OR expires_at > NOW())`,
    [tenantId, keyId]
  );
  return result.rows[0] || null;
}

export async function revokeApiKey(tenantId, keyId) {
  const result = await pool.query(
    `UPDATE api_keys
     SET is_active = false, revoked_at = NOW()
     WHERE tenant_id = $1 AND id = $2 AND revoked_at IS NULL
     RETURNING id, name, key_prefix, environment, is_active, scopes, expires_at,
               COALESCE(expires_at <= NOW(), false) AS is_expired,
               revoked_at, last_used_at, created_at`,
    [tenantId, keyId]
  );
  return result.rows[0] || null;
}

export async function deleteRevokedApiKey(tenantId, keyId) {
  const result = await pool.query(
    `DELETE FROM api_keys
      WHERE tenant_id = $1 AND id = $2
        AND (is_active = false OR revoked_at IS NOT NULL OR expires_at <= NOW())
      RETURNING id, name, key_prefix, environment`,
    [tenantId, keyId]
  );
  return result.rows[0] || null;
}

export async function findActiveApiKey(hash) {
  const result = await pool.query(
    `SELECT k.id, k.tenant_id, k.name, k.environment, k.scopes, k.expires_at, k.last_used_at
     FROM api_keys k
     JOIN tenants t ON t.id = k.tenant_id
     WHERE k.key_hash = $1 AND k.is_active = true AND k.revoked_at IS NULL
       AND (k.expires_at IS NULL OR k.expires_at > NOW()) AND t.status = 'active'`,
    [hash]
  );
  const key = result.rows[0];
  if (!key) return null;

  if (!key.last_used_at || Date.now() - new Date(key.last_used_at).getTime() > 60_000) {
    pool
      .query(
        `UPDATE api_keys
         SET last_used_at = NOW()
         WHERE id = $1 AND (last_used_at IS NULL OR last_used_at < NOW() - INTERVAL '1 minute')`,
        [key.id]
      )
      .catch(() => {});
  }
  return key;
}
