export async function up(client) {
  await client.query('DROP TABLE IF EXISTS service_heartbeats');
}
