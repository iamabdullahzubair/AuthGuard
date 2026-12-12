# AuthGuard V2 Portal

This is the V2 Next.js portal, isolated from the existing `frontend/` application. It covers tenant registration/sign-in, workspace usage and branding, member and end-user management, TOTP/PWA device setup, API keys, webhook controls and delivery history, activity/audit logs, security sessions, Super Admin tenant onboarding/lifecycle and impersonation, platform analytics, and service health.

## Run locally

1. Copy `.env.example` to `.env.local`.
2. Set `V2_API_BASE_URL` to the V2 API address (default `http://127.0.0.1:3100`). This value is used by Next.js server code only.
3. Keep `V2_SESSION_TTL_DAYS` aligned with the backend value if you customize the session TTL.
4. Install dependencies with `npm ci` and run `npm run dev`.

The portal uses a same-origin Next.js route handler as a backend-for-frontend proxy. The opaque API session token is stored in an `HttpOnly`, `SameSite=Lax` cookie, never in browser storage or a JavaScript response. Server Components use that cookie to fetch protected page data from the V2 API with caching disabled. Set `Secure` cookies automatically by running production behind HTTPS.

Keep V1 and V2 independently deployable. The V2 portal does not call V1 endpoints. The standalone PWA under `frontend/public/pwa` can pair with the V2 API when configured; the V1 web portal remains on V1 until the migration and cutover are separately approved and planned.

Most routes and page shells are Server Components. Client Components are limited to forms, navigation state, and actions that need browser interaction.
