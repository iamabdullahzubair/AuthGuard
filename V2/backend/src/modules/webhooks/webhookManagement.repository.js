import crypto from 'node:crypto';
import { pool } from '../../db/pool.js';

export async function listWebhookEndpoints(tenantId) {
  const result = await pool.query(
    `SELECT h.id, h.url, h.secret_ciphertext, h.secret_iv, h.secret_tag,
            h.custom_headers_ciphertext, h.custom_headers_iv, h.custom_headers_tag,
            h.custom_query_ciphertext, h.custom_query_iv, h.custom_query_tag,
            h.events, h.is_active, h.created_at, h.updated_at,
            COUNT(DISTINCT d.id)::int AS delivery_count,
            MAX(d.created_at) AS last_delivery_at
       FROM tenant_webhooks h
       LEFT JOIN webhook_delivery_jobs j ON j.webhook_id = h.id
       LEFT JOIN tenant_webhook_deliveries d ON d.job_id = j.id
      WHERE h.tenant_id = $1
      GROUP BY h.id
      ORDER BY h.created_at DESC`,
    [tenantId]
  );
  return result.rows;
}

export async function insertWebhook({
  tenantId,
  id,
  url,
  secret,
  customHeaders,
  queryParams,
  events,
}) {
  await pool.query(
    `INSERT INTO tenant_webhooks (
       id, tenant_id, url, secret_ciphertext, secret_iv, secret_tag,
       custom_headers_ciphertext, custom_headers_iv, custom_headers_tag,
       custom_query_ciphertext, custom_query_iv, custom_query_tag, events, is_active
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb,true)`,
    [
      id,
      tenantId,
      url,
      secret.ciphertext,
      secret.iv,
      secret.tag,
      customHeaders.ciphertext,
      customHeaders.iv,
      customHeaders.tag,
      queryParams.ciphertext,
      queryParams.iv,
      queryParams.tag,
      JSON.stringify(events),
    ]
  );
}

export async function findWebhook(tenantId, webhookId) {
  const result = await pool.query(
    `SELECT * FROM tenant_webhooks WHERE tenant_id = $1 AND id = $2`,
    [tenantId, webhookId]
  );
  return result.rows[0] || null;
}

