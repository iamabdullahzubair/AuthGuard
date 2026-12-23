import { pool } from '../../db/pool.js';

export async function getProgress({ memberId, tenantId, tourKey, version }) {
  const result = await pool.query(
    `SELECT status, current_step, started_at, completed_at, dismissed_at, updated_at
       FROM member_tour_progress
      WHERE member_id = $1 AND tenant_id IS NOT DISTINCT FROM $2
        AND tour_key = $3 AND tour_version = $4`,
    [memberId, tenantId, tourKey, version]
  );
  return result.rows[0] || null;
}

export async function saveProgress({ memberId, tenantId, tourKey, version, status, currentStep }) {
  const result = await pool.query(
    `INSERT INTO member_tour_progress
       (member_id, tenant_id, tour_key, tour_version, status, current_step,
        completed_at, dismissed_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6,
             CASE WHEN $5 = 'completed' THEN NOW() END,
             CASE WHEN $5 = 'dismissed' THEN NOW() END,
             NOW())
     ON CONFLICT (member_id, tour_key, tour_version) DO UPDATE
       SET tenant_id = EXCLUDED.tenant_id,
           status = EXCLUDED.status,
           current_step = EXCLUDED.current_step,
           completed_at = CASE WHEN EXCLUDED.status = 'completed'
                               THEN COALESCE(member_tour_progress.completed_at, NOW()) END,
           dismissed_at = CASE WHEN EXCLUDED.status = 'dismissed'
                               THEN NOW() END,
           updated_at = NOW()
     RETURNING status, current_step, started_at, completed_at, dismissed_at, updated_at`,
    [memberId, tenantId, tourKey, version, status, currentStep]
  );
  return result.rows[0];
}
