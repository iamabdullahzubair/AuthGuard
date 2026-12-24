# Authenticator Backend V2

V2 is developed and deployed independently from the existing `backend/` service. It has its own environment file, server entry point, and PostgreSQL database. Do not point `V2_DATABASE_URL` at the v1 database.

## Local setup

1. Create a dedicated PostgreSQL database named `authenticator_v2` (or choose another name).
2. Copy `.env.example` to `.env` and set `V2_DATABASE_URL` to that database.
3. Set `V2_REDIS_URL` to the Redis endpoint. Generate a dedicated encryption key with `node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"` and set `V2_ENCRYPTION_KEY` for all V2 backend processes. It is required at startup, must remain stable across API instances, and must be backed up securely; losing it prevents decryption of enrolled factors. Keep it out of git and do not reuse the v1 encryption key. To pair AuthGuard Mobile App devices, set `V2_PUBLIC_API_BASE_URL` to the externally reachable API origin, configure `V2_FCM_SERVICE_ACCOUNT_PATH` (or `V2_FCM_SERVICE_ACCOUNT_JSON`) for Firebase Cloud Messaging push delivery, and set `V2_CORS_ORIGINS` to the comma-separated exact portal origins.
4. Install dependencies with `npm install`.
5. Review pending migrations with `npm run db:status`.
6. Apply them explicitly with `npm run db:migrate`.
7. Set `V2_SUPER_ADMIN_EMAIL` and `V2_SUPER_ADMIN_PASSWORD` in the environment, then run `npm run auth:bootstrap-super-admin` once. This command creates the single platform administrator and refuses to create another.
8. Start the API with `npm run dev`.

The application does not apply schema changes during startup. Migrations are an explicit deployment step and are serialized with a PostgreSQL advisory lock. Applied migration files are immutable; schema changes go into a new migration. These initial migrations establish the v2 baseline and are not a v1 data migration.

## Migration conventions

- Keep each migration small and focused; name files with an increasing numeric prefix.
- Export `up(client)` from each migration. V2 uses forward-only migrations: fixes and schema changes are added as a new migration instead of automatically reversing a change that may already contain data.
- Never edit a migration after it has been applied. Add a forward migration instead.
- Back up production before applying migrations and apply them once as a release job, before starting new application instances.
- Use expand, backfill, verify, contract when changing structures that deployed code or data already uses.
- Keep seed data in separate idempotent scripts; do not put environment-specific credentials in migrations.

## Current scope

V2 is an independently deployable tenant identity and authenticator platform. It includes tenant registration and lifecycle controls, tenant/member administration, API-key integration, encrypted TOTP enrollment, AuthGuard Mobile pairing and number-matched push approvals, sessions, audit logs, tenant settings/usage, Super Admin analytics and service health, and tenant webhook management. The old `backend/` and `frontend/` remain untouched as the V1 application until a separately planned migration/cutover.

Run the API, `npm run relay:webhooks`, and `npm run worker:webhooks` as separate processes. They may run on separate hosts: configure API and relay with V2 PostgreSQL; configure relay and delivery workers with V2 Redis; configure workers with PostgreSQL for delivery records. The API, frontend, PostgreSQL and Redis can use separate network addresses. Use private network endpoints and TLS/authentication for remote PostgreSQL and Redis connections. Domain code inserts webhook events through `recordWebhookEvent(client, ...)` using the same PostgreSQL transaction as the business update. The relay fans out durable outbox events and publishes stable delivery job IDs to BullMQ; the worker pins outbound HTTPS requests to validated public DNS addresses, signs payloads, and records every attempt. Delivery is at least once; receivers should deduplicate by event ID. Redis persistence and `noeviction` are required in production, with failed-job monitoring and graceful worker shutdown.

Redis connection construction lives in `src/infra/redis/redisClient.js`. The API creates and connects its shared Redis client during startup, then closes it during shutdown. The relay and worker use the same module's BullMQ connection factory because they run as separate processes and need their own connections to the same Redis service.

Process heartbeats are short-lived Redis keys, renewed every 15 seconds with a 45-second TTL. They expire automatically when a process stops and do not write to PostgreSQL. The Admin Console refreshes system health once per minute; an administrator can also refresh it manually.

