from __future__ import annotations

import json
import urllib.error
import urllib.parse
import urllib.request
import uuid
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from typing import Any, Mapping

_MUTATING_METHODS = {"POST", "PUT", "PATCH"}


class AuthGuardError(Exception):
    """Error raised when an AuthGuard API request fails."""

    def __init__(
        self,
        message: str,
        *,
        status: int = 0,
        code: str = "REQUEST_FAILED",
        retry_after_seconds: int | None = None,
        request_id: str | None = None,
        details: Any = None,
    ) -> None:
        super().__init__(message)
        self.message = message
        self.status = status
        self.code = code
        self.retry_after_seconds = retry_after_seconds
        self.request_id = request_id
        self.details = details


def _normalize_base_url(base_url: str) -> str:
    if not isinstance(base_url, str) or not base_url.strip():
        raise ValueError("base_url must be a non-empty URL string")
    cleaned = base_url.strip()
    parsed = urllib.parse.urlparse(cleaned)
    if parsed.scheme not in {"http", "https"} or not parsed.netloc:
        raise ValueError(f"Invalid base_url: {base_url!r}")
    return cleaned.rstrip("/")


def _require_non_empty(value: str, name: str) -> str:
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f"{name} must be a non-empty string")
    return value.strip()


def _encode_segment(value: str, name: str) -> str:
    segment = _require_non_empty(value, name)
    if segment in {".", ".."}:
        raise ValueError(f"{name} cannot be '.' or '..'")
    return urllib.parse.quote(segment, safe="")


def _parse_retry_after(header_value: str | None) -> int | None:
    if not header_value:
        return None
    text = header_value.strip()
    if text.isascii() and text.isdigit():
        return int(text)
    try:
        dt = parsedate_to_datetime(text)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        diff = int((dt - datetime.now(timezone.utc)).total_seconds())
        return max(0, diff)
    except (TypeError, ValueError):
        return None


