export async function up(client) {
  await client.query(`
    -- Keep the previous server image able to write during a rolling upgrade.
    ALTER TABLE end_user_enrollments DROP CONSTRAINT end_user_enrollments_mode_check;
    ALTER TABLE end_user_enrollments ADD CONSTRAINT end_user_enrollments_mode_check
      CHECK (mode IN ('authenticator', 'authguard_mobile', 'authguard_pwa'));
    UPDATE end_user_enrollments SET mode = 'authguard_mobile' WHERE mode = 'authguard_pwa';

    ALTER TABLE end_user_devices ALTER COLUMN device_type SET DEFAULT 'mobile';
    UPDATE end_user_devices SET device_type = 'mobile'
      WHERE device_type = 'pwa' AND push_subscription->>'type' IN ('fcm', 'mobile_poll');
    UPDATE auth_sessions SET device_type = 'web',
      device_name = CASE WHEN device_name = 'Authenticator PWA' THEN 'Browser' ELSE device_name END
      WHERE device_type = 'pwa';
  `);
}
