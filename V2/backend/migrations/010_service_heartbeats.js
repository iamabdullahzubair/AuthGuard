export async function up(client) {
  await client.query(`
    CREATE TABLE service_heartbeats (
      service_name TEXT NOT NULL,
      instance_id TEXT NOT NULL,
      last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (service_name, instance_id)
    );
    CREATE INDEX idx_service_heartbeats_last_seen ON service_heartbeats(service_name, last_seen_at DESC);
  `);
}
