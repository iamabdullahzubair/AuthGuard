// Intentionally does NOT auto-grant new credential-management scopes
// ('recovery:verify', 'trusted_devices:manage', 'passkeys:manage') to existing
// 'mfa:verify' API keys. Least-privilege policy requires tenant owners to
// explicitly opt in when issuing or updating API keys.
export async function up() {
  // No-op: new scopes are opt-in only.
}

export async function down() {
  // No-op: nothing was modified in up().
}
