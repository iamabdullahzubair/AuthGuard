# AuthGuard

**AuthGuard** is a modern **Two-Factor Authentication (2FA) & Push Approval Platform** built for both everyday users and engineering teams.

Instead of relying on SMS codes or basic authenticator apps alone, AuthGuard combines **standard offline TOTP (6-digit rotating codes)** with **cryptographically signed Push Login Approvals and 2-digit number matching** — protecting accounts against phishing, replay attacks, and MFA push fatigue.

> This `main` branch serves as the public overview for the AuthGuard project. Source code for each generation is maintained on its respective branch below.

---

## Project Branches

| Branch | Description |
|---|---|
| **`main`** | Project overview and comparison between V1 and V2 |
| **`v1/main`** | **AuthGuard V1** — Standalone 2FA system with a custom PWA authenticator |
| **`v2/main`** | **AuthGuard V2** — Multi-tenant 2FA platform with a native Android authenticator app |

---

## V1 vs V2 Comparison

| Feature | AuthGuard V1 (`v1/main`) | AuthGuard V2 (`v2/main`) |
|---|---|---|
| **Scope** | Single-tenant authentication app | **Multi-tenant SaaS platform** |
| **Authenticator App** | Custom **PWA** (Web Push + TOTP) | **Native Android App** (Push + offline TOTP) |
| **Enrollment Model** | Single QR dual-enrollment | **Independent authenticators** (separate key per device/app) |
| **Workspace Policies** | Standard fixed flow | Configurable per workspace (`Both`, `Mobile only`, `External only`, `Push on/off`) |
| **Administration** | Standard account controls | Full **Workspace & Platform Administration** consoles |
| **Developer Integration** | Direct application routes | Scoped **API keys**, interactive **API reference**, and **signed webhooks** |
| **Mobile Security** | ECDSA P-256 & encrypted storage | ECDSA P-256, encrypted storage, **screenshot blocking**, **encrypted backup/restore** |
| **Onboarding** | Standard interface | Guided interactive **page tours** |

---

## AuthGuard V1 (`v1/main`)

AuthGuard V1 is a full-stack authentication system built around a custom **Authenticator Progressive Web App (PWA)**.

### Highlights
- **Single QR Code Dual-Enrollment** — Scanning one QR code configures both standard **RFC 6238 TOTP** (6-digit, 30-second rotating codes) and **Web Push login approvals**.
- **2-Digit Number Matching** — Every login displays a random 2-digit number on screen; the user picks the matching number from 3 options on their device to prevent accidental or fatigue-based approvals.
- **Hardware-Backed Signatures** — Approval responses are signed directly on the device using **ECDSA P-256** and verified server-side.
- **Encrypted Storage** — TOTP secrets are encrypted at rest with **AES-256-GCM** on the server and encrypted locally inside the PWA.
- **Anti-Replay & Recovery Fallbacks** — Single-use login requests, replay protection, and hashed recovery backup codes.

---

## AuthGuard V2 (`v2/main`)

AuthGuard V2 expands the platform into a **multi-tenant 2FA-as-a-Service solution** with a refined web portal, developer integration tools, reliable event webhooks, and a dedicated Android authenticator app.

### 1. Web Console & Workspace Management
- **Modern Interface** — Clean, responsive console designed for desktop and mobile with keyboard navigation and accessibility support.
- **Interactive Guided Tours** — Step-by-step spotlight tours help new users and admins explore each section of the portal quickly.
- **Branding & Sign-In Policy** — Workspace owners customize the authenticator identity (issuer name, colors, logo) and choose which authentication methods are allowed:
  - AuthGuard Mobile + External authenticator apps
  - AuthGuard Mobile only
  - External authenticator apps only
  - Independent toggle for Push Login
- **Sessions & Audit Logs** — Track active signed-in devices (with real client IP and browser details), revoke individual sessions, and review workspace activity history.

### 2. Independent Authenticators
- Every enrolled device or external authenticator app receives its **own independent credential**.
- Removing or revoking a lost phone disables **only that device**, leaving the user's other enrolled authenticators unaffected.
- Users can also revoke a paired device directly from their phone with a signed confirmation request.

### 3. Developer Experience & Webhooks
- **Scoped API Keys** — Manage credentials securely for backend-to-backend integration.
- **Interactive API Reference** — Explore and test supported endpoints directly from the workspace portal.
- **Signed Webhooks** — Receive real-time notifications for enrollment and sign-in events with delivery logs and retry support.

### 4. Native Android Authenticator App
- **QR Pairing & Push Approvals** — Fast pairing with push login notifications, automatic fallback checks, and 2-digit number matching.
- **Sign-In Request Context** — Shows device/browser, IP address, and location (when available) before approving a login.
- **Screen Protection** — Blocks screenshots, screen recording, and recent-apps previews of sensitive codes and QR screens.
- **Local Approval History** — Keeps a private on-device log of recent approved and denied sign-in attempts.
- **Search, Pin & Haptic Copy** — Live account filtering, pin favorite accounts to the top, and tap-to-copy haptic feedback.
- **Manual Setup Key Entry** — Add offline TOTP accounts using a Base32 setup key when a camera is not available.
- **Offline Reliability** — Clear connection status banner with retry while offline TOTP codes continue to work seamlessly.
- **Encrypted Backup & Restore** — Export and restore accounts using a user passphrase protected with **PBKDF2-SHA256** and **AES-256-GCM**.

---

## Security Standards

- **Encryption at Rest**: AES-256-GCM for sensitive authentication secrets
- **Password Hashing**: Argon2id
- **Device Proofs**: ECDSA P-256 cryptographic signatures
- **Phishing & Fatigue Defense**: 2-digit number matching with contextual sign-in details
- **Anti-Replay Protection**: Short-lived, single-use login challenges and monotonic TOTP verification
- **Privacy & Auditability**: Sanitized audit logs that never expose secrets or credentials

---

## Getting Started

```bash
git clone https://github.com/iamabdullahzubair/AuthGuard.git
cd AuthGuard

# Switch to AuthGuard V2
git checkout v2/main

# Or switch to AuthGuard V1
git checkout v1/main
```

---

## Author

Maintained by **Abdullah Zubair** — [github.com/iamabdullahzubair/AuthGuard](https://github.com/iamabdullahzubair/AuthGuard)
