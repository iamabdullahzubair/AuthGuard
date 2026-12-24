# AuthGuard V2 Mobile (Android Authenticator)

## Portal updates

Install the first update-aware release from the portal. Open the app to check
for a newer build, or tap the update icon in the app bar. Resume checks run
after four hours. A failed check never blocks offline codes.

The release workflow uses 1000 plus the mobile workflow run number as the
Android version code. Keep the same signing key, package name and workflow
counter for upgrades. The portal serves `/downloads/version.json` after
publishing the signed APK. Tapping Download opens the fixed HTTPS portal APK
in the browser. Open the download and confirm the Android installer prompt.
Keep existing app data and paired accounts by updating in place.

Android sign-in alerts use the **Sign-in requests** channel. Enable notifications
for AuthGuard in Android settings. The app shows the account and matching
numbers inside the approval sheet, not in the notification text.

Flutter-based mobile authenticator for **AuthGuard V2**, supporting:

- **Offline 6-digit TOTP** generation (30-second interval, SHA-1) with encrypted local secret storage (`flutter_secure_storage`).
- **Cryptographic Device Pairing** using ECDSA P-256 keypairs (`pointycastle`) and IEEE-P1363 SHA-256 signatures.
- **Push Login + Number Matching** approvals via signed challenge polling (`POST /api/v2/end-users/push-login/pending` and `/push-login/respond`).
- **Biometric / Device Lock** on app launch, background resume, and login approvals (`local_auth`, fail-closed when device security is unavailable).
- **QR Code & Payload Pairing** (`mobile_scanner`) supporting AuthGuard V2 JSON payloads and standard `otpauth://` URIs.

---

## Prerequisites

- **Flutter SDK** (`>= 3.50.x`, Dart `>= 3.14.x`)
- **Android SDK** (`compileSdk` / `platforms;android-36`, `build-tools;36.0.0`, `platform-tools`)
- **Android Emulator** or a physical Android device (`minSdk 23`)

---

## Local Development & Emulator Setup

1. Install dependencies:
   ```powershell
   cd V2/mobile
   flutter pub get
   ```
2. Start your V2 backend (default `http://localhost:3100`, configured in `V2/backend/.env`).
3. Launch your Android Emulator or connect a device via USB, then run:
   ```powershell
   flutter run -d emulator-5554
   ```
4. **Emulator Networking:** Inside the Android Emulator, `localhost` refers to the emulator itself. Open **Settings (⚙️)** in the app and set **API Base URL Override** to:
   ```text
   http://10.0.2.2:3100/api/v2
   ```
   *(Cleartext `http://` is permitted **only** in debug builds via `android/app/src/debug/AndroidManifest.xml` and only for local dev hosts `10.0.2.2`, `127.0.0.1`, and `localhost`.)*

---

## Pairing & Testing Flow

1. In the AuthGuard V2 Dashboard, start an **AuthGuard Mobile Enrollment** for an end user.
2. On a physical phone, tap **Pair → Scan QR**. On an emulator, copy the enrollment JSON payload and paste it in **Pair → Paste Payload**.
3. Confirm the target server host in the pairing prompt and tap **Trust & Pair**.
4. Trigger a push login challenge from the V2 integration API — the app polls with adaptive backoff (`10s → 15s → 30s` while in foreground) or on-demand via the top-right notification icon, then presents the 3-number matching approval sheet.

---

## Security & Production Builds

- **HTTPS Enforcement:** Release builds (`flutter build apk --release` / `flutter build appbundle --release`) strictly require `https://` URLs and disable cleartext HTTP traffic in `AndroidManifest.xml`.
- **Verification:**
  ```powershell
  flutter analyze
  flutter test
  ```
