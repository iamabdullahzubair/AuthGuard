# AuthGuard

**AuthGuard** is a modern, self-hostable **Two-Factor Authentication (2FA) & Push Approval Platform** built for both everyday users and engineering teams.

Instead of relying on SMS codes or basic authenticator apps alone, AuthGuard combines **standard TOTP (6-digit offline codes)** with **cryptographically signed Push Login Approvals and 2-digit number matching** — protecting accounts against phishing, replay attacks, and MFA push fatigue.

> **Important:** This `main` branch is a **clean documentation hub**. The full source code for each generation lives on its dedicated branch below.

---

## Branch Map

| Branch | Purpose | Deployment Trigger |
|---|---|---|
| **`main`** | Documentation hub & project overview (this README) | — |
| **`v2/main`** | **AuthGuard V2** — active development (Multi-tenant SaaS + Flutter Android app) | CI |
| **`release/v2`** | **AuthGuard V2** — production release branch | GHCR Docker build → EC2 deploy (`deploy-v2.yml`) |
| **`v1/main`** | **AuthGuard V1** — stable V1 codebase (PWA Dual TOTP + Web Push) | CI (`ci.yml`) |
| **`release/v1`** | **AuthGuard V1** — production release branch | GHCR Docker build → EC2 deploy (`deploy-v1.yml`) |
| **`prod`** | Legacy pre-GHCR static deployment branch (archived reference) | Legacy `deploy.yml` |

```mermaid
flowchart LR
    M["main (Docs Hub)"]
    V1D["v1/main (V1 Dev)"] -->|PR / Merge| V1R["release/v1 (V1 Prod)"]
    V2D["v2/main (V2 Dev)"] -->|PR / Merge| V2R["release/v2 (V2 Prod)"]
    V1R --> GHCR1["GHCR Images + EC2 Deploy"]
    V2R --> GHCR2["GHCR Images + EC2 Deploy"]
```

---

## Quick Comparison: V1 vs V2

| Capability | AuthGuard V1 (`v1/main`) | AuthGuard V2 (`v2/main`) |
|---|---|---|
| **Architecture** | Single-tenant auth app | **Multi-tenant SaaS platform** |
| **Authenticator App** | Custom **PWA** (Web Push + TOTP) | **Native Flutter Android App** (FCM + polling fallback + offline TOTP) |
| **Enrollment Model** | Single QR dual-enrollment | **Independent authenticators** (separate secret per device/external app) |
| **Workspace Policy** | Fixed behavior | Configurable per tenant (`Both`, `Mobile only`, `External only`, `Push on/off`) |
| **Admin Console** | Basic user flows | **Super Admin console** with tenant lifecycle, health & scoped impersonation |
| **Developer API** | Direct app routes | Scoped **API keys**, interactive **Developer Portal** & idempotent integration API |
| **Webhooks** | — | **Signed webhooks** with PostgreSQL outbox relay + BullMQ/Redis worker |
| **Security & Privacy** | ECDSA P-256, AES-256-GCM, recovery codes | ECDSA P-256, AES-256-GCM, **FLAG_SECURE**, real IP/geo context, **encrypted backup/restore** |
| **Onboarding** | Standard UI | Interactive **Midnight Glass Page Tours** with reticle spotlight |

---

## What is AuthGuard V1? (`v1/main`)

AuthGuard V1 is a full-stack authentication system built around a custom **Authenticator Progressive Web App (PWA)**.

### Key Features (V1)
- **Single QR Code Dual-Enrollment** — Scanning one QR code sets up both:
  - Standard **RFC 6238 TOTP** (6-digit, 30s rotating window, SHA-1).
  - **Web Push login approvals** via VAPID subscription and hardware-backed **ECDSA P-256** keys.
- **Push Fatigue Protection (2-Digit Number Matching)** — Every sign-in shows a 2-digit number on screen; the user chooses the matching number from 3 randomized options on their device.
- **Hardware-Backed WebCrypto Signatures** — Private keys are generated with `extractable: false`; signed payloads are verified server-side with Node.js `crypto.verify`.
- **Encryption at Rest** — Backend encrypts TOTP secrets with **AES-256-GCM**; the PWA encrypts local secrets inside IndexedDB.
- **Anti-Replay & Graceful Fallbacks** — Single-use login challenges (60s TTL), enroll tokens (5 min TTL), TOTP window replay protection, plus 10 hashed recovery backup codes.
- **Production Hardening** — Rate limiting with account lockout, automatic cleanup of expired push subscriptions (`410/404`), `helmet`, restricted CORS, and sanitized audit logs.

