export async function up(client) {
  await client.query(`
    CREATE TABLE member_tour_progress (
      id BIGSERIAL PRIMARY KEY,
      member_id VARCHAR(64) NOT NULL REFERENCES tenant_members(id) ON DELETE CASCADE,
      tenant_id VARCHAR(64) REFERENCES tenants(id) ON DELETE CASCADE,
      tour_key TEXT NOT NULL CHECK (tour_key ~ '^(tenant|platform)\\.[a-z0-9._-]+$'),
      tour_version INTEGER NOT NULL DEFAULT 1 CHECK (tour_version > 0),
      status TEXT NOT NULL CHECK (status IN ('in_progress', 'dismissed', 'completed')),
      current_step INTEGER NOT NULL DEFAULT 0 CHECK (current_step >= 0),
      started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      completed_at TIMESTAMPTZ,
      dismissed_at TIMESTAMPTZ,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (member_id, tour_key, tour_version)
    );

    CREATE INDEX member_tour_progress_tenant_idx
      ON member_tour_progress (tenant_id, tour_key, status);

    INSERT INTO member_tour_progress
      (member_id, tenant_id, tour_key, tour_version, status, current_step, completed_at)
    SELECT id, tenant_id, 'tenant.initial_setup', 1, 'completed', 0,
           onboarding_tour_completed_at
      FROM tenant_members
     WHERE onboarding_tour_completed_at IS NOT NULL;

    ALTER TABLE tenant_members DROP COLUMN onboarding_tour_completed_at;
  `);
}