class AuthGuardClient:
    """Zero-dependency client for the AuthGuard MFA integration API."""

    def __init__(
        self,
        api_key: str,
        base_url: str,
        timeout: float = 10.0,
    ) -> None:
        self.api_key = _require_non_empty(api_key, "api_key")
        self.base_url = _normalize_base_url(base_url)
        if not isinstance(timeout, (int, float)) or isinstance(timeout, bool) or timeout <= 0:
            raise ValueError("timeout must be a positive number")
        self.timeout = float(timeout)

    def request(
        self,
        method: str,
        path: str,
        *,
        query: Mapping[str, Any] | None = None,
        body: Mapping[str, Any] | None = None,
        idempotency_key: str | None = None,
        timeout: float | None = None,
    ) -> Any:
        upper_method = method.upper()
        normalized_path = path if path.startswith("/") else f"/{path}"
        url = f"{self.base_url}{normalized_path}"
        if query:
            filtered = {k: str(v) for k, v in query.items() if v is not None}
            if filtered:
                url = f"{url}?{urllib.parse.urlencode(filtered)}"

        headers: dict[str, str] = {
            "X-API-Key": self.api_key,
            "Accept": "application/json",
        }
        if upper_method in _MUTATING_METHODS:
            headers["Idempotency-Key"] = idempotency_key or str(uuid.uuid4())
        elif idempotency_key:
            headers["Idempotency-Key"] = idempotency_key

        data_bytes: bytes | None = None
        if body is not None:
            data_bytes = json.dumps(body).encode("utf-8")
            headers["Content-Type"] = "application/json"

        req = urllib.request.Request(url=url, data=data_bytes, headers=headers, method=upper_method)
        effective_timeout = self.timeout if timeout is None else float(timeout)

        try:
            with urllib.request.urlopen(req, timeout=effective_timeout) as resp:
                raw_text = resp.read().decode("utf-8")
                if not raw_text:
                    return None
                try:
                    payload = json.loads(raw_text)
                except json.JSONDecodeError as err:
                    raise AuthGuardError(
                        "AuthGuard returned an invalid JSON response",
                        status=getattr(resp, "status", 0),
                        code="INVALID_RESPONSE",
                    ) from err
                if isinstance(payload, dict) and "data" in payload:
                    return payload["data"]
                return payload
        except urllib.error.HTTPError as err:
            raw_text = err.read().decode("utf-8", errors="replace") if err.fp else ""
            payload: dict[str, Any] | None = None
            if raw_text:
                try:
                    parsed = json.loads(raw_text)
                    payload = parsed if isinstance(parsed, dict) else None
                except json.JSONDecodeError:
                    payload = None

            retry_after = (
                _parse_retry_after(err.headers.get("Retry-After"))
                if err.code == 429 and err.headers
                else None
            )
            request_id = err.headers.get("X-Request-Id") if err.headers else None
            error_obj = payload.get("error") if isinstance(payload, dict) else None
            error_code = (
                error_obj.get("code")
                if isinstance(error_obj, dict) and error_obj.get("code")
                else ("RATE_LIMITED" if err.code == 429 else "REQUEST_FAILED")
            )
            error_message = (
                payload.get("message")
                if isinstance(payload, dict) and payload.get("message")
                else (err.reason or f"AuthGuard request failed with status {err.code}")
            )
            details = error_obj.get("details") if isinstance(error_obj, dict) else None
            raise AuthGuardError(
                str(error_message),
                status=err.code,
                code=str(error_code),
                retry_after_seconds=retry_after,
                request_id=request_id,
                details=details,
            ) from err
        except TimeoutError as err:
            raise AuthGuardError(
                f"AuthGuard request timed out after {effective_timeout}s",
                status=0,
                code="REQUEST_TIMEOUT",
            ) from err
        except urllib.error.URLError as err:
            if isinstance(err.reason, TimeoutError):
                raise AuthGuardError(
                    f"AuthGuard request timed out after {effective_timeout}s",
                    status=0,
                    code="REQUEST_TIMEOUT",
                ) from err
            raise AuthGuardError(
                str(err.reason or "AuthGuard network request failed"),
                status=0,
                code="NETWORK_ERROR",
            ) from err

    # --- Users & Enrollment ---

    def create_user(
        self,
        email: str,
        *,
        external_id: str | None = None,
        idempotency_key: str | None = None,
    ) -> Any:
        body: dict[str, Any] = {"email": email}
        if external_id is not None:
            body["externalId"] = external_id
        return self.request(
            "POST",
            "/api/v2/integration/users",
            body=body,
            idempotency_key=idempotency_key,
        )

    def get_user_status(
        self,
        *,
        email: str | None = None,
        username: str | None = None,
        external_id: str | None = None,
    ) -> Any:
        return self.request(
            "GET",
            "/api/v2/integration/users/status",
            query={"email": email, "username": username, "externalId": external_id},
        )

    def list_devices(self, user_id: str) -> Any:
        return self.request(
            "GET",
            f"/api/v2/integration/users/{_encode_segment(user_id, 'user_id')}/devices",
        )

    def start_enrollment(
        self,
        user_id: str,
        *,
        mode: str | None = None,
        idempotency_key: str | None = None,
    ) -> Any:
        body: dict[str, Any] = {}
        if mode is not None:
            body["mode"] = mode
        return self.request(
            "POST",
            f"/api/v2/integration/users/{_encode_segment(user_id, 'user_id')}/enrollments",
            body=body,
            idempotency_key=idempotency_key,
        )

    def verify_enrollment(
        self,
        user_id: str,
        enrollment_id: str,
        code: str,
        *,
        idempotency_key: str | None = None,
    ) -> Any:
        return self.request(
            "POST",
            f"/api/v2/integration/users/{_encode_segment(user_id, 'user_id')}/enrollments/verify",
            body={"enrollmentId": enrollment_id, "code": code},
            idempotency_key=idempotency_key,
        )

    def verify_totp(
        self,
        user_id: str,
        code: str,
        *,
        idempotency_key: str | None = None,
    ) -> Any:
        return self.request(
            "POST",
            f"/api/v2/integration/users/{_encode_segment(user_id, 'user_id')}/totp/verify",
            body={"code": code},
            idempotency_key=idempotency_key,
        )

    # --- Push Login Challenges ---

    def create_push_challenge(
        self,
        user_id: str,
        *,
        verification_mode: str | None = None,
        end_user_context: Mapping[str, Any] | None = None,
        idempotency_key: str | None = None,
    ) -> Any:
        body: dict[str, Any] = {}
        if verification_mode is not None:
            body["verificationMode"] = verification_mode
        if end_user_context is not None:
            body["endUserContext"] = dict(end_user_context)
        return self.request(
            "POST",
            f"/api/v2/integration/users/{_encode_segment(user_id, 'user_id')}/push-login-challenges",
            body=body,
            idempotency_key=idempotency_key,
        )

    def poll_push_challenge(
        self,
        challenge_id: str,
        challenge_token: str,
        *,
        idempotency_key: str | None = None,
    ) -> Any:
        return self.request(
            "POST",
            f"/api/v2/integration/push-login-challenges/{_encode_segment(challenge_id, 'challenge_id')}/poll",
            body={"challenge_token": challenge_token},
            idempotency_key=idempotency_key,
        )

    # --- Recovery Codes ---

    def verify_recovery_code(
        self,
        user_id: str,
        code: str,
        *,
        idempotency_key: str | None = None,
    ) -> Any:
        return self.request(
            "POST",
            f"/api/v2/integration/users/{_encode_segment(user_id, 'user_id')}/recovery-codes/verify",
            body={"code": code},
            idempotency_key=idempotency_key,
        )

    # --- Trusted Devices ---

    def issue_trusted_device(
        self,
        user_id: str,
        *,
        device_label: str | None = None,
        idempotency_key: str | None = None,
    ) -> Any:
        body: dict[str, Any] = {}
        if device_label is not None:
            body["deviceLabel"] = device_label
        return self.request(
            "POST",
            f"/api/v2/integration/users/{_encode_segment(user_id, 'user_id')}/trusted-devices",
            body=body,
            idempotency_key=idempotency_key,
        )

    def verify_trusted_device(
        self,
        user_id: str,
        device_token: str,
        *,
        idempotency_key: str | None = None,
    ) -> Any:
        return self.request(
            "POST",
            f"/api/v2/integration/users/{_encode_segment(user_id, 'user_id')}/trusted-devices/verify",
            body={"deviceToken": device_token},
            idempotency_key=idempotency_key,
        )

    def revoke_trusted_device(
        self,
        user_id: str,
        device_id: str,
        *,
        idempotency_key: str | None = None,
    ) -> Any:
        return self.request(
            "DELETE",
            f"/api/v2/integration/users/{_encode_segment(user_id, 'user_id')}/trusted-devices/{_encode_segment(device_id, 'device_id')}",
            idempotency_key=idempotency_key,
        )

    # --- Passkeys (WebAuthn) ---

    def get_passkey_registration_options(
        self,
        user_id: str,
        rp_id: str,
        origin: str,
        *,
        rp_name: str | None = None,
        idempotency_key: str | None = None,
    ) -> Any:
        body: dict[str, Any] = {"rpId": rp_id, "origin": origin}
        if rp_name is not None:
            body["rpName"] = rp_name
        return self.request(
            "POST",
            f"/api/v2/integration/users/{_encode_segment(user_id, 'user_id')}/passkeys/register/options",
            body=body,
            idempotency_key=idempotency_key,
        )

    def verify_passkey_registration(
        self,
        user_id: str,
        challenge_id: str,
        response: Mapping[str, Any],
        *,
        device_label: str | None = None,
        require_user_verification: bool | None = None,
        idempotency_key: str | None = None,
    ) -> Any:
        body: dict[str, Any] = {"challengeId": challenge_id, "response": dict(response)}
        if device_label is not None:
            body["deviceLabel"] = device_label
        if require_user_verification is not None:
            body["requireUserVerification"] = require_user_verification
        return self.request(
            "POST",
            f"/api/v2/integration/users/{_encode_segment(user_id, 'user_id')}/passkeys/register/verify",
            body=body,
            idempotency_key=idempotency_key,
        )

    def get_passkey_authentication_options(
        self,
        user_id: str,
        rp_id: str,
        origin: str,
        *,
        idempotency_key: str | None = None,
    ) -> Any:
        return self.request(
            "POST",
            f"/api/v2/integration/users/{_encode_segment(user_id, 'user_id')}/passkeys/authenticate/options",
            body={"rpId": rp_id, "origin": origin},
            idempotency_key=idempotency_key,
        )

    def verify_passkey_authentication(
        self,
        user_id: str,
        challenge_id: str,
        response: Mapping[str, Any],
        *,
        require_user_verification: bool | None = None,
        idempotency_key: str | None = None,
    ) -> Any:
        body: dict[str, Any] = {"challengeId": challenge_id, "response": dict(response)}
        if require_user_verification is not None:
            body["requireUserVerification"] = require_user_verification
        return self.request(
            "POST",
            f"/api/v2/integration/users/{_encode_segment(user_id, 'user_id')}/passkeys/authenticate/verify",
            body=body,
            idempotency_key=idempotency_key,
        )