export async function updateWebhook({ tenantId, webhookId, changes }) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const current = await client.query(
      `SELECT * FROM tenant_webhooks WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
      [tenantId, webhookId]
    );
    if (!current.rowCount) {
      await client.query('ROLLBACK');
      return null;
    }
    const update = { ...changes };
    const assignments = [];
    const values = [tenantId, webhookId];
    const map = {
      url: 'url',
      events: 'events',
      isActive: 'is_active',
      customHeadersCiphertext: 'custom_headers_ciphertext',
      customHeadersIv: 'custom_headers_iv',
      customHeadersTag: 'custom_headers_tag',
      customQueryCiphertext: 'custom_query_ciphertext',
      customQueryIv: 'custom_query_iv',
      customQueryTag: 'custom_query_tag',
    };
    for (const [key, column] of Object.entries(map)) {
      if (update[key] === undefined) continue;
      values.push(key === 'events' ? JSON.stringify(update[key]) : update[key]);
      assignments.push(`${column} = $${values.length}${key === 'events' ? '::jsonb' : ''}`);
    }
    assignments.push('updated_at = NOW()');
    const result = await client.query(
      `UPDATE tenant_webhooks SET ${assignments.join(', ')}
        WHERE tenant_id = $1 AND id = $2 RETURNING *`,
      values
    );
    await client.query('COMMIT');
    return result.rows[0];
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export async function deleteWebhook(tenantId, webhookId) {
  const result = await pool.query(
    `DELETE FROM tenant_webhooks WHERE tenant_id = $1 AND id = $2 RETURNING id`,
    [tenantId, webhookId]
  );
  return Boolean(result.rowCount);
}

export async function createTestDelivery({ tenantId, webhookId, data }) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const hook = await client.query(
      `SELECT id FROM tenant_webhooks WHERE tenant_id = $1 AND id = $2 AND is_active = true FOR UPDATE`,
      [tenantId, webhookId]
    );
    if (!hook.rowCount) {
      await client.query('ROLLBACK');
      return null;
    }
    const outboxId = crypto.randomUUID();
    const jobId = crypto.randomUUID();
    await client.query(
      `INSERT INTO webhook_outbox (id, tenant_id, event, payload, status, processed_at)
       VALUES ($1, $2, 'webhook.test', $3::jsonb, 'completed', NOW())`,
      [outboxId, tenantId, JSON.stringify({ data })]
    );
    await client.query(
      `INSERT INTO webhook_delivery_jobs (id, outbox_id, webhook_id)
       VALUES ($1, $2, $3)`,
      [jobId, outboxId, webhookId]
    );
    await client.query('COMMIT');
    return { id: jobId, outboxId };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export async function listWebhookDeliveries(tenantId, { webhookId, status, limit, offset }) {
  const where = ['event.tenant_id = $1'];
  const params = [tenantId];
  const add = (value) => {
    params.push(value);
    return `$${params.length}`;
  };
  if (webhookId) where.push(`job.webhook_id = ${add(webhookId)}`);
  if (status === 'success') where.push('latest.success = true');
  if (status === 'failed')
    where.push(`(job.status = 'dead' OR (latest.success = false AND job.status = 'completed'))`);
  if (status === 'pending')
    where.push(`job.status IN ('pending', 'publishing', 'queued', 'processing', 'retrying')`);
  if (status === 'skipped') where.push(`latest.id IS NULL AND job.status = 'completed'`);
  const whereSql = where.join(' AND ');
  const count = await pool.query(
    `SELECT COUNT(*)::int AS total
       FROM webhook_delivery_jobs job
       JOIN webhook_outbox event ON event.id = job.outbox_id
       LEFT JOIN LATERAL (
         SELECT d.id, d.success FROM tenant_webhook_deliveries d
          WHERE d.job_id = job.id ORDER BY d.attempt DESC LIMIT 1
       ) latest ON true
      WHERE ${whereSql}`,
    params
  );
  const listParams = [...params, limit, offset];
  const result = await pool.query(
    `SELECT job.id AS job_id, job.status AS job_status, job.created_at AS queued_at,
            event.event, hook.id AS webhook_id, hook.url,
            latest.id AS delivery_id, latest.attempt, latest.response_status,
            latest.response_body, latest.duration_ms, latest.error_code,
            latest.success, latest.created_at AS attempted_at
       FROM webhook_delivery_jobs job
       JOIN webhook_outbox event ON event.id = job.outbox_id
       JOIN tenant_webhooks hook ON hook.id = job.webhook_id
       LEFT JOIN LATERAL (
         SELECT d.id, d.attempt, d.response_status, d.response_body,
                d.duration_ms, d.error_code, d.success, d.created_at
           FROM tenant_webhook_deliveries d
          WHERE d.job_id = job.id ORDER BY d.attempt DESC LIMIT 1
       ) latest ON true
      WHERE ${whereSql}
      ORDER BY COALESCE(latest.created_at, job.created_at) DESC
      LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    listParams
  );
  return { deliveries: result.rows, total: count.rows[0]?.total ?? 0 };
}

export async function retryWebhookDelivery({ tenantId, deliveryId }) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const target = await client.query(
      `SELECT d.outbox_id, d.webhook_id,
              (SELECT latest.success FROM tenant_webhook_deliveries latest
                WHERE latest.outbox_id = d.outbox_id AND latest.webhook_id = d.webhook_id
                ORDER BY latest.attempt DESC LIMIT 1) AS latest_success,
              hook.is_active
         FROM tenant_webhook_deliveries d
         JOIN webhook_outbox event ON event.id = d.outbox_id
         JOIN tenant_webhooks hook ON hook.id = d.webhook_id
        WHERE d.id = $1 AND event.tenant_id = $2
        ORDER BY d.attempt DESC LIMIT 1 FOR UPDATE OF event`,
      [deliveryId, tenantId]
    );
    if (!target.rowCount) {
      await client.query('ROLLBACK');
      return { kind: 'not_found' };
    }
    const row = target.rows[0];
    if (row.latest_success !== false || !row.is_active) {
      await client.query('ROLLBACK');
      return { kind: 'not_retryable' };
    }
    const active = await client.query(
      `SELECT id FROM webhook_delivery_jobs
        WHERE outbox_id = $1 AND webhook_id = $2
          AND status IN ('pending', 'publishing', 'queued', 'processing', 'retrying')
        LIMIT 1`,
      [row.outbox_id, row.webhook_id]
    );
    if (active.rowCount) {
      await client.query('ROLLBACK');
      return { kind: 'already_active' };
    }
    const id = crypto.randomUUID();
    await client.query(
      `INSERT INTO webhook_delivery_jobs (id, outbox_id, webhook_id, status)
       VALUES ($1, $2, $3, 'pending')`,
      [id, row.outbox_id, row.webhook_id]
    );
    await client.query('COMMIT');
    return { kind: 'created', id };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
