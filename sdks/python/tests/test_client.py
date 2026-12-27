import hashlib
import hmac
import io
import json
import sys
import unittest
import urllib.error
from email.message import Message
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from authguard import AuthGuardClient, AuthGuardError, verify_webhook_signature

API_KEY = f"agv2_test_{'a' * 44}"
BASE_URL = "https://authguard.example.test///"
USER_ID = "11111111-1111-4111-8111-111111111111"
DEVICE_ID = "22222222-2222-4222-8222-222222222222"
CHALLENGE_ID = "33333333-3333-4333-8333-333333333333"


class _FakeResponse:
    def __init__(self, body: dict, status: int = 200):
        self._bytes = json.dumps(body).encode("utf-8")
        self.status = status

    def read(self) -> bytes:
        return self._bytes

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc, tb):
        return False


class TestAuthGuardClient(unittest.TestCase):
    def test_constructor_validation(self):
        with self.assertRaises(ValueError):
            AuthGuardClient("", BASE_URL)
        with self.assertRaises(ValueError):
            AuthGuardClient(API_KEY, "")
        with self.assertRaises(ValueError):
            AuthGuardClient(API_KEY, "ftp://example.com")
        client = AuthGuardClient(API_KEY, BASE_URL)
        self.assertEqual(client.base_url, "https://authguard.example.test")

    def test_headers_and_auto_idempotency_key(self):
        captured = []

        def fake_urlopen(req, timeout=None):
            captured.append((req, timeout))
            return _FakeResponse({"success": True, "data": {"verified": True}})

        client = AuthGuardClient(API_KEY, BASE_URL, timeout=5.0)
        with patch("urllib.request.urlopen", side_effect=fake_urlopen):
            result = client.verify_totp(USER_ID, "123456")

        self.assertEqual(result, {"verified": True})
        req, timeout = captured[0]
        self.assertEqual(timeout, 5.0)
        self.assertEqual(
            req.full_url,
            f"https://authguard.example.test/api/v2/integration/users/{USER_ID}/totp/verify",
        )
        self.assertEqual(req.get_method(), "POST")
        self.assertEqual(req.get_header("X-api-key"), API_KEY)
        self.assertTrue(req.get_header("Idempotency-key"))
        self.assertEqual(json.loads(req.data.decode("utf-8")), {"code": "123456"})

    def test_custom_idempotency_key_and_get_omits_it(self):
        captured = []

        def fake_urlopen(req, timeout=None):
            captured.append(req)
            return _FakeResponse({"success": True, "data": {}})

        client = AuthGuardClient(API_KEY, BASE_URL)
        with patch("urllib.request.urlopen", side_effect=fake_urlopen):
            client.verify_recovery_code(USER_ID, "ABCD-1234", idempotency_key="custom-key-001")
            client.get_user_status(email="user@example.com")

        self.assertEqual(captured[0].get_header("Idempotency-key"), "custom-key-001")
        self.assertIsNone(captured[1].get_header("Idempotency-key"))
        self.assertEqual(
            captured[1].full_url,
            "https://authguard.example.test/api/v2/integration/users/status?email=user%40example.com",
        )

    def test_429_retry_after_and_error_parsing(self):
        headers = Message()
        headers["Content-Type"] = "application/json"
        headers["Retry-After"] = "42"
        headers["X-Request-Id"] = "req_xyz789"
        body = json.dumps(
            {
                "success": False,
                "message": "Push MFA cooldown active",
                "error": {"code": "PUSH_MFA_COOLDOWN"},
            }
        ).encode("utf-8")
        http_err = urllib.error.HTTPError(
            url="https://authguard.example.test/api/v2/integration/users/x/push-login-challenges",
            code=429,
            msg="Too Many Requests",
            hdrs=headers,
            fp=io.BytesIO(body),
        )

        client = AuthGuardClient(API_KEY, BASE_URL)
        with patch("urllib.request.urlopen", side_effect=http_err):
            with self.assertRaises(AuthGuardError) as ctx:
                client.create_push_challenge(USER_ID)

        err = ctx.exception
        self.assertEqual(err.status, 429)
        self.assertEqual(err.code, "PUSH_MFA_COOLDOWN")
        self.assertEqual(err.message, "Push MFA cooldown active")
        self.assertEqual(err.retry_after_seconds, 42)
        self.assertEqual(err.request_id, "req_xyz789")

    def test_dot_segment_rejected(self):
        client = AuthGuardClient(API_KEY, BASE_URL)
        with self.assertRaises(ValueError):
            client.list_devices("..")
        with self.assertRaises(ValueError):
            client.list_devices(".")

    def test_non_ascii_retry_after_and_invalid_2xx_json(self):
        headers = Message()
        headers["Retry-After"] = "²"
        body = json.dumps(
            {
                "success": False,
                "message": "Rate limited",
                "error": {"code": "RATE_LIMITED"},
            }
        ).encode("utf-8")
        http_err = urllib.error.HTTPError(
            url="https://authguard.example.test/api/v2/integration/users/x/totp/verify",
            code=429,
            msg="Too Many Requests",
            hdrs=headers,
            fp=io.BytesIO(body),
        )

        client = AuthGuardClient(API_KEY, BASE_URL)
        with patch("urllib.request.urlopen", side_effect=http_err):
            with self.assertRaises(AuthGuardError) as ctx:
                client.verify_totp(USER_ID, "123456")
        self.assertIsNone(ctx.exception.retry_after_seconds)

        class _NonJsonResponse:
            status = 200

            def read(self):
                return b"<html>not json</html>"

            def __enter__(self):
                return self

            def __exit__(self, exc_type, exc, tb):
                return False

        with patch("urllib.request.urlopen", return_value=_NonJsonResponse()):
            with self.assertRaises(AuthGuardError) as ctx2:
                client.get_user_status(email="user@example.com")
        self.assertEqual(ctx2.exception.code, "INVALID_RESPONSE")
        self.assertEqual(ctx2.exception.status, 200)

    def test_exact_integration_routes(self):
        routes = []

        def fake_urlopen(req, timeout=None):
            routes.append((req.get_method(), req.full_url.split("https://authguard.example.test")[1]))
            return _FakeResponse({"success": True, "data": {"ok": True}})

        client = AuthGuardClient(API_KEY, BASE_URL)
        with patch("urllib.request.urlopen", side_effect=fake_urlopen):
            client.start_enrollment(USER_ID, mode="authenticator")
            client.verify_enrollment(USER_ID, CHALLENGE_ID, "123456")
            client.create_push_challenge(USER_ID, verification_mode="number_choice")
            client.poll_push_challenge(CHALLENGE_ID, "tok_" + "x" * 40)
            client.issue_trusted_device(USER_ID, device_label="Laptop")
            client.verify_trusted_device(USER_ID, "dev_tok")
            client.revoke_trusted_device(USER_ID, DEVICE_ID)
            client.get_passkey_registration_options(USER_ID, "example.com", "https://example.com")
            client.verify_passkey_registration(USER_ID, CHALLENGE_ID, {"id": "c1"})
            client.get_passkey_authentication_options(USER_ID, "example.com", "https://example.com")
            client.verify_passkey_authentication(USER_ID, CHALLENGE_ID, {"id": "c1"})

        self.assertEqual(
            routes,
            [
                ("POST", f"/api/v2/integration/users/{USER_ID}/enrollments"),
                ("POST", f"/api/v2/integration/users/{USER_ID}/enrollments/verify"),
                ("POST", f"/api/v2/integration/users/{USER_ID}/push-login-challenges"),
                ("POST", f"/api/v2/integration/push-login-challenges/{CHALLENGE_ID}/poll"),
                ("POST", f"/api/v2/integration/users/{USER_ID}/trusted-devices"),
                ("POST", f"/api/v2/integration/users/{USER_ID}/trusted-devices/verify"),
                ("DELETE", f"/api/v2/integration/users/{USER_ID}/trusted-devices/{DEVICE_ID}"),
                ("POST", f"/api/v2/integration/users/{USER_ID}/passkeys/register/options"),
                ("POST", f"/api/v2/integration/users/{USER_ID}/passkeys/register/verify"),
                ("POST", f"/api/v2/integration/users/{USER_ID}/passkeys/authenticate/options"),
                ("POST", f"/api/v2/integration/users/{USER_ID}/passkeys/authenticate/verify"),
            ],
        )


