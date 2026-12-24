export async function up(client) {
  await client.query(`
    ALTER TABLE tenants
      ADD COLUMN auth_policy text NOT NULL DEFAULT 'both'
        CHECK (auth_policy IN ('both','mobile','external')),
      ADD COLUMN push_enabled boolean NOT NULL DEFAULT true,
      ADD CHECK (auth_policy <> 'external' OR NOT push_enabled);

    ALTER TABLE end_user_devices ADD COLUMN legacy_pairing boolean NOT NULL DEFAULT false;
    -- A later external enrollment rotated the old key. Older phones cannot hold that key.
    UPDATE end_user_devices d SET legacy_pairing = true WHERE device_type = 'mobile'
      AND EXISTS (SELECT 1 FROM end_user_totp f WHERE f.end_user_id=d.end_user_id
        AND d.created_at >= f.created_at);

    ALTER TABLE end_user_totp
      DROP CONSTRAINT end_user_totp_end_user_id_key,
      ADD COLUMN device_id varchar(64) UNIQUE REFERENCES end_user_devices(id) ON DELETE CASCADE,
      ADD COLUMN legacy_shared boolean NOT NULL DEFAULT false;
    CREATE INDEX idx_user_totp_factors ON end_user_totp(tenant_id, end_user_id);

    -- A shared secret cannot be split into independent credentials retrospectively.
    UPDATE end_user_totp f SET legacy_shared = true
      WHERE EXISTS (SELECT 1 FROM end_user_devices d
        WHERE d.end_user_id = f.end_user_id AND d.legacy_pairing);
    -- Never re-enable a shared code that a previously revoked phone may still have.
    DELETE FROM end_user_totp f WHERE legacy_shared AND EXISTS (
      SELECT 1 FROM end_user_devices d WHERE d.end_user_id = f.end_user_id
        AND d.legacy_pairing AND (d.revoked_at IS NOT NULL OR d.status <> 'active'));
    UPDATE end_user_enrollments SET completed_at = NOW()
      WHERE completed_at IS NULL AND reuses_active_secret;

    CREATE VIEW allowed_totp_factors AS
      SELECT f.* FROM end_user_totp f JOIN tenants t ON t.id = f.tenant_id
      LEFT JOIN end_user_devices d ON d.id = f.device_id AND d.end_user_id = f.end_user_id
        AND d.tenant_id = f.tenant_id
      WHERE (f.device_id IS NOT NULL AND d.status = 'active' AND d.revoked_at IS NULL
          AND t.auth_policy <> 'external')
        OR (f.device_id IS NULL AND (t.auth_policy = 'both'
          OR (t.auth_policy = 'external' AND NOT f.legacy_shared)));

    CREATE FUNCTION refresh_auth_factors(workspace varchar, person varchar) RETURNS void
    LANGUAGE sql AS $$
      UPDATE end_users u SET two_factor_enabled = (
        EXISTS (SELECT 1 FROM allowed_totp_factors f WHERE f.end_user_id = u.id)
        OR EXISTS (SELECT 1 FROM end_user_devices d JOIN tenants t ON t.id = d.tenant_id
          WHERE d.end_user_id = u.id AND d.status = 'active' AND d.revoked_at IS NULL
            AND d.device_type = 'mobile' AND t.push_enabled)
      ) WHERE u.tenant_id = workspace AND (person IS NULL OR u.id = person)
    $$;
    SELECT refresh_auth_factors(id, NULL) FROM tenants;

    CREATE FUNCTION retire_device_factor() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      DELETE FROM end_user_totp WHERE end_user_id = NEW.end_user_id
        AND (device_id = NEW.id OR (legacy_shared AND NEW.legacy_pairing));
      UPDATE end_user_login_challenges SET status = 'cancelled'
        WHERE responded_by_device_id = NEW.id AND status = 'approved';
      RETURN NEW;
    END $$;
    CREATE TRIGGER retire_device_factor AFTER UPDATE OF revoked_at ON end_user_devices
      FOR EACH ROW WHEN (OLD.revoked_at IS NULL AND NEW.revoked_at IS NOT NULL)
      EXECUTE FUNCTION retire_device_factor();
  `);
}
