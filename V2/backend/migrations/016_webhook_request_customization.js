export async function up(client) {
  await client.query(`
    ALTER TABLE tenant_webhooks
      ADD COLUMN custom_query_ciphertext TEXT,
      ADD COLUMN custom_query_iv TEXT,
      ADD COLUMN custom_query_tag TEXT,
      ADD COLUMN body_template_ciphertext TEXT,
      ADD COLUMN body_template_iv TEXT,
      ADD COLUMN body_template_tag TEXT;
  `);
}
