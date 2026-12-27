from __future__ import annotations

import hashlib
import hmac
import math
import re
import time
from datetime import datetime, timezone
from typing import Union

_HEX_64_RE = re.compile(r"^[a-f0-9]{64}$", re.IGNORECASE)


def _parse_timestamp_seconds(timestamp: Union[str, int, float, datetime]) -> float | None:
    if isinstance(timestamp, datetime):
        dt = timestamp if timestamp.tzinfo is not None else timestamp.replace(tzinfo=timezone.utc)
        ts = dt.timestamp()
        return ts if math.isfinite(ts) else None
    if isinstance(timestamp, (int, float)) and not isinstance(timestamp, bool):
        num = float(timestamp)
        if not math.isfinite(num):
            return None
        return num / 1000.0 if num >= 1e12 else num
    if isinstance(timestamp, str):
        text = timestamp.strip()
        if not text:
            return None
        if re.fullmatch(r"\d+(?:\.\d+)?", text):
            num = float(text)
            if not math.isfinite(num):
                return None
            return num / 1000.0 if num >= 1e12 else num
        try:
            iso = text[:-1] + "+00:00" if text.endswith("Z") else text
            dt = datetime.fromisoformat(iso)
            if dt.tzinfo is None:
                dt = dt.replace(tzinfo=timezone.utc)
            ts = dt.timestamp()
            return ts if math.isfinite(ts) else None
        except ValueError:
            return None
    return None


def verify_webhook_signature(
    payload: Union[str, bytes, bytearray],
    signature: str,
    secret: str,
    *,
    timestamp: Union[str, int, float, datetime, None] = None,
    tolerance_seconds: float | None = None,
    now_seconds: float | None = None,
) -> bool:
    """Verify an AuthGuard webhook signature in constant time.

    Matches backend `buildWebhookHeaders`:
        X-AuthGuard-Signature: sha256=<hex HMAC-SHA256(secret, rawPayload)>
    """
    if not isinstance(secret, str) or not secret:
        return False
    if not isinstance(signature, str) or not signature.strip():
        return False
    if payload is None:
        return False

    if tolerance_seconds is not None:
        if (
            isinstance(tolerance_seconds, bool)
            or not isinstance(tolerance_seconds, (int, float))
            or not math.isfinite(tolerance_seconds)
            or tolerance_seconds < 0
        ):
            return False
        if timestamp is None:
            return False
        ts_sec = _parse_timestamp_seconds(timestamp)
        if ts_sec is None or not math.isfinite(ts_sec):
            return False
        current = time.time() if now_seconds is None else now_seconds
        if (
            isinstance(current, bool)
            or not isinstance(current, (int, float))
            or not math.isfinite(current)
        ):
            return False
        if abs(current - ts_sec) > tolerance_seconds:
            return False

    trimmed_sig = signature.strip()
    provided_hex = (
        trimmed_sig[len("sha256=") :] if trimmed_sig.startswith("sha256=") else trimmed_sig
    )
    if not _HEX_64_RE.match(provided_hex):
        return False

    if isinstance(payload, (bytes, bytearray)):
        payload_bytes = bytes(payload)
    else:
        payload_bytes = str(payload).encode("utf-8")

    expected_hex = hmac.new(
        secret.encode("utf-8"),
        payload_bytes,
        hashlib.sha256,
    ).hexdigest()

    return hmac.compare_digest(expected_hex, provided_hex.lower())
