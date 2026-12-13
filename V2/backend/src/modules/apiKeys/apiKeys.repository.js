import crypto from 'node:crypto';
import { pool } from '../../db/pool.js';

export async function insertApiKey({ tenantId, name, prefix, hash, environment }) {
  const result = await pool.query(
    `INSERT INTO api_keys (id, tenant_id, name, key_prefix, key_hash, environment, is_active)
     VALUES ($1, $2, $3, $4, $5, $6, true)
     RETURNING id, name, key_prefix, environment, is_active, last_used_at, created_at, revoked_at`,
    [crypto.randomUUID(), tenantId, name, prefix, hash, environment]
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
  if (status === 'active') where.push('is_active = true AND revoked_at IS NULL');
  if (status === 'revoked') where.push('(is_active = false OR revoked_at IS NOT NULL)');

  const result = await pool.query(
    `SELECT id, name, key_prefix, environment, is_active, last_used_at, created_at, revoked_at,
            COUNT(*) OVER()::int AS total_count
       FROM api_keys
      WHERE ${where.join(' AND ')}
      ORDER BY created_at DESC`,
    values
  );
  const total = result.rows[0]?.total_count || 0;
  return { keys: result.rows.map(({ total_count, ...key }) => key), total };
}

export async function revokeApiKey(tenantId, keyId) {
  const result = await pool.query(
    `UPDATE api_keys
     SET is_active = false, revoked_at = NOW()
     WHERE tenant_id = $1 AND id = $2 AND revoked_at IS NULL
     RETURNING id, name, key_prefix, environment, is_active, revoked_at, last_used_at, created_at`,
    [tenantId, keyId]
  );
  return result.rows[0] || null;
}

export async function deleteRevokedApiKey(tenantId, keyId) {
  const result = await pool.query(
    `DELETE FROM api_keys
      WHERE tenant_id = $1 AND id = $2 AND (is_active = false OR revoked_at IS NOT NULL)
      RETURNING id, name, key_prefix, environment`,
    [tenantId, keyId]
  );
  return result.rows[0] || null;
}

export async function findActiveApiKey(hash) {
  const result = await pool.query(
    `SELECT k.id, k.tenant_id, k.name, k.environment, k.last_used_at
     FROM api_keys k
     JOIN tenants t ON t.id = k.tenant_id
     WHERE k.key_hash = $1 AND k.is_active = true AND k.revoked_at IS NULL AND t.status = 'active'`,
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
