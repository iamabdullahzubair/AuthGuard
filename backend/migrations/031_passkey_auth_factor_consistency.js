export async function up(client) {
  await client.query(`
    CREATE OR REPLACE FUNCTION refresh_auth_factors(workspace varchar, person varchar) RETURNS void
    LANGUAGE sql AS $$
      UPDATE end_users u SET two_factor_enabled = (
        EXISTS (SELECT 1 FROM allowed_totp_factors f
          WHERE f.end_user_id = u.id AND f.tenant_id = u.tenant_id)
        OR EXISTS (SELECT 1 FROM end_user_devices d JOIN tenants t ON t.id = d.tenant_id
          WHERE d.end_user_id = u.id AND d.tenant_id = u.tenant_id
            AND d.status = 'active' AND d.revoked_at IS NULL
            AND d.device_type = 'mobile' AND t.push_enabled)
        OR EXISTS (SELECT 1 FROM end_user_passkeys p
          WHERE p.end_user_id = u.id AND p.tenant_id = u.tenant_id
            AND p.revoked_at IS NULL)
      ) WHERE u.tenant_id = workspace AND (person IS NULL OR u.id = person)
    $$;

    CREATE OR REPLACE FUNCTION sync_passkey_auth_factors() RETURNS trigger
    LANGUAGE plpgsql AS $$
    BEGIN
      PERFORM refresh_auth_factors(
        COALESCE(NEW.tenant_id, OLD.tenant_id),
        COALESCE(NEW.end_user_id, OLD.end_user_id)
      );
      RETURN COALESCE(NEW, OLD);
    END $$;

    DROP TRIGGER IF EXISTS sync_passkey_auth_factors ON end_user_passkeys;
    CREATE TRIGGER sync_passkey_auth_factors
      AFTER INSERT OR UPDATE OF revoked_at OR DELETE ON end_user_passkeys
      FOR EACH ROW
      EXECUTE FUNCTION sync_passkey_auth_factors();

    SELECT refresh_auth_factors(p.tenant_id, p.end_user_id)
    FROM (
      SELECT DISTINCT tenant_id, end_user_id
      FROM end_user_passkeys
    ) p;
  `);
}

export async function down(client) {
  await client.query(`
    DROP TRIGGER IF EXISTS sync_passkey_auth_factors ON end_user_passkeys;
    DROP FUNCTION IF EXISTS sync_passkey_auth_factors();

    CREATE OR REPLACE FUNCTION refresh_auth_factors(workspace varchar, person varchar) RETURNS void
    LANGUAGE sql AS $$
      UPDATE end_users u SET two_factor_enabled = (
        EXISTS (SELECT 1 FROM allowed_totp_factors f WHERE f.end_user_id = u.id)
        OR EXISTS (SELECT 1 FROM end_user_devices d JOIN tenants t ON t.id = d.tenant_id
          WHERE d.end_user_id = u.id AND d.status = 'active' AND d.revoked_at IS NULL
            AND d.device_type = 'mobile' AND t.push_enabled)
      ) WHERE u.tenant_id = workspace AND (person IS NULL OR u.id = person)
    $$;

    SELECT refresh_auth_factors(id, NULL) FROM tenants;
  `);
}