class TestVerifyWebhookSignature(unittest.TestCase):
    def test_valid_tampered_wrong_secret_and_replay_window(self):
        secret = "whsec_test_secret_value_12345"
        timestamp = "2026-12-26T23:54:00.000Z"
        payload = json.dumps(
            {
                "id": "evt_001",
                "event": "mfa.verified",
                "tenantId": "tenant_123",
                "timestamp": timestamp,
                "data": {"userId": USER_ID},
            },
            separators=(",", ":"),
        )
        digest = hmac.new(secret.encode("utf-8"), payload.encode("utf-8"), hashlib.sha256).hexdigest()
        header = f"sha256={digest}"

        self.assertTrue(
            verify_webhook_signature(
                payload,
                header,
                secret,
                timestamp=timestamp,
                tolerance_seconds=300,
                now_seconds=1798329250.0,
            )
        )
        self.assertFalse(verify_webhook_signature(payload + " ", header, secret))
        self.assertFalse(verify_webhook_signature(payload, header, "wrong_secret"))
        self.assertFalse(
            verify_webhook_signature(
                payload,
                header,
                secret,
                timestamp=timestamp,
                tolerance_seconds=5,
                now_seconds=1798329250.0,
            )
        )
        self.assertFalse(
            verify_webhook_signature(
                payload,
                header,
                secret,
                tolerance_seconds=300,
                now_seconds=1798329250.0,
            )
        )
        self.assertFalse(
            verify_webhook_signature(
                payload,
                header,
                secret,
                timestamp=timestamp,
                tolerance_seconds=float("nan"),
                now_seconds=1798329250.0,
            )
        )
        self.assertFalse(
            verify_webhook_signature(
                payload,
                header,
                secret,
                timestamp=timestamp,
                tolerance_seconds=float("inf"),
                now_seconds=1798329250.0,
            )
        )
        self.assertFalse(verify_webhook_signature(payload, "sha256=invalid", secret))
        self.assertTrue(verify_webhook_signature(payload.encode("utf-8"), digest, secret))


if __name__ == "__main__":
    unittest.main()
