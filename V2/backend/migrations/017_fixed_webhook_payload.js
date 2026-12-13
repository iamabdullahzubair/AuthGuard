export async function up(client) {
  await client.query(`
    ALTER TABLE tenant_webhooks
      DROP COLUMN body_template_ciphertext,
      DROP COLUMN body_template_iv,
      DROP COLUMN body_template_tag;
  `);
}