---

## What is AuthGuard V2? (`v2/main`)

AuthGuard V2 evolves V1 into a **multi-tenant 2FA-as-a-Service platform** with a modern web console, developer integration APIs, signed webhooks, and a dedicated native Android authenticator app.

### 1. Multi-Tenant Console & Control Room (Next.js)
- **Modern Indigo / Midnight / Aqua Design System** — Dedicated scrollable console shell, sticky table headers, responsive mobile drawer, keyboard-accessible controls, and `prefers-reduced-motion` support.
- **Interactive Page Tours** — Built-in **Midnight Glass Guide Deck** with animated reticle spotlight, clickable segmented progress rail, and keyboard navigation (`←`, `→`, `Esc`) persisted per user.
- **Workspace Settings & Auth Policy** — Tenant owners control workspace branding (issuer name, colors, logo) and enforce enrollment policies:
  - `AuthGuard Mobile + External authenticators`
  - `AuthGuard Mobile only`
  - `External authenticators only`
  - Toggle **Push login** independently
- **Super Admin Operations** — Manage tenants, tiers (`developer`, `pro`, `enterprise`), suspend/reactivate workspaces, reset owner credentials, monitor system health (API, PostgreSQL, Redis, workers), and open audited impersonation sessions.
- **Sessions & Audit Logs** — Full audit history of logins, policy updates, API key actions, enrollment events, and impersonation — with active session management and device revocation.

### 2. Independent Authenticators & Security Model
- Every enrolled factor (external authenticator app **or** AuthGuard Mobile device) gets its **own independent secret** in PostgreSQL (`end_user_totp` linked per `device_id`).
- Revoking a lost phone immediately deletes only that phone's factor and cancels its approved login challenges — without locking out the user's other factors.
- Policy changes atomically cancel disallowed pending enrollments/challenges and recalculate `two_factor_enabled` via database views and functions (`allowed_totp_factors`, `refresh_auth_factors()`).
- **Device Self-Revocation** — Users can remove a paired account directly from their phone; the app sends an ECDSA-signed `AuthGuard-Revoke-Device` proof to revoke the pairing server-side before clearing local storage.

### 3. Global Client Context (Real IP, User-Agent & Location)
- **Multi-container safe & stateless** across any number of frontend/backend replicas:
  - Frontend canonical helper (`frontend/src/lib/client-context.ts`) forwards `X-Forwarded-For`, `X-Real-IP`, `User-Agent`, and trusted edge/CDN geo headers from Next.js API proxies and SSR calls without appending the container IP.
  - Backend canonical helper (`backend/src/common/clientContext.js`) normalizes Express `trust proxy`-verified `req.ip` (`V2_TRUST_PROXY_HOPS`), detects private/loopback IPs, and enriches sessions, audit logs, rate limits, and push login challenges with device & optional geolocation metadata.

### 4. Developer Platform & Signed Webhooks
- **Scoped API Keys** (`agv2_live_*` / `agv2_test_*`) — Shown once on creation, hashed in storage, revocable at any time.
- **Interactive API Reference** — Test live tenant & mobile endpoints right inside the portal with safe retry semantics (`Idempotency-Key`).
- **Reliable Webhooks** — Transactional outbox pattern (`webhook-relay` + BullMQ `webhook-worker`) delivers signed events (`user.enrolled`, `login.approved`, `login.denied`, etc.) with delivery logs and manual retries.