### Authentication

V2 HTTP responses use the common envelope `{ "success": true, "message": "...", "data": ... }`; errors use `{ "success": false, "message": "...", "error": { "code": "..." } }`. HTTP status codes remain authoritative. The shared implementation is `src/common/APIResponse.js`.

- `POST /api/v2/auth/register` creates a tenant and its first owner account; it cannot create a Super Admin.
- `POST /api/v2/auth/login` signs in either a tenant member or the single bootstrapped Super Admin. Login/registration may include `deviceName` and `deviceType` (`web` or `mobile`) to label the session.
- Authenticated routes: `GET /api/v2/auth/me`, `GET /api/v2/auth/sessions`, `DELETE /api/v2/auth/sessions/:sessionId`, `POST /api/v2/auth/logout`, `POST /api/v2/auth/logout-all`, `POST /api/v2/auth/change-password`.
- Tenant member management has its own `/api/v2/tenant-members` module and is owner-only: `GET /` lists members, `POST /` creates a member, `PATCH /:memberId/role` changes a member's role label, and `DELETE /:memberId` removes a member and cascades its sessions. Create accepts `{ "email": "member@example.com", "password": "initial-password", "role": "Support" }`. New members have `must_change_password = true`; after login they can only read `/auth/me`, change their password, or log out until the password is changed. Role is a tenant-defined label only; it does not grant permissions. Reserved roles (`owner`, `admin`, `super_admin`) cannot be assigned, changed to, or removed through these routes. Email is currently unique across the V2 platform.
- Example login body: `{ "email": "owner@example.com", "password": "…", "deviceName": "Work laptop", "deviceType": "web" }`. The sessions endpoint returns each active session with its ID, label, type, last-seen time, IP, user agent, expiry, and whether it is the current session.
- Super Admin only: `GET /api/v2/super-admin/tenants?search=&limit=20&offset=0` lists tenant workspaces (searches name, slug, owner email, and ID); `POST /api/v2/auth/impersonate/:tenantId` and `POST /api/v2/auth/exit-impersonation` enter/leave a tenant workspace.
- Super Admin tenant lifecycle: `POST /api/v2/super-admin/tenants` onboards a tenant and owner; `PATCH /api/v2/super-admin/tenants/:id` changes name, tier, or active/suspended status; `POST /api/v2/super-admin/tenants/:id/reset-owner-password` resets the owner credential and revokes the owner's sessions. `GET /api/v2/super-admin/overview` returns platform analytics, and `GET /api/v2/super-admin/system-health` reports API, PostgreSQL, Redis, relay and worker health.
- Tenant owners manage branding/verification settings at `/api/v2/tenant/settings` and `/api/v2/tenant/branding`, and view workspace usage at `/api/v2/tenant/stats`.
- Authenticated members can read and persist versioned page-tour progress at `GET /api/v2/tours/:tourKey?version=1` and `PUT /api/v2/tours/:tourKey` with `{ "version": 1, "status": "in_progress|dismissed|completed", "currentStep": 0 }`. Tenant tours are scoped to tenant sessions; `platform.*` tours are available only to non-impersonating Super Admin sessions. Progress is stored per member and tour version.
- Tenant owners manage webhook endpoints at `/api/v2/webhooks` (list/create/update/delete), queue a test at `POST /:webhookId/test`, inspect attempts at `GET /deliveries`, and retry a failed delivery at `POST /deliveries/:deliveryId/retry`. Event types currently include `login.approved`, `login.denied`, and `user.enrolled`. Endpoint creation/update accepts `customHeaders` and `queryParams` as string maps. AuthGuard sends a fixed JSON event envelope (`id`, `event`, `tenantId`, `timestamp`, `data`) and signs the exact body with HMAC; the payload shape cannot be customized. Signing secrets, custom header values, and query values are encrypted at rest and never returned by list/update APIs. AuthGuard owns the HTTP method, JSON content type, and signature/idempotency headers. Endpoint URLs must use HTTPS and outbound destinations are protected against private-address SSRF.
- Sessions are random bearer tokens. Only their SHA-256 hashes are stored in PostgreSQL; sessions have a server-enforced expiry and can be revoked. Login and registration counters use atomic Redis increments with TTL, shared across API instances; the API requires the V2 Redis endpoint at startup.
- Set `V2_TRUST_PROXY_HOPS` to the exact number of trusted reverse-proxy hops when the API is behind a proxy. Leave it at `0` when directly exposed through the network boundary.

