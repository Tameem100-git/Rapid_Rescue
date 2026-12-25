"""Environment-driven configuration for Rapid Rescue.
Never hardcode API keys or production secrets in source code.
"""
from __future__ import annotations

import os
import secrets
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent

DATABASE_URL = os.getenv("DATABASE_URL", "")
SQLITE_PATH = Path(os.getenv("SQLITE_PATH", str(BASE_DIR / "rapid_rescue.db")))

# Ephemeral secret generated if AUTH_SECRET env var is not configured.
AUTH_SECRET = os.getenv("AUTH_SECRET") or secrets.token_hex(32)
TOKEN_TTL_SECONDS = int(os.getenv("TOKEN_TTL_SECONDS", "28800"))  # 8 hours

DEMO_MODE = os.getenv("DEMO_MODE", "true").lower() in {"1", "true", "yes"}
ALLOW_ORIGIN = os.getenv("CORS_ALLOW_ORIGINS", "http://localhost:5173,http://127.0.0.1:5173,http://localhost:3000")

# Detection & verification safety thresholds
CV_MIN_AUTO_VERIFY_CONFIDENCE = float(os.getenv("CV_MIN_AUTO_VERIFY_CONFIDENCE", "0.88"))
SENSOR_HIGH_G_THRESHOLD = float(os.getenv("SENSOR_HIGH_G_THRESHOLD", "6.0"))
SENSOR_MODERATE_G_THRESHOLD = float(os.getenv("SENSOR_MODERATE_G_THRESHOLD", "3.5"))
FUSION_DISPATCH_THRESHOLD = float(os.getenv("FUSION_DISPATCH_THRESHOLD", "0.68"))
FUSION_VERIFY_THRESHOLD = float(os.getenv("FUSION_VERIFY_THRESHOLD", "0.35"))

# Dispatch & escalation timing
DISPATCH_ACK_TIMEOUT_SECONDS = int(os.getenv("DISPATCH_ACK_TIMEOUT_SECONDS", "30"))
HOSPITAL_FRESHNESS_MAX_MINUTES = int(os.getenv("HOSPITAL_FRESHNESS_MAX_MINUTES", "60"))

# External adapters (mocked safely when unset)
OSRM_BASE_URL = os.getenv("OSRM_BASE_URL", "")
SMS_PROVIDER = os.getenv("SMS_PROVIDER", "mock")  # "mock" | "twilio" | "msg91"
PUSH_PROVIDER = os.getenv("PUSH_PROVIDER", "mock")
VOICE_PROVIDER = os.getenv("VOICE_PROVIDER", "mock")
SMS_API_KEY = os.getenv("SMS_API_KEY", "")

# Anti-abuse for anonymous bystander reporting
BYSTANDER_RATE_LIMIT_PER_MIN = int(os.getenv("BYSTANDER_RATE_LIMIT_PER_MIN", "5"))
