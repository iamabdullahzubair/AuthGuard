import crypto from 'node:crypto';
import { pool } from '../../db/pool.js';
import { sanitizeResponseSnippet } from './webhookDeliveryUtils.js';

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

export async function createTestDelivery({ tenantId, webhookId, data, immediate = false }) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const hook = await client.query(
      `SELECT id, url, secret_ciphertext, secret_iv, secret_tag,
              custom_headers_ciphertext, custom_headers_iv, custom_headers_tag,
              custom_query_ciphertext, custom_query_iv, custom_query_tag
         FROM tenant_webhooks
        WHERE tenant_id = $1 AND id = $2 AND is_active = true
        FOR UPDATE`,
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
    if (immediate) {
      await client.query(
        `INSERT INTO webhook_delivery_jobs (id, outbox_id, webhook_id, status, attempts, locked_until)
         VALUES ($1, $2, $3, 'processing', 1, NOW() + INTERVAL '60 seconds')`,
        [jobId, outboxId, webhookId]
      );
    } else {
      await client.query(
        `INSERT INTO webhook_delivery_jobs (id, outbox_id, webhook_id)
         VALUES ($1, $2, $3)`,
        [jobId, outboxId, webhookId]
      );
    }
    await client.query('COMMIT');
    return { id: jobId, outboxId, webhook: hook.rows[0] };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export async function recordImmediateDeliveryResult({
  jobId,
  outboxId,
  webhookId,
  response,
  error = null,
}) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const deliveryId = crypto.randomUUID();
    await client.query(
      `INSERT INTO tenant_webhook_deliveries
         (id, outbox_id, webhook_id, job_id, attempt, response_status, response_body, duration_ms, error_code, success)
       VALUES ($1, $2, $3, $4, 1, $5, $6, $7, $8, $9)
       ON CONFLICT (outbox_id, webhook_id, attempt) DO NOTHING`,
      [
        deliveryId,
        outboxId,
        webhookId,
        jobId,
        response?.status ?? null,
        sanitizeResponseSnippet(response?.body, 4096),
        response?.durationMs ?? null,
        error ? String(error.message).slice(0, 100) : null,
        !error,
      ]
    );
    await client.query(
      `UPDATE webhook_delivery_jobs
          SET status = $2,
              locked_until = NULL,
              last_error = $3,
              updated_at = NOW()
        WHERE id = $1`,
      [jobId, error ? 'dead' : 'completed', error ? String(error.message).slice(0, 500) : null]
    );
    await client.query('COMMIT');
    return deliveryId;
  } catch (dbError) {
    await client.query('ROLLBACK');
    throw dbError;
  } finally {
    client.release();
  }
}

export async function listWebhookDeliveries(
  tenantId,
  { webhookId, event, status, from, to, limit, offset }
) {
  const where = ['event.tenant_id = $1'];
  const params = [tenantId];
  const add = (value) => {
    params.push(value);
    return `$${params.length}`;
  };
  if (webhookId) where.push(`job.webhook_id = ${add(webhookId)}`);
  if (event) where.push(`event.event = ${add(event)}`);
  if (status === 'success' || status === 'delivered') where.push('latest.success = true');
  if (status === 'dead') where.push(`job.status = 'dead'`);
  if (status === 'retrying') where.push(`job.status = 'retrying'`);
  if (status === 'failed')
    where.push(`(job.status = 'dead' OR (latest.success = false AND job.status = 'completed'))`);
  if (status === 'pending')
    where.push(`job.status IN ('pending', 'publishing', 'queued', 'processing')`);
  if (status === 'skipped') where.push(`latest.id IS NULL AND job.status = 'completed'`);
  if (from) where.push(`COALESCE(latest.created_at, job.created_at) >= ${add(from)}`);
  if (to) where.push(`COALESCE(latest.created_at, job.created_at) <= ${add(to)}`);
  const whereSql = where.join(' AND ');
  const count = await pool.query(
    `SELECT COUNT(*)::int AS total
       FROM webhook_delivery_jobs job
       JOIN webhook_outbox event ON event.id = job.outbox_id
       LEFT JOIN LATERAL (
         SELECT d.id, d.success, d.created_at FROM tenant_webhook_deliveries d
          WHERE d.job_id = job.id ORDER BY d.attempt DESC LIMIT 1
       ) latest ON true
      WHERE ${whereSql}`,
    params
  );
  const listParams = [...params, limit, offset];
  const result = await pool.query(
    `SELECT job.id AS job_id, job.outbox_id, job.status AS job_status,
            job.attempts AS job_attempts, job.available_at AS next_retry_at,
            job.last_error AS job_last_error, job.created_at AS queued_at,
            event.event, hook.id AS webhook_id, hook.url,
            hook.custom_headers_ciphertext, hook.custom_headers_iv, hook.custom_headers_tag,
            hook.custom_query_ciphertext, hook.custom_query_iv, hook.custom_query_tag,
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
      `SELECT job.id AS job_id, job.outbox_id, job.webhook_id, job.status AS job_status,
              (SELECT latest.success FROM tenant_webhook_deliveries latest
                WHERE latest.outbox_id = job.outbox_id AND latest.webhook_id = job.webhook_id
                ORDER BY latest.attempt DESC LIMIT 1) AS latest_success,
              hook.is_active
         FROM webhook_delivery_jobs job
         JOIN webhook_outbox event ON event.id = job.outbox_id
         JOIN tenant_webhooks hook ON hook.id = job.webhook_id
         LEFT JOIN tenant_webhook_deliveries d ON d.job_id = job.id AND d.id = $1
        WHERE event.tenant_id = $2
          AND (job.id = $1 OR d.id = $1)
        ORDER BY d.attempt DESC NULLS LAST
        LIMIT 1
        FOR UPDATE OF event`,
      [deliveryId, tenantId]
    );
    if (!target.rowCount) {
      await client.query('ROLLBACK');
      return { kind: 'not_found' };
    }
    const row = target.rows[0];
    const isFailedOrDead = row.job_status === 'dead' || row.latest_success === false;
    if (!isFailedOrDead || !row.is_active) {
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
    return { kind: 'created', id, outboxId: row.outbox_id, webhookId: row.webhook_id };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