### Follow-up optimization

- Before scaling relay volume, reduce idle PostgreSQL polling. Consider adaptive backoff or PostgreSQL `LISTEN/NOTIFY` to wake the relay, while keeping a periodic outbox scan as recovery. PostgreSQL remains the source of truth so a missed notification cannot lose an event.
- Consider a short-lived Redis cache for active-session verification only after metrics show PostgreSQL session lookups are a bottleneck. Keep PostgreSQL authoritative, fall back to it on cache misses/Redis errors, and invalidate cached sessions on logout, password change, impersonation, and session revocation.
- `V2/frontend/` includes controls for listing and revoking multi-device sessions. The backend supports parallel sessions per member and identifies each session by device name/type.
- Member email invitations require selecting and configuring an email delivery provider; until then, tenant member onboarding uses a temporary password and forced password change.

V1 data import and production cutover require a separate inventory, dry-run, reconciliation and rollback plan before any V1 data is moved. The legacy `frontend/` remains on V1; `V2/frontend/` targets V2 APIs and is deployed independently.

### End-user onboarding and MFA

Run `npm run db:migrate` before deploying this module. Tenant owners manage end users at `/api/v2/end-users`; the owner portal includes TOTP setup, enrollment confirmation, enable/disable, removal, and paired-device revocation. Enrollment QR codes and raw secrets are returned only when setup begins, expire after 10 minutes, and must be treated as sensitive. TOTP follows RFC 6238 (SHA-1, six digits, 30-second step); secrets are encrypted with AES-256-GCM using `V2_ENCRYPTION_KEY`. The last accepted counter is persisted in PostgreSQL to reject replays across API instances.

Owners manage tenant-scoped credentials at `/api/v2/api-keys`; revoked and expired keys remain in history and can be permanently deleted by the tenant owner, with a separate audit event retained. Keys have route scopes and expiry dates. Rotation creates a replacement key and keeps the old key valid only for its selected grace period. The raw key is shown once; only its SHA-256 digest is stored. The owner portal's API reference includes the request catalogue and a live request console. `X-API-Key` authenticates the tenant integration routes for user status/create/enable/disable/delete, enrollment start/verify, TOTP verify/reset, device list/revoke, and push challenge/poll. Scopes are `users:read`, `users:write`, `users:manage`, `mfa:verify`, and `push:request`; tenant scope comes from the key and is enforced in repository queries. `live` and `test` are currently key labels, not isolated data environments; both operate on the tenant's actual records.

Tenant integration mutations accept an optional `Idempotency-Key` header. Reusing the same key with the same method, route, query, and request body replays the original response for 24 hours; reusing it with a different request returns HTTP 409. Cached response bodies are encrypted with `V2_ENCRYPTION_KEY` because onboarding/enrollment responses contain one-time TOTP setup secrets. A matching in-progress request returns HTTP 409 and `Retry-After: 2`.

For AuthGuard Mobile App pairing, choose `authguard_mobile` when starting enrollment. Read the QR image from `mobileQr` or the pairing JSON from `mobilePayload`. Mobile pairing requires the device completion endpoint. The authenticator verification route only accepts `authenticator` enrollments. Configure `V2_PUBLIC_API_BASE_URL` and `V2_FCM_SERVICE_ACCOUNT_PATH` (or `V2_FCM_SERVICE_ACCOUNT_JSON`). The QR contains a short-lived pairing token and the TOTP secret; the mobile app posts its FCM (or `mobile_poll`) push subscription, P-256 signing key, and current TOTP proof to `/api/v2/end-users/enrollments/complete`. Push login challenges use signed number-matching decisions, expire after one minute, and are polled once through the API-key-scoped integration endpoint. OTP and push routes apply shared Redis rate limits. Never record QR payloads, TOTP secrets/codes, API keys, private keys or access tokens in logs.
