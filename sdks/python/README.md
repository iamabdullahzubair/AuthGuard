# `zunoo-authguard` (Python SDK)

Zero-dependency Python (>= 3.10) SDK for the AuthGuard MFA integration API and webhook signature verification.

## Install

```bash
pip install zunoo-authguard
```

## Quickstart

```python
import os
from authguard import AuthGuardClient, AuthGuardError, verify_webhook_signature

client = AuthGuardClient(
    api_key=os.environ["AUTHGUARD_API_KEY"],
    base_url="https://authguard.example.com",
    timeout=10.0,
)

# 1. Enrollment & TOTP verification
enrollment = client.start_enrollment(user_id, mode="authenticator")
client.verify_enrollment(user_id, enrollment["enrollmentId"], "123456")
totp_result = client.verify_totp(user_id, "654321")

# 2. Push login challenge create & poll
challenge = client.create_push_challenge(user_id, verification_mode="number_choice")
status = client.poll_push_challenge(challenge["challengeId"], challenge["challengeToken"])

# 3. Recovery code verification
client.verify_recovery_code(user_id, "ABCD-EFGH-1234")

# 4. Trusted devices (issue, verify, revoke)
trusted = client.issue_trusted_device(user_id, device_label="MacBook Pro")
client.verify_trusted_device(user_id, trusted["deviceToken"])
client.revoke_trusted_device(user_id, trusted["id"])

# 5. Passkeys (WebAuthn)
reg_opts = client.get_passkey_registration_options(
    user_id,
    rp_id="example.com",
    origin="https://app.example.com",
    rp_name="Example App",
)
client.verify_passkey_registration(
    user_id,
    reg_opts["challengeId"],
    attestation_response,
    device_label="YubiKey",
)

auth_opts = client.get_passkey_authentication_options(
    user_id,
    rp_id="example.com",
    origin="https://app.example.com",
)
client.verify_passkey_authentication(user_id, auth_opts["challengeId"], assertion_response)
```

## Required API Key Scopes

Grant each API key only the scopes your integration needs:

| Scope | Operations |
| --- | --- |
| `users:read` | Look up user and enrollment status |
| `users:write` | Create users and `start_enrollment` |
| `users:manage` | Disable, delete, reset factors, revoke devices |
| `mfa:verify` | `verify_enrollment`, `verify_totp` |
| `recovery:verify` | `verify_recovery_code` |
| `trusted_devices:manage` | `issue_trusted_device`, `verify_trusted_device`, `revoke_trusted_device` |
| `passkeys:manage` | `get_passkey_registration_options`, `verify_passkey_registration`, `get_passkey_authentication_options`, `verify_passkey_authentication` |
| `push:request` | `create_push_challenge`, `poll_push_challenge` |

## Error Handling

All API errors raise `AuthGuardError` with `status`, `code`, `message`, `retry_after_seconds` (populated on `429`), and `request_id`.

```python
try:
    client.verify_totp(user_id, "000000")
except AuthGuardError as exc:
    if exc.status == 429:
        print(f"Rate limited; retry in {exc.retry_after_seconds}s")
```

Every mutating request (`POST`, `PUT`, `PATCH`) automatically attaches a UUID `Idempotency-Key` header. Pass `idempotency_key="your-key"` to override it for safe retries.

## Webhook Verification

```python
is_valid = verify_webhook_signature(
    payload=raw_request_body_bytes,
    signature=headers["X-AuthGuard-Signature"],
    secret=os.environ["AUTHGUARD_WEBHOOK_SECRET"],
    timestamp=headers.get("X-AuthGuard-Timestamp"),
    tolerance_seconds=300,
)
```
