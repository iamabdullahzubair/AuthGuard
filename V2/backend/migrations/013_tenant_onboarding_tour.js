export async function up(client) {
  await client.query(`
    ALTER TABLE tenant_members
      ADD COLUMN onboarding_tour_completed_at TIMESTAMPTZ;
  `);
}
