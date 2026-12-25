"""Role-based authentication using stdlib PBKDF2-HMAC-SHA256 and HMAC-signed tokens."""
from __future__ import annotations

import base64
import hashlib
import hmac
import json
import secrets
import time
from typing import Any, Callable

from fastapi import Depends, HTTPException, Header

from . import config

ROLES = {
    "admin",
    "dispatcher",
    "hospital_admin",
    "ambulance_operator",
    "ambulance_driver",
    "police",
    "family",
    "bystander",
}


def hash_password(password: str, salt: str | None = None) -> str:
    salt = salt or secrets.token_hex(16)
    dk = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt.encode("utf-8"), 100_000)
    return f"pbkdf2_sha256${salt}${dk.hex()}"


def verify_password(password: str, stored_hash: str) -> bool:
    try:
        algo, salt, digest = stored_hash.split("$", 2)
        if algo != "pbkdf2_sha256":
            return False
        candidate = hash_password(password, salt)
        return hmac.compare_digest(candidate, stored_hash)
    except Exception:
        return False


def _b64encode(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def _b64decode(raw: str) -> bytes:
    pad = "=" * (-len(raw) % 4)
    return base64.urlsafe_b64decode(raw + pad)


def create_access_token(user: dict[str, Any]) -> str:
    payload = {
        "sub": user["id"],
        "email": user["email"],
        "name": user["full_name"],
        "role": user["role"],
        "org_id": user.get("org_id"),
        "exp": int(time.time()) + config.TOKEN_TTL_SECONDS,
    }
    body = _b64encode(json.dumps(payload, separators=(",", ":")).encode("utf-8"))
    sig = hmac.new(config.AUTH_SECRET.encode("utf-8"), body.encode("ascii"), hashlib.sha256).digest()
    return f"{body}.{_b64encode(sig)}"


def decode_access_token(token: str) -> dict[str, Any]:
    try:
        body, sig_b64 = token.split(".", 1)
        expected = hmac.new(config.AUTH_SECRET.encode("utf-8"), body.encode("ascii"), hashlib.sha256).digest()
        if not hmac.compare_digest(_b64encode(expected), sig_b64):
            raise ValueError("bad signature")
        payload = json.loads(_b64decode(body).decode("utf-8"))
        if payload.get("exp", 0) < time.time():
            raise ValueError("expired")
        payload.setdefault("id", payload.get("sub"))
        payload.setdefault("full_name", payload.get("name"))
        return payload
    except Exception as exc:
        raise HTTPException(status_code=401, detail="Invalid or expired token") from exc


def get_optional_user(authorization: str | None = Header(default=None)) -> dict[str, Any] | None:
    if not authorization:
        return None
    parts = authorization.split(" ", 1)
    if len(parts) != 2 or parts[0].lower() != "bearer":
        return None
    try:
        return decode_access_token(parts[1])
    except HTTPException:
        return None


def get_current_user(authorization: str | None = Header(default=None)) -> dict[str, Any]:
    if not authorization:
        raise HTTPException(status_code=401, detail="Authentication required")
    parts = authorization.split(" ", 1)
    if len(parts) != 2 or parts[0].lower() != "bearer":
        raise HTTPException(status_code=401, detail="Expected Bearer token")
    return decode_access_token(parts[1])


def require_roles(*allowed_roles: str) -> Callable[..., dict[str, Any]]:
    allowed = set(allowed_roles)

    def _checker(user: dict[str, Any] = Depends(get_current_user)) -> dict[str, Any]:
        if user.get("role") not in allowed and user.get("role") != "admin":
            raise HTTPException(
                status_code=403,
                detail=f"Role '{user.get('role')}' is not authorized for this action",
            )
        return user

    return _checker


# Redact sensitive fields depending on caller role (data minimization)
def sanitize_incident_for_role(inc: dict[str, Any], role: str | None) -> dict[str, Any]:
    out = dict(inc)
    if role in {"admin", "dispatcher", "ambulance_operator", "ambulance_driver", "hospital_admin"}:
        return out
    if role == "police":
        # Police receive location, severity, traffic needs — not detailed medical info
        out["medical_requirements"] = ["REDACTED (Medical confidentiality)"]
        return out
    if role == "family":
        out["evidence"] = [
            {"source": e.get("source"), "summary": e.get("summary")}
            for e in out.get("evidence", [])
        ]
        out["medical_requirements"] = []
        return out
    # Anonymous / bystander view
    return {
        "id": out["id"],
        "status": out["status"],
        "severity": out["severity"],
        "address_label": out.get("address_label"),
        "lat": out["lat"],
        "lng": out["lng"],
        "created_at": out["created_at"],
        "assigned_ambulance_id": "ASSIGNED" if out.get("assigned_ambulance_id") else None,
        "assigned_hospital_id": out.get("assigned_hospital_id"),
    }
