# RAPID RESCUE — Every Second Counts

**AI-Powered Autonomous Emergency Response & Ambulance Coordination Platform**

An end-to-end emergency coordination prototype built on top of the visual identity of `https://tameem.wwislib.com/`, transforming it from a single client-side 3D scripted demo into a live backend-driven dispatch, triage, hospital-matching, routing, communication, and offline-resilience platform.

> **Important:** This is an emergency coordination system — **NOT** an ambulance-booking marketplace. Zero commissions, bidding, or revenue-based hospital rankings exist anywhere in the codebase.

---

## Quick Start

### 1. Backend (Python FastAPI + WebSockets + SQLite WAL)
```powershell
pip install -r backend/requirements.txt
python -m uvicorn backend.main:app --reload --port 8000
```
API docs: `http://localhost:8000/docs`

### 2. Frontend (React + TypeScript + Vite + Tailwind + Leaflet)
```powershell
cd frontend
npm install
npm run dev
```
Open: `http://localhost:5173`

*(Note: Vite proxies `/api` and `/ws` directly to `http://127.0.0.1:8000`.)*

---

## Environment Variables (`backend/config.py`)
No secrets or API keys are hardcoded.
- `AUTH_SECRET` — HMAC signing key for bearer tokens (ephemeral CSPRNG generated if unset)
- `DATABASE_URL` — production PostgreSQL/PostGIS DSN (schema in `backend/schema_postgis.sql`)
- `SQLITE_PATH` — local SQLite path (default `backend/rapid_rescue.db`)
- `OSRM_BASE_URL` — optional external OSRM routing endpoint
- `SMS_PROVIDER`, `PUSH_PROVIDER`, `VOICE_PROVIDER`, `SMS_API_KEY` — pluggable alert providers (default `mock`)
- `DISPATCH_ACK_TIMEOUT_SECONDS` — ambulance acknowledgement timeout (default `30`)

---

## Initial Role Security Codes (Modifiable inside Admin → Registry & Codes)
Set custom env vars (`RR_ADMIN_CODE`, `RR_DRIVER_CODE`, `RR_HOSPITAL_CODE`, `RR_POLICE_CODE`) in production, or change them inside the Administrator portal at any time.

| Role | Initial Default Code |
|------|----------------------|
| Administrator | `ADMIN-2026` |
| Ambulance Driver | `DRIVER-108` |
| Hospital ER Staff | `HOSP-ER-24` |
| Traffic Police | `POLICE-100` |
| Public Citizen | *No login required* |

## Demo Role Accounts (optional email login)
| Role | Email | Password |
|------|-------|----------|
| Admin | `admin@rapidrescue.demo` | `RapidAdmin!2026` |
| Dispatcher | `dispatcher@rapidrescue.demo` | `Dispatch!2026` |
| Hospital Admin | `hospital@rapidrescue.demo` | `Hospital!2026` |
| Ambulance Operator | `operator@rapidrescue.demo` | `Fleet!2026` |
| Ambulance Driver | `driver@rapidrescue.demo` | `Driver!2026` |
| Police | `police@rapidrescue.demo` | `Traffic!2026` |
| Family | `family@rapidrescue.demo` | `Family!2026` |

---

## Transparency Matrix: Implemented vs Simulated vs Real-World Integration

| Capability | Status | Notes |
|---|---|---|
| Atomic Dispatch Locking & Double-Booking Guard | **Fully Implemented** | SQLite `BEGIN IMMEDIATE` + partial unique index `idx_unique_active_amb_dispatch` |
| Multi-Incident Clinical Triage Priority Queue & Preemption | **Fully Implemented** | START-aligned triage levels, victims, wait-time escalation, documented tie-breaker |
| Hospital Selection Engine & Anti-Commercial Ranking | **Fully Implemented** | Rejects hospitals lacking ICU/ventilators/specialists or on `DIVERT`/`CLOSED`; tracks data staleness |
| Stage 1 & Stage 2 Travel-Time Routing | **Fully Implemented** | Dijkstra over weighted road graph with traffic multipliers, closures, alternatives |
| Offline Mode, SMS Fallback & Store-and-Forward Sync | **Fully Implemented** | Honest `OFFLINE_STORED`/`FAILED` states, `<=160` char SMS payload, local browser SOS queue, cached vector map |
| RBAC Auth & Data Minimization | **Fully Implemented** | PBKDF2-HMAC-SHA256 + signed tokens; redacts medical fields for Police/Family/Bystander |
| Scenarios A–K Verification Suite | **Fully Implemented** | Executable via UI (`Scenarios A–K` tab) or `POST /api/scenarios/{id}/run` |
| Vehicle Sensor Telemetry (`ESP32`/`MPU6050`) | **Simulated + Webhook Ready** | Real math thresholds (`g_force`, `gyro_mag`, `airbag`); requires physical ESP32 hardware |
| Computer Vision Frame Analysis | **Hybrid Fallback** | Uses OpenCV Canny/HSV if installed; transparent NumPy/Pillow analyzer otherwise; YOLO requires `ultralytics` |
| GPS, Hospital Beds, Traffic Conditions | **Simulated (DEMO DATA)** | Labeled throughout UI; requires real hospital EHR/EMS AVL/traffic API feeds |
| SMS / Push / Voice Notifications | **Mock Adapter** | Requires Twilio/MSG91/FCM credentials & official sender IDs |
| Traffic-Signal Preemption & Dedicated Lanes | **Not Assumed** | Requires authorized municipal traffic-control infrastructure integration |
| PostgreSQL + PostGIS Production DB | **Schema Provided** | See `backend/schema_postgis.sql` (local runtime uses SQLite for zero setup) |
