# AuthGuard V2 releases

Push to `release/v2` for selective deployment. A manual run on that branch rebuilds everything.
The first run without a successful baseline also builds everything. Release checks compare
against the last successful workflow SHA to include pending changes after failed runs.
A workflow edit selects all three components. A mobile release must pass signing and
artifact upload before a combined server release can proceed.

## EC2 setup

Install Docker with Compose v2 (including --wait and --no-env-resolution), Bash, flock,
curl and GNU coreutils. Give the SSH user Docker access. Create `~/authguard-v2/.env`
with mode 600 and production values for the following variables.

- POSTGRES_USER, POSTGRES_PASSWORD, POSTGRES_DB
- V2_ENCRYPTION_KEY (64 hex characters)
- V2_PUBLIC_API_BASE_URL, V2_CORS_ORIGINS
- V2_SUPER_ADMIN_EMAIL, V2_SUPER_ADMIN_PASSWORD
- V2_FCM_SERVICE_ACCOUNT_JSON (single-line JSON)

The workflow uploads files to `~/authguard-v2/incoming`. For first-time TLS setup, run
`cp incoming/init-ssl.sh .` and `bash init-ssl.sh admin@example.com` from the production directory.
TLS probes validate authguard.duckdns.org when its certificate exists.
Initial deployments without a certificate use HTTP.

## GitHub Actions secrets

- V2_EC2_HOST, V2_EC2_USER and V2_EC2_SSH_KEY for SSH
- GOOGLE_SERVICES_JSON containing the Android Firebase client configuration
- V2_PUBLIC_API_BASE_URL containing the public mobile API URL including /api/v2
- ANDROID_KEYSTORE_BASE64 containing the base64-encoded release keystore
- ANDROID_STORE_PASSWORD, ANDROID_KEY_ALIAS and ANDROID_KEY_PASSWORD for that key

Use the existing distribution key for updates. Keep a secure backup of the keystore.
Local release builds use ANDROID_KEYSTORE_PATH pointing to the decoded file and the
same three signing variables. Debug-signed installations require uninstalling before
installing a differently signed APK. Uninstalling clears local application data.

## Recovery

The script reads legacy .current_tag on upgrade and persists API_TAG and WEB_TAG
in .env after verification. Keep prior SHA images in GHCR. A missing tag on a
partial deployment requires a manual full release. Run Compose from ~/authguard-v2.

Before API migrations the script creates a custom PostgreSQL dump in backups/
and checks its archive listing. Monitor disk space, rotate backups and keep
protected off-host copies. Test restoration in an isolated database.
Use backward-compatible migrations. Add schema first and defer destructive
changes until all rollback versions can tolerate them.

On failure the script restores previous Compose and Nginx files and application
tags, then repeats the probes. The job stays failed. No previous version exists
on first install. Database changes remain in place to preserve later writes.
If rollback fails, stop writes, inspect logs and migration history, and prefer a
forward repair. For recovery, restore a verified dump into a separate database,
reconcile subsequent writes and validate before switching traffic.