### 5. Native Flutter Android App (`mobile/`)
Built specifically for daily reliability and defense-in-depth:
- **QR Pairing & Push Approvals** — Native **ECDSA P-256** device keypair, FCM push notifications with automatic foreground **polling fallback**, and 2-digit number matching.
- **Rich Push Approval Context** — Shows the sign-in request's **browser/device**, **IP address**, and **location** (when available) right inside the approval sheet and notification body.
- **Android `FLAG_SECURE`** — Blocks screenshots, screen recording, and recent-apps previews of TOTP codes and QR screens.
- **Release-Hardened Settings** — Optional biometric/device-lock protection and debug-only API base URL override (completely hidden and ignored in release builds).
- **Local Encrypted Approval History** — Stores the latest 50 approved/denied decisions securely on device with device/IP/location summary.
- **Search, Pin & Haptic Copy** — Live account filtering (auto-shown for 2+ accounts), pin favorites to the top, and haptic feedback on tap-to-copy.
- **Manual Base32 Setup Key Entry** — Add offline TOTP accounts via `Setup Key` tab when a camera isn't available.
- **Offline / Connection Health Banner** — Clear inline indicator with one-tap **Retry** when the server is unreachable (offline TOTP codes continue to work).
- **AES-256-GCM Encrypted Backup & Restore** — Export/restore paired accounts using **PBKDF2-HMAC-SHA256** (`100,000` iterations) + **AES-256-GCM** encrypted JSON backups with zero cloud lock-in.

---

## V2 System Architecture

```mermaid
flowchart TB
    Browser["Web Browser (Portal / Admin)"]
    Mobile["AuthGuard Android App (Flutter)"]
    Backend["Customer Backend (X-API-Key)"]
    Nginx["Nginx Reverse Proxy (TLS + Real IP Headers)"]
    Web["Next.js Portal & API Proxies"]
    API["Express V2 API (trust proxy + clientContext)"]
    PG["PostgreSQL 16 (Data + Outbox + Migrations)"]
    Redis["Redis 7 (Rate Limits + BullMQ)"]
    Relay["Webhook Outbox Relay"]
    Worker["Webhook Worker"]
    FCM["Firebase Cloud Messaging (Push)"]

    Browser --> Nginx
    Mobile --> Nginx
    Backend --> Nginx
    Nginx --> Web
    Nginx --> API
    Web --> API
    API --> PG
    API --> Redis
    API --> FCM
    Relay --> PG
    Relay --> Redis
    Worker --> Redis
    Worker --> PG
```

---

## Getting Started (For Developers)

Clone the repository and switch to the version you want to work on:

```bash
git clone https://github.com/iamabdullahzubair/AuthGuard.git
cd AuthGuard

# Work on AuthGuard V2 (Active)
git checkout v2/main

# Or work on AuthGuard V1 (Stable)
git checkout v1/main
```

### Proxy Hop Configuration (`V2_TRUST_PROXY_HOPS`)
To record accurate client IPs (and prevent `X-Forwarded-For` spoofing) across Docker containers:

| Deployment Topology | `V2_TRUST_PROXY_HOPS` |
|---|---|
| Local dev (direct to Express API) | `0` |
| `Client → Nginx → API` (EC2 Docker Compose default) | `1` |
| `Client → Cloudflare / ALB → Nginx → API` | `2` |

### Deployment Workflow
- **V2**: Develop on `v2/main` → merge/push to `release/v2` → GitHub Actions builds GHCR images, runs migrations, and deploys via Docker Compose.
- **V1**: Develop on `v1/main` (triggers `ci.yml`) → merge/push to `release/v1` → GitHub Actions runs `deploy-v1.yml` and deploys via Docker Compose.

---

## Security Highlights
- **No plaintext secrets**: TOTP secrets encrypted with AES-256-GCM at rest; passwords hashed with **Argon2id**.
- **Anti-phishing & anti-fatigue**: 2-digit number matching + ECDSA P-256 signed push approvals.
- **Anti-replay**: Single-use challenges (60s TTL), nonces, and per-factor monotonic TOTP counter tracking.
- **Zero trust proxy headers**: Express `trust proxy` hop count prevents rate-limit bypass and audit IP spoofing.
- **Audited operations**: Tenant settings, factor lifecycle, auth events, and impersonation sessions are logged cleanly without leaking secrets.

---

## Repository Ownership
Maintained by **Abdullah Zubair** — [github.com/iamabdullahzubair/AuthGuard](https://github.com/iamabdullahzubair/AuthGuard)
