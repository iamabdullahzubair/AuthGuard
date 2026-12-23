# AuthGuard V2 Deployment (Dedicated EC2)

Deployments trigger **only** on pushes/merges to `release/v2` via `.github/workflows/deploy-v2.yml`.

## 1. EC2 Server Setup (One-Time)

1. Install Docker & Docker Compose v2 on Ubuntu/Amazon Linux EC2.
2. Create `/opt/authguard-v2` (or `$HOME/authguard-v2`) and create `/opt/authguard-v2/.env` with your production V2 secrets:
   - `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB`
   - `V2_ENCRYPTION_KEY` (64 hex chars)
   - `V2_PUBLIC_API_BASE_URL` (e.g. `https://api.yourdomain.com`)
   - `V2_CORS_ORIGINS` (e.g. `https://app.yourdomain.com`)
   - `V2_SUPER_ADMIN_EMAIL`, `V2_SUPER_ADMIN_PASSWORD`
   - `V2_FCM_SERVICE_ACCOUNT_JSON` (full single-line JSON of your Firebase service account)

## 2. GitHub Repository Secrets

Add these secrets under **Settings → Secrets and variables → Actions**:
- `V2_EC2_HOST` — Public IP or DNS of the V2 EC2 instance
- `V2_EC2_USER` — SSH user (e.g. `ubuntu` or `ec2-user`)
- `V2_EC2_SSH_KEY` — Private SSH key for the V2 EC2 instance
- `V2_PUBLIC_API_BASE_URL` — Public HTTPS API URL for mobile release APK builds (e.g. `https://v2.yourdomain.com/api/v2`)
- `GOOGLE_SERVICES_JSON` — Contents of `mobile/android/app/google-services.json`
