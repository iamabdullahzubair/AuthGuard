export async function up(client) {
  await client.query(`
    ALTER TABLE webhook_delivery_jobs
      DROP CONSTRAINT IF EXISTS webhook_delivery_jobs_outbox_id_webhook_id_key;

    CREATE UNIQUE INDEX uq_webhook_delivery_active_cycle
      ON webhook_delivery_jobs(outbox_id, webhook_id)
      WHERE status IN ('pending', 'publishing', 'queued', 'processing', 'retrying');

    ALTER TABLE tenant_webhook_deliveries
      ADD COLUMN job_id VARCHAR(64) REFERENCES webhook_delivery_jobs(id) ON DELETE CASCADE;

    UPDATE tenant_webhook_deliveries d
       SET job_id = j.id
      FROM webhook_delivery_jobs j
     WHERE d.job_id IS NULL
       AND d.outbox_id = j.outbox_id
       AND d.webhook_id = j.webhook_id;

    CREATE INDEX idx_webhook_deliveries_job ON tenant_webhook_deliveries(job_id, attempt DESC);
  `);
}
