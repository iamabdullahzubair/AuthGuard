export async function up(client) {
  await client.query(`
    UPDATE tenant_members
       SET onboarding_tour_completed_at = NOW()
     WHERE role = 'owner'
       AND is_super_admin = false
       AND onboarding_tour_completed_at IS NULL;
  `);
}
