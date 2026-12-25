"""RAPID RESCUE — FastAPI Backend & Real-Time WebSocket Hub."""
from __future__ import annotations

import asyncio
import json
import os
import secrets
import smtplib
import time
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone
from email.message import EmailMessage
from pathlib import Path
from typing import Any

from fastapi import Depends, FastAPI, File, Form, HTTPException, Request, UploadFile, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from . import config
from .auth import (
    create_access_token,
    get_current_user,
    get_optional_user,
    require_roles,
    sanitize_incident_for_role,
    verify_password,
)
from .db import (
    atomic_tx,
    get_conn,
    get_network_mode,
    log_audit,
    new_id,
    seed_database,
    set_network_mode,
    utc_now_iso,
)
from .detection import (
    CV_ENGINE,
    analyze_camera_frame,
    analyze_vehicle_sensor,
    fuse_evidence_and_estimate_severity,
)
from .dispatch import (
    TIE_BREAKING_POLICY,
    _assign_incident_in_tx,
    _row_to_ambulance,
    _row_to_hospital,
    _row_to_incident,
    acknowledge_dispatch,
    dispatch_incident,
    get_priority_queue,
    preempt_for_critical_incident,
    rank_hospitals_for_incident,
    run_priority_queue_cycle,
    timeout_and_escalate_dispatch,
)
from .notifications import dispatch_incident_notifications, flush_offline_notifications
from .routing import compute_route, find_nearest_node
from .scenarios import SCENARIO_CATALOG, run_scenario


class WSManager:
    def __init__(self) -> None:
        self.clients: list[WebSocket] = []

    async def connect(self, ws: WebSocket) -> None:
        await ws.accept()
        self.clients.append(ws)

    def disconnect(self, ws: WebSocket) -> None:
        if ws in self.clients:
            self.clients.remove(ws)

    async def broadcast(self, event: str, data: dict[str, Any] | None = None) -> None:
        dead: list[WebSocket] = []
        payload = json.dumps({"event": event, "data": data or {}, "ts": utc_now_iso()})
        for ws in list(self.clients):
            try:
                await ws.send_text(payload)
            except Exception:
                dead.append(ws)
        for ws in dead:
            self.disconnect(ws)


ws_manager = WSManager()


@asynccontextmanager
async def lifespan(_: FastAPI):
    seed_database(reset=False)
    from .db import ensure_defaults_seeded
    ensure_defaults_seeded()
    yield


app = FastAPI(
    title="RAPID RESCUE — Emergency Response & Ambulance Coordination API",
    version="2.0.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=[o.strip() for o in config.ALLOW_ORIGIN.split(",") if o.strip()] + ["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


async def _emit(event: str, data: dict[str, Any] | None = None) -> None:
    await ws_manager.broadcast(event, data)


# ---------- Pydantic Models ----------

class LoginRequest(BaseModel):
    email: str
    password: str


class SensorPayload(BaseModel):
    device_id: str = "ESP32-SIM-01"
    accel_x: float = 0.0
    accel_y: float = 0.0
    accel_z: float = 9.81
    gyro_x: float = 0.0
    gyro_y: float = 0.0
    gyro_z: float = 0.0
    speed_drop_kmh: float = 0.0
    airbag_deployed: bool = False


class FuseIncidentRequest(BaseModel):
    lat: float = 12.9756
    lng: float = 77.6066
    address_label: str = "MG Road Junction"
    source_summary: str = "Multi-modal Incident Detection"
    evidence: list[dict[str, Any]] = Field(default_factory=list)
    vehicles_involved: int = 1
    possible_victims: int = 1
    medical_observations: list[str] = Field(default_factory=list)
    severity_hint: str | None = None
    reporter_notes: str | None = None
    auto_dispatch: bool = True


class BystanderSOSRequest(BaseModel):
    lat: float = 12.9716
    lng: float = 77.5946
    address_label: str = "Manual Pin Location"
    description: str = ""
    possible_victims: int = 1
    severity_hint: str | None = None
    anonymous: bool = True
    contact_hint: str | None = None


class VerifyRequest(BaseModel):
    action: str = Field(..., pattern="^(approve|false_alarm)$")
    notes: str = ""


class OverrideSeverityRequest(BaseModel):
    severity: str = Field(..., pattern="^(Critical|High|Moderate|Low|Uncertain / Needs verification)$")
    reason: str


class AmbulanceStatusRequest(BaseModel):
    status: str = Field(..., pattern="^(AVAILABLE|RESERVED|DISPATCHED|EN_ROUTE_TO_SCENE|ON_SCENE|TRANSPORTING|AT_HOSPITAL|OUT_OF_SERVICE)$")


class AmbulanceMoveRequest(BaseModel):
    lat: float
    lng: float


class HospitalUpdateRequest(BaseModel):
    ed_status: str | None = None
    general_beds_avail: int | None = None
    icu_beds_avail: int | None = None
    ventilators_avail: int | None = None
    ambulance_bays_avail: int | None = None
    verified: bool | None = None


class HospitalResponseRequest(BaseModel):
    decision: str = Field(..., pattern="^(ACCEPTED|REJECTED)$")
    notes: str = ""


class EdgeUpdateRequest(BaseModel):
    traffic_factor: float | None = Field(default=None, ge=0.7, le=5.0)
    is_closed: bool | None = None
    closure_reason: str | None = None


class RoutePreviewRequest(BaseModel):
    from_lat: float
    from_lng: float
    to_lat: float
    to_lng: float
    stage: str = "stage1"


class NetworkModeRequest(BaseModel):
    mode: str = Field(..., pattern="^(online|sms_only|offline)$")


class TeamAccessRequestBody(BaseModel):
    email: str
    full_name: str
    requested_role: str = Field(default="dispatcher", pattern="^(admin|dispatcher|hospital_admin|ambulance_operator|ambulance_driver|police)$")
    reason: str = "Project collaborator / examiner review"


class TeamDecisionBody(BaseModel):
    decision: str = Field(..., pattern="^(APPROVED|REJECTED)$")
    approver: str = "Project Owner"


def _send_approval_email_if_configured(to_email: str, full_name: str, role: str, approve_url: str) -> str:
    host = os.getenv("SMTP_HOST", "")
    user = os.getenv("SMTP_USER", "")
    pw = os.getenv("SMTP_PASS", "")
    if not (host and user and pw):
        return "mock_copyable_link (set SMTP_HOST, SMTP_USER, SMTP_PASS to send real emails)"
    try:
        port = int(os.getenv("SMTP_PORT", "587"))
        msg = EmailMessage()
        msg["Subject"] = f"RAPID RESCUE Access Approval Request: {full_name} ({role})"
        msg["From"] = user
        msg["To"] = os.getenv("APPROVER_EMAIL", to_email)
        msg.set_content(
            f"{full_name} ({to_email}) requested '{role}' access to modify/operate RAPID RESCUE.\n\n"
            f"Click to approve:\n{approve_url}\n"
        )
        with smtplib.SMTP(host, port, timeout=10) as s:
            s.starttls()
            s.login(user, pw)
            s.send_message(msg)
        return "email_sent"
    except Exception as exc:
        return f"email_failed: {exc}"


# ---------- Helper ----------

def _compute_analytics(conn) -> dict[str, Any]:
    total_inc = conn.execute("SELECT COUNT(*) c FROM incidents").fetchone()["c"]
    active_inc = conn.execute("SELECT COUNT(*) c FROM incidents WHERE status NOT IN ('RESOLVED','FALSE_ALARM')").fetchone()["c"]
    false_alarms = conn.execute("SELECT COUNT(*) c FROM incidents WHERE status='FALSE_ALARM'").fetchone()["c"]
    needs_ver = conn.execute("SELECT COUNT(*) c FROM incidents WHERE status='NEEDS_VERIFICATION'").fetchone()["c"]
    escalated_no_unit = conn.execute("SELECT COUNT(*) c FROM incidents WHERE status='ESCALATED_NO_UNIT'").fetchone()["c"]

    amb_total = conn.execute("SELECT COUNT(*) c FROM ambulances").fetchone()["c"]
    amb_avail = conn.execute("SELECT COUNT(*) c FROM ambulances WHERE status='AVAILABLE'").fetchone()["c"]
    amb_busy = conn.execute("SELECT COUNT(*) c FROM ambulances WHERE status IN ('RESERVED','DISPATCHED','EN_ROUTE_TO_SCENE','ON_SCENE','TRANSPORTING')").fetchone()["c"]

    disp_rows = conn.execute("SELECT * FROM dispatches").fetchall()
    avg_eta_scene = round(sum(r["eta_scene_min"] for r in disp_rows if r["eta_scene_min"]) / max(1, sum(1 for r in disp_rows if r["eta_scene_min"])), 1) if disp_rows else 0.0
    timed_out = sum(1 for r in disp_rows if r["status"] == "TIMED_OUT")
    acked = sum(1 for r in disp_rows if r["acknowledged_at"] is not None)

    hosp_accepted = conn.execute("SELECT COUNT(*) c FROM incidents WHERE hospital_acceptance_status='ACCEPTED'").fetchone()["c"]
    hosp_rejected = conn.execute("SELECT COUNT(*) c FROM incidents WHERE hospital_acceptance_status='REJECTED'").fetchone()["c"]

    ntf_rows = conn.execute("SELECT status, COUNT(*) c FROM notifications GROUP BY status").fetchall()
    ntf_counts = {r["status"]: r["c"] for r in ntf_rows}

    # Average dispatch latency (created_at -> dispatched_at in seconds)
    lat_rows = conn.execute("SELECT created_at, dispatched_at FROM incidents WHERE dispatched_at IS NOT NULL").fetchall()
    latencies = []
    for r in lat_rows:
        try:
            dt = (datetime.fromisoformat(r["dispatched_at"]) - datetime.fromisoformat(r["created_at"])).total_seconds()
            latencies.append(max(0.0, dt))
        except Exception:
            pass
    avg_disp_sec = round(sum(latencies) / len(latencies), 2) if latencies else 0.0

    verified_real = conn.execute("SELECT COUNT(*) c FROM incidents WHERE status NOT IN ('FALSE_ALARM','NEEDS_VERIFICATION')").fetchone()["c"]
    det_precision = round(verified_real / max(1, verified_real + false_alarms) * 100.0, 1) if (verified_real + false_alarms) else 100.0

    return {
        "total_incidents": total_inc,
        "active_incidents": active_inc,
        "false_alarms": false_alarms,
        "needs_verification": needs_ver,
        "escalated_no_unit": escalated_no_unit,
        "ambulance_total": amb_total,
        "ambulance_available": amb_avail,
        "ambulance_utilization_pct": round((amb_busy / max(1, amb_total)) * 100.0, 1),
        "avg_dispatch_latency_sec": avg_disp_sec,
        "avg_eta_scene_min": avg_eta_scene,
        "dispatches_total": len(disp_rows),
        "dispatches_acknowledged": acked,
        "dispatches_timed_out": timed_out,
        "hospital_accepted": hosp_accepted,
        "hospital_rejected": hosp_rejected,
        "detection_precision_pct": det_precision,
        "notifications_by_status": ntf_counts,
        "failed_comms": ntf_counts.get("FAILED", 0),
        "offline_queued_comms": ntf_counts.get("OFFLINE_STORED", 0),
    }


# ---------- Health & Auth ----------

@app.get("/api/health")
def health():
    conn = get_conn()
    try:
        return {
            "status": "ok",
            "app": "RAPID RESCUE",
            "demo_mode": config.DEMO_MODE,
            "db_engine": "SQLite (WAL + BEGIN IMMEDIATE); PostGIS schema in backend/schema_postgis.sql",
            "cv_engine": CV_ENGINE,
            "routing_engine": "osrm_configured" if config.OSRM_BASE_URL else "weighted_graph_simulated_traffic",
            "sms_provider": config.SMS_PROVIDER,
            "network_mode": get_network_mode(conn),
        }
    finally:
        conn.close()


@app.get("/api/auth/demo-accounts")
def demo_accounts():
    return {
        "note": "Demonstration accounts only. Change credentials and set AUTH_SECRET in production.",
        "accounts": [
            {"email": "admin@rapidrescue.demo", "role": "admin", "password": "RapidAdmin!2026"},
            {"email": "dispatcher@rapidrescue.demo", "role": "dispatcher", "password": "Dispatch!2026"},
            {"email": "hospital@rapidrescue.demo", "role": "hospital_admin", "password": "Hospital!2026"},
            {"email": "operator@rapidrescue.demo", "role": "ambulance_operator", "password": "Fleet!2026"},
            {"email": "driver@rapidrescue.demo", "role": "ambulance_driver", "password": "Driver!2026"},
            {"email": "police@rapidrescue.demo", "role": "police", "password": "Traffic!2026"},
            {"email": "family@rapidrescue.demo", "role": "family", "password": "Family!2026"},
        ],
    }


@app.post("/api/auth/login")
def login(body: LoginRequest):
    conn = get_conn()
    try:
        row = conn.execute("SELECT * FROM users WHERE email=? AND active=1", (body.email.strip().lower(),)).fetchone()
        if not row or not verify_password(body.password, row["password_hash"]):
            raise HTTPException(status_code=401, detail="Invalid email or password")
        user = {
            "id": row["id"],
            "email": row["email"],
            "full_name": row["full_name"],
            "role": row["role"],
            "org_id": row["org_id"],
        }
        return {"access_token": create_access_token(user), "token_type": "bearer", "user": user}
    finally:
        conn.close()


@app.get("/api/auth/me")
def me(user: dict[str, Any] = Depends(get_current_user)):
    return {"user": user}


# ---------- Unified Live State ----------

@app.get("/api/state")
def get_state(user: dict[str, Any] | None = Depends(get_optional_user)):
    role = user["role"] if user else "dispatcher"  # Default read-only command preview in demo mode; mutations enforce RBAC when signed in or explicit demo header
    conn = get_conn()
    try:
        queue = get_priority_queue(conn)
        all_inc_rows = conn.execute("SELECT * FROM incidents ORDER BY created_at DESC LIMIT 100").fetchall()
        all_incidents = [sanitize_incident_for_role(_row_to_incident(r), role) for r in all_inc_rows]
        queue_sanitized = [sanitize_incident_for_role(i, role) for i in queue]

        ambulances = [_row_to_ambulance(r) for r in conn.execute("SELECT * FROM ambulances ORDER BY network_type, id").fetchall()]
        hospitals = [_row_to_hospital(r) for r in conn.execute("SELECT * FROM hospitals ORDER BY id").fetchall()]
        nodes = [dict(r) for r in conn.execute("SELECT * FROM road_nodes").fetchall()]
        edges = [dict(r) for r in conn.execute("SELECT * FROM road_edges WHERE from_node < to_node").fetchall()]

        dispatches = []
        for r in conn.execute("SELECT * FROM dispatches ORDER BY created_at DESC LIMIT 100").fetchall():
            d = dict(r)
            d["reasoning"] = json.loads(d.pop("reasoning_json") or "{}")
            dispatches.append(d)

        notifications = []
        for r in conn.execute("SELECT * FROM notifications ORDER BY created_at DESC LIMIT 150").fetchall():
            n = dict(r)
            n["payload"] = json.loads(n.pop("payload_json") or "{}")
            notifications.append(n)

        audit_logs = []
        for r in conn.execute("SELECT * FROM audit_logs ORDER BY id DESC LIMIT 120").fetchall():
            a = dict(r)
            a["details"] = json.loads(a.pop("details_json") or "{}")
            audit_logs.append(a)

        camera_events = [
            dict(r)
            for r in conn.execute("SELECT * FROM camera_feed_events ORDER BY created_at DESC LIMIT 30").fetchall()
        ]
        team_requests = [
            {k: v for k, v in dict(r).items() if k != "approval_token"}
            for r in conn.execute("SELECT * FROM team_access_requests ORDER BY created_at DESC LIMIT 50").fetchall()
        ]
        cameras = [dict(r) for r in conn.execute("SELECT * FROM registered_cameras ORDER BY camera_type, id").fetchall()]
        profiles_count = conn.execute("SELECT COUNT(*) c FROM emergency_profiles").fetchone()["c"]

        return {
            "demo_mode": config.DEMO_MODE,
            "network_mode": get_network_mode(conn),
            "cv_engine": CV_ENGINE,
            "tie_breaking_policy": TIE_BREAKING_POLICY,
            "priority_queue": queue_sanitized,
            "incidents": all_incidents,
            "ambulances": ambulances,
            "hospitals": hospitals,
            "road_nodes": nodes,
            "road_edges": edges,
            "dispatches": dispatches,
            "notifications": notifications,
            "audit_logs": audit_logs,
            "camera_events": camera_events,
            "registered_cameras": cameras,
            "emergency_profiles_count": profiles_count,
            "team_requests": team_requests,
            "analytics": _compute_analytics(conn),
        }
    finally:
        conn.close()


# ---------- Detection Engine ----------

@app.post("/api/detection/sensor")
def detect_sensor(body: SensorPayload):
    return analyze_vehicle_sensor(body.model_dump())


@app.post("/api/detection/camera")
async def detect_camera(
    file: UploadFile | None = File(default=None),
    camera_id: str = Form(default="CAM-MG-01"),
    confidence: float = Form(default=0.62),
    vehicles_detected: int = Form(default=2),
    visible_deformation: str = Form(default="moderate"),
    sudden_stop_detected: bool = Form(default=True),
    abnormal_shadow_or_occlusion: bool = Form(default=False),
):
    img_bytes = await file.read() if file is not None else None
    profile = {
        "camera_id": camera_id,
        "confidence": confidence,
        "vehicles_detected": vehicles_detected,
        "visible_deformation": visible_deformation,
        "sudden_stop_detected": sudden_stop_detected,
        "abnormal_shadow_or_occlusion": abnormal_shadow_or_occlusion,
    }
    return analyze_camera_frame(image_bytes=img_bytes, simulated_profile=profile)


@app.post("/api/detection/fuse-incident")
async def fuse_and_create_incident(body: FuseIncidentRequest, user: dict[str, Any] | None = Depends(get_optional_user)):
    fusion = fuse_evidence_and_estimate_severity(
        evidence_items=body.evidence,
        vehicles_involved=body.vehicles_involved,
        possible_victims=body.possible_victims,
        medical_observations=body.medical_observations,
        bystander_severity_hint=body.severity_hint,
    )
    iid = new_id("INC")
    now = utc_now_iso()
    dispatch_res = None

    with atomic_tx() as conn:
        near = find_nearest_node(conn, body.lat, body.lng)
        net_mode = get_network_mode(conn)
        conn.execute(
            """
            INSERT INTO incidents (
                id, source_summary, lat, lng, address_label, nearest_node_id,
                severity, severity_auto, confidence, status, vehicles_involved, possible_victims,
                medical_requirements_json, evidence_json, missing_info_json,
                triage_level, connectivity_mode, reporter_notes, created_at, verified_at, is_demo
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
            """,
            (
                iid, body.source_summary, body.lat, body.lng, body.address_label, near["id"],
                fusion["severity"], fusion["severity"], fusion["confidence"], fusion["status"],
                body.vehicles_involved, body.possible_victims,
                json.dumps(fusion["medical_requirements"]),
                json.dumps(body.evidence),
                json.dumps(fusion["missing_info"]),
                fusion["triage_level"], net_mode, body.reporter_notes, now,
                now if fusion["status"] == "VERIFIED" else None,
            ),
        )
        log_audit(
            conn, "INCIDENT_CREATED", "incident", iid,
            f"{body.source_summary} → {fusion['severity']} ({fusion['confidence']*100:.0f}%, {fusion['status']})",
            fusion,
            actor_id=(user["id"] if user else "detection_engine"),
            actor_role=(user["role"] if user else "system"),
        )
        if body.auto_dispatch and fusion["auto_dispatch_allowed"]:
            dispatch_res = _assign_incident_in_tx(conn, iid)

    await _emit("incident_updated", {"incident_id": iid})
    return {"incident_id": iid, "fusion": fusion, "dispatch": dispatch_res}


# ---------- Bystander Anonymous SOS (No Registration Needed) ----------

@app.post("/api/bystander/sos")
async def bystander_sos(body: BystanderSOSRequest, request: Request):
    client_ip = request.client.host if request.client else "unknown"
    now_epoch = time.time()
    with atomic_tx() as conn:
        conn.execute("DELETE FROM bystander_rate_limit WHERE ts_epoch < ?", (now_epoch - 60,))
        recent = conn.execute("SELECT COUNT(*) c FROM bystander_rate_limit WHERE client_key=?", (client_ip,)).fetchone()["c"]
        if recent >= config.BYSTANDER_RATE_LIMIT_PER_MIN:
            raise HTTPException(
                status_code=429,
                detail="Rate limit reached to prevent false-report abuse. If this is a real emergency, call your official local emergency number immediately.",
            )
        conn.execute("INSERT INTO bystander_rate_limit (client_key, ts_epoch) VALUES (?, ?)", (client_ip, now_epoch))

        evidence = [{
            "source": "bystander_report",
            "confidence": 0.85,
            "summary": f"{'Anonymous' if body.anonymous else 'Contacted'} bystander SOS: {body.description or 'Emergency reported'}",
            "anonymous": body.anonymous,
        }]
        fusion = fuse_evidence_and_estimate_severity(
            evidence_items=evidence,
            vehicles_involved=1,
            possible_victims=max(1, body.possible_victims),
            medical_observations=[body.description] if body.description else None,
            bystander_severity_hint=body.severity_hint,
        )
        iid = new_id("SOS")
        now = utc_now_iso()
        net_mode = get_network_mode(conn)
        near = find_nearest_node(conn, body.lat, body.lng)
        conn.execute(
            """
            INSERT INTO incidents (
                id, source_summary, lat, lng, address_label, nearest_node_id,
                severity, severity_auto, confidence, status, vehicles_involved, possible_victims,
                medical_requirements_json, evidence_json, missing_info_json,
                triage_level, connectivity_mode, reporter_notes, created_at, verified_at, is_demo
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
            """,
            (
                iid, "Bystander One-Tap SOS", body.lat, body.lng, body.address_label, near["id"],
                fusion["severity"], fusion["severity"], fusion["confidence"], fusion["status"],
                max(1, body.possible_victims),
                json.dumps(fusion["medical_requirements"]),
                json.dumps(evidence),
                json.dumps(fusion["missing_info"]),
                fusion["triage_level"], net_mode,
                body.description, now, now,
            ),
        )
        log_audit(conn, "BYSTANDER_SOS", "incident", iid, f"Bystander SOS submitted at {body.address_label}", {"network_mode": net_mode, "anonymous": body.anonymous}, "bystander", "bystander")
        disp = _assign_incident_in_tx(conn, iid)

    await _emit("incident_updated", {"incident_id": iid})
    offline_notice = (
        "No network connectivity detected. Report saved locally and NOT yet transmitted to emergency services. Call official emergency numbers immediately."
        if net_mode == "offline"
        else "SMS fallback active — compact alert queued via cellular SMS."
        if net_mode == "sms_only"
        else None
    )
    return {
        "incident_id": iid,
        "network_mode": net_mode,
        "offline_notice": offline_notice,
        "dispatch_status": disp["status"],
        "ambulance_confirmed": False,  # Never claim coming until ambulance acknowledges!
        "message": disp["message"],
        "safety_guidance": [
            "Ensure your own safety first — stay out of active traffic lanes.",
            "Call your official local emergency number (e.g., 112 / 108 / 911).",
            "Do NOT move an injured person unless there is immediate danger (fire/explosion).",
            "Keep the area visible with hazard lights or warning triangles if safe.",
        ],
    }


# ---------- Incident Lifecycle & Verification ----------

@app.post("/api/incidents/{incident_id}/verify")
async def verify_incident(incident_id: str, body: VerifyRequest, user: dict[str, Any] | None = Depends(get_optional_user)):
    actor = user["id"] if user else "dispatcher_demo"
    role = user["role"] if user else "dispatcher"
    with atomic_tx() as conn:
        row = conn.execute("SELECT * FROM incidents WHERE id=?", (incident_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Incident not found")
        if body.action == "false_alarm":
            conn.execute("UPDATE incidents SET status='FALSE_ALARM', resolved_at=?, decision_notes=? WHERE id=?", (utc_now_iso(), body.notes or "Marked false alarm by dispatcher", incident_id))
            log_audit(conn, "INCIDENT_FALSE_ALARM", "incident", incident_id, f"Marked FALSE_ALARM: {body.notes}", actor_id=actor, actor_role=role)
            res = {"status": "FALSE_ALARM", "incident_id": incident_id}
        else:
            conn.execute("UPDATE incidents SET status='VERIFIED', verified_at=? WHERE id=?", (utc_now_iso(), incident_id))
            log_audit(conn, "INCIDENT_VERIFIED", "incident", incident_id, f"Verified by {role}: {body.notes}", actor_id=actor, actor_role=role)
            res = _assign_incident_in_tx(conn, incident_id, actor_id=actor, actor_role=role)
    await _emit("incident_updated", {"incident_id": incident_id})
    return res


@app.post("/api/incidents/{incident_id}/override-severity")
async def override_severity(incident_id: str, body: OverrideSeverityRequest, user: dict[str, Any] | None = Depends(get_optional_user)):
    actor = user["full_name"] if user else "Dispatcher (Demo)"
    role = user["role"] if user else "dispatcher"
    triage_map = {"Critical": 1, "High": 2, "Moderate": 3, "Low": 4, "Uncertain / Needs verification": 4}
    with atomic_tx() as conn:
        row = conn.execute("SELECT severity FROM incidents WHERE id=?", (incident_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Incident not found")
        prev = row["severity"]
        conn.execute(
            "UPDATE incidents SET severity=?, triage_level=?, severity_override_by=? WHERE id=?",
            (body.severity, triage_map[body.severity], actor, incident_id),
        )
        log_audit(conn, "SEVERITY_OVERRIDDEN", "incident", incident_id, f"Severity changed {prev} → {body.severity}: {body.reason}", {"from": prev, "to": body.severity}, actor, role)
    await _emit("incident_updated", {"incident_id": incident_id})
    return {"incident_id": incident_id, "previous": prev, "severity": body.severity}


@app.post("/api/incidents/{incident_id}/resolve")
async def resolve_incident(incident_id: str, user: dict[str, Any] | None = Depends(get_optional_user)):
    with atomic_tx() as conn:
        row = conn.execute("SELECT * FROM incidents WHERE id=?", (incident_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Incident not found")
        now = utc_now_iso()
        conn.execute("UPDATE incidents SET status='RESOLVED', resolved_at=? WHERE id=?", (now, incident_id))
        conn.execute("UPDATE dispatches SET status='COMPLETED' WHERE incident_id=? AND status IN ('RESERVED','DISPATCHED','ACKNOWLEDGED')", (incident_id,))
        if row["assigned_ambulance_id"]:
            amb = conn.execute("SELECT station_node_id FROM ambulances WHERE id=?", (row["assigned_ambulance_id"],)).fetchone()
            st = conn.execute("SELECT lat, lng FROM road_nodes WHERE id=?", (amb["station_node_id"],)).fetchone() if amb else None
            if st:
                conn.execute("UPDATE ambulances SET status='AVAILABLE', current_incident_id=NULL, lat=?, lng=?, gps_updated_at=? WHERE id=?", (st["lat"], st["lng"], now, row["assigned_ambulance_id"]))
            else:
                conn.execute("UPDATE ambulances SET status='AVAILABLE', current_incident_id=NULL WHERE id=?", (row["assigned_ambulance_id"],))
        log_audit(conn, "INCIDENT_RESOLVED", "incident", incident_id, "Incident resolved and assigned ambulance released to AVAILABLE", actor_id=(user["id"] if user else "dispatcher"), actor_role=(user["role"] if user else "dispatcher"))
    await _emit("incident_updated", {"incident_id": incident_id})
    return {"status": "RESOLVED", "incident_id": incident_id}


@app.post("/api/incidents/{incident_id}/dispatch")
async def trigger_dispatch(incident_id: str):
    try:
        res = dispatch_incident(incident_id)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    await _emit("dispatch_updated", {"incident_id": incident_id})
    return res


@app.post("/api/incidents/{incident_id}/preempt")
async def trigger_preempt(incident_id: str):
    try:
        res = preempt_for_critical_incident(incident_id)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    await _emit("dispatch_updated", {"incident_id": incident_id})
    return res


@app.post("/api/incidents/{incident_id}/hospital-response")
async def hospital_response(incident_id: str, body: HospitalResponseRequest):
    with atomic_tx() as conn:
        row = conn.execute("SELECT * FROM incidents WHERE id=?", (incident_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Incident not found")
        hosp_id = row["assigned_hospital_id"]
        if body.decision == "ACCEPTED":
            conn.execute("UPDATE incidents SET hospital_acceptance_status='ACCEPTED' WHERE id=?", (incident_id,))
            if hosp_id:
                conn.execute("UPDATE hospitals SET ambulance_bays_avail=MAX(0, ambulance_bays_avail-1) WHERE id=?", (hosp_id,))
            log_audit(conn, "HOSPITAL_ACCEPTED", "incident", incident_id, f"Hospital {hosp_id} confirmed patient acceptance. {body.notes}")
            res = {"status": "ACCEPTED", "hospital_id": hosp_id}
        else:
            conn.execute("UPDATE incidents SET hospital_acceptance_status='REJECTED' WHERE id=?", (incident_id,))
            log_audit(conn, "HOSPITAL_REJECTED", "incident", incident_id, f"Hospital {hosp_id} rejected acceptance ({body.notes}). Re-evaluating alternatives.")
            inc = _row_to_incident(row)
            ranked = rank_hospitals_for_incident(conn, inc)
            alt = next((e for e in ranked["eligible"] if e["hospital_id"] != hosp_id), None)
            if alt:
                conn.execute(
                    "UPDATE incidents SET assigned_hospital_id=?, hospital_acceptance_status='REQUESTED_PENDING_ACK', stage2_route_json=? WHERE id=?",
                    (alt["hospital_id"], json.dumps(alt["route"]), incident_id),
                )
                res = {"status": "REASSIGNED_HOSPITAL", "new_hospital": alt["name"], "eta_min": alt["eta_min"]}
            else:
                conn.execute("UPDATE incidents SET status='NO_SUITABLE_HOSPITAL' WHERE id=?", (incident_id,))
                res = {"status": "NO_SUITABLE_HOSPITAL", "message": "Escalated to Regional Emergency Coordination Authority."}
    await _emit("hospital_updated", {"incident_id": incident_id})
    return res


# ---------- Dispatch Ack / Timeout / Queue ----------

@app.post("/api/dispatch/{dispatch_id}/ack")
async def ack_dispatch(dispatch_id: str):
    try:
        res = acknowledge_dispatch(dispatch_id)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    await _emit("dispatch_updated", {"dispatch_id": dispatch_id})
    return res


@app.post("/api/dispatch/{dispatch_id}/timeout")
async def timeout_dispatch(dispatch_id: str):
    try:
        res = timeout_and_escalate_dispatch(dispatch_id)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    await _emit("dispatch_updated", {"dispatch_id": dispatch_id})
    return res


@app.post("/api/dispatch/run-queue")
async def run_queue():
    res = run_priority_queue_cycle()
    await _emit("dispatch_updated", res)
    return res


# ---------- Ambulances & Hospitals ----------

@app.post("/api/ambulances/{ambulance_id}/status")
async def set_ambulance_status(ambulance_id: str, body: AmbulanceStatusRequest):
    with atomic_tx() as conn:
        row = conn.execute("SELECT * FROM ambulances WHERE id=?", (ambulance_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Ambulance not found")
        cur_inc = None if body.status in {"AVAILABLE", "OUT_OF_SERVICE"} else row["current_incident_id"]
        conn.execute("UPDATE ambulances SET status=?, current_incident_id=?, gps_updated_at=? WHERE id=?", (body.status, cur_inc, utc_now_iso(), ambulance_id))
        if body.status == "TRANSPORTING" and row["current_incident_id"]:
            conn.execute("UPDATE incidents SET status='TRANSPORTING' WHERE id=?", (row["current_incident_id"],))
        elif body.status == "AT_HOSPITAL" and row["current_incident_id"]:
            conn.execute("UPDATE incidents SET status='AT_HOSPITAL' WHERE id=?", (row["current_incident_id"],))
        log_audit(conn, "AMBULANCE_STATUS_CHANGED", "ambulance", ambulance_id, f"Status updated to {body.status}")
    await _emit("ambulance_updated", {"ambulance_id": ambulance_id})
    return {"ambulance_id": ambulance_id, "status": body.status}


@app.post("/api/ambulances/{ambulance_id}/move")
async def move_ambulance(ambulance_id: str, body: AmbulanceMoveRequest):
    with atomic_tx() as conn:
        row = conn.execute("SELECT * FROM ambulances WHERE id=?", (ambulance_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Ambulance not found")
        conn.execute("UPDATE ambulances SET lat=?, lng=?, gps_updated_at=? WHERE id=?", (body.lat, body.lng, utc_now_iso(), ambulance_id))
    await _emit("ambulance_updated", {"ambulance_id": ambulance_id})
    return {"ambulance_id": ambulance_id, "lat": body.lat, "lng": body.lng}


@app.patch("/api/hospitals/{hospital_id}")
async def update_hospital(hospital_id: str, body: HospitalUpdateRequest, user: dict[str, Any] | None = Depends(get_optional_user)):
    with atomic_tx() as conn:
        row = conn.execute("SELECT * FROM hospitals WHERE id=?", (hospital_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Hospital not found")
        now = utc_now_iso()
        updates = body.model_dump(exclude_none=True)
        if not updates:
            return {"hospital_id": hospital_id, "updated": False}
        sets = []
        vals = []
        for k, v in updates.items():
            if k == "verified":
                v = 1 if v else 0
            sets.append(f"{k}=?")
            vals.append(v)
        sets.append("availability_updated_at=?")
        vals.append(now)
        vals.append(hospital_id)
        conn.execute(f"UPDATE hospitals SET {', '.join(sets)} WHERE id=?", vals)
        log_audit(conn, "HOSPITAL_CAPACITY_UPDATED", "hospital", hospital_id, f"Hospital updated: {updates}", updates, actor_id=(user["id"] if user else "hospital_admin"), actor_role=(user["role"] if user else "hospital_admin"))
    await _emit("hospital_updated", {"hospital_id": hospital_id})
    return {"hospital_id": hospital_id, "updated": True, "updates": updates}


# ---------- Routing & Traffic ----------

@app.post("/api/routing/edge/{edge_id}")
async def update_edge(edge_id: int, body: EdgeUpdateRequest):
    with atomic_tx() as conn:
        edge = conn.execute("SELECT * FROM road_edges WHERE id=?", (edge_id,)).fetchone()
        if not edge:
            raise HTTPException(status_code=404, detail="Road edge not found")
        tf = body.traffic_factor if body.traffic_factor is not None else edge["traffic_factor"]
        closed = (1 if body.is_closed else 0) if body.is_closed is not None else edge["is_closed"]
        reason = body.closure_reason if body.closure_reason is not None else edge["closure_reason"]
        # Update both directions of this road segment
        conn.execute(
            """
            UPDATE road_edges SET traffic_factor=?, is_closed=?, closure_reason=?, updated_at=?
            WHERE (from_node=? AND to_node=?) OR (from_node=? AND to_node=?)
            """,
            (tf, closed, reason, utc_now_iso(), edge["from_node"], edge["to_node"], edge["to_node"], edge["from_node"]),
        )
        # Recompute active incidents' Stage 1 & Stage 2 routes dynamically!
        active = conn.execute("SELECT * FROM incidents WHERE status NOT IN ('RESOLVED','FALSE_ALARM')").fetchall()
        for r in active:
            if r["assigned_ambulance_id"]:
                amb = conn.execute("SELECT lat, lng FROM ambulances WHERE id=?", (r["assigned_ambulance_id"],)).fetchone()
                if amb:
                    s1 = compute_route(conn, amb["lat"], amb["lng"], r["lat"], r["lng"], stage="stage1")
                    conn.execute("UPDATE incidents SET stage1_route_json=? WHERE id=?", (json.dumps(s1), r["id"]))
            if r["assigned_hospital_id"]:
                hosp = conn.execute("SELECT lat, lng FROM hospitals WHERE id=?", (r["assigned_hospital_id"],)).fetchone()
                if hosp:
                    s2 = compute_route(conn, r["lat"], r["lng"], hosp["lat"], hosp["lng"], stage="stage2")
                    conn.execute("UPDATE incidents SET stage2_route_json=? WHERE id=?", (json.dumps(s2), r["id"]))
        log_audit(conn, "TRAFFIC_UPDATED", "road_edge", str(edge_id), f"{edge['road_name']}: traffic={tf}x, closed={bool(closed)} (recalculated active routes)")
    await _emit("routing_updated", {"edge_id": edge_id})
    return {"edge_id": edge_id, "road_name": edge["road_name"], "traffic_factor": tf, "is_closed": bool(closed)}


@app.post("/api/routing/compute")
def preview_route(body: RoutePreviewRequest):
    conn = get_conn()
    try:
        return compute_route(conn, body.from_lat, body.from_lng, body.to_lat, body.to_lng, stage=body.stage)
    finally:
        conn.close()


# ---------- Notifications & Offline ----------

@app.post("/api/notifications/{notif_id}/ack")
async def ack_notification(notif_id: str):
    with atomic_tx() as conn:
        now = utc_now_iso()
        cur = conn.execute("UPDATE notifications SET status='ACKNOWLEDGED', acknowledged_at=?, updated_at=? WHERE id=?", (now, now, notif_id))
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="Notification not found")
        log_audit(conn, "NOTIFICATION_ACKNOWLEDGED", "notification", notif_id, f"Notification {notif_id} acknowledged by recipient")
    await _emit("notification_updated", {"notif_id": notif_id})
    return {"id": notif_id, "status": "ACKNOWLEDGED"}


@app.post("/api/notifications/{notif_id}/retry")
async def retry_notification(notif_id: str):
    with atomic_tx() as conn:
        row = conn.execute("SELECT * FROM notifications WHERE id=?", (notif_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Notification not found")
        net_mode = get_network_mode(conn)
        if net_mode == "offline":
            return {"id": notif_id, "status": "OFFLINE_STORED", "message": "Still offline — cannot guarantee delivery. Kept in retry queue."}
        conn.execute("UPDATE notifications SET status='DELIVERED', attempts=attempts+1, last_error=NULL, updated_at=? WHERE id=?", (utc_now_iso(), notif_id))
        log_audit(conn, "NOTIFICATION_RETRIED", "notification", notif_id, f"Retried in {net_mode} mode → DELIVERED (mock adapter)")
    await _emit("notification_updated", {"notif_id": notif_id})
    return {"id": notif_id, "status": "DELIVERED"}


@app.post("/api/system/network-mode")
async def change_network_mode(body: NetworkModeRequest):
    set_network_mode(body.mode)
    await _emit("network_mode_changed", {"mode": body.mode})
    return {"network_mode": body.mode}


@app.post("/api/system/sync")
async def sync_offline_queue():
    with atomic_tx() as conn:
        res = flush_offline_notifications(conn)
    await _emit("sync_completed", res)
    return res


@app.post("/api/system/reset-demo")
async def reset_demo():
    seed_database(reset=True)
    from .db import ensure_defaults_seeded
    ensure_defaults_seeded()
    await _emit("system_reset", {})
    return {"status": "reset", "message": "Demonstration dataset reset cleanly."}


# ---------- Role Security Codes & Government-Portal Auth ----------

class CodeLoginBody(BaseModel):
    role: str = Field(..., pattern="^(admin|ambulance_driver|hospital_admin|police)$")
    security_code: str


class UpdateCodeBody(BaseModel):
    new_code: str = Field(..., min_length=4, max_length=64)


class CameraRegisterBody(BaseModel):
    id: str | None = None
    name: str
    camera_type: str = Field(default="cctv", pattern="^(cctv|mobile|roadside)$")
    node_id: str = "N_MG"
    lat: float | None = None
    lng: float | None = None
    stream_url: str = ""


class AmbulanceContactBody(BaseModel):
    driver_name: str
    driver_phone: str


class HospitalContactBody(BaseModel):
    emergency_phone: str
    er_email: str = ""


class EmergencyProfileBody(BaseModel):
    full_name: str
    phone: str
    vehicle_plate: str = ""
    blood_group: str = ""
    allergies: str = ""
    ice_contact_name: str
    ice_contact_phone: str
    ice_relation: str = "Family"


class AttachFamilyBody(BaseModel):
    victim_name: str = "Identified Victim"
    family_phone: str


@app.post("/api/auth/code-login")
def code_login(body: CodeLoginBody):
    from .auth import verify_password
    conn = get_conn()
    try:
        row = conn.execute("SELECT * FROM role_security_codes WHERE role=?", (body.role,)).fetchone()
        if not row or not verify_password(body.security_code.strip(), row["code_hash"]):
            raise HTTPException(status_code=401, detail="Invalid security code for this role.")
        user = {
            "id": f"role-{body.role}",
            "email": f"{body.role}@rapidrescue.gov.demo",
            "full_name": row["label"],
            "role": body.role,
            "org_id": "GOV-EMS",
        }
        return {"access_token": create_access_token(user), "token_type": "bearer", "user": user}
    finally:
        conn.close()


@app.get("/api/admin/security-codes")
def list_security_codes(user: dict[str, Any] = Depends(require_roles("admin"))):
    conn = get_conn()
    try:
        rows = conn.execute("SELECT role, label, updated_by, updated_at FROM role_security_codes ORDER BY role").fetchall()
        return {"codes": [dict(r) for r in rows]}
    finally:
        conn.close()


@app.patch("/api/admin/security-codes/{role}")
async def update_security_code(role: str, body: UpdateCodeBody, user: dict[str, Any] = Depends(require_roles("admin"))):
    if role not in {"admin", "ambulance_driver", "hospital_admin", "police"}:
        raise HTTPException(status_code=400, detail="Unsupported role")
    from .auth import hash_password
    now = utc_now_iso()
    with atomic_tx() as conn:
        conn.execute(
            "UPDATE role_security_codes SET code_hash=?, updated_by=?, updated_at=? WHERE role=?",
            (hash_password(body.new_code.strip()), user["full_name"], now, role),
        )
        log_audit(conn, "SECURITY_CODE_CHANGED", "security", role, f"Admin rotated security code for role '{role}'", actor_id=user["id"], actor_role=user["role"])
    return {"role": role, "updated": True, "updated_at": now}


# ---------- Admin Registry: Cameras, Driver Phones, Hospital Phones ----------

@app.get("/api/registry/cameras")
def list_cameras():
    conn = get_conn()
    try:
        return {"cameras": [dict(r) for r in conn.execute("SELECT * FROM registered_cameras ORDER BY camera_type, id").fetchall()]}
    finally:
        conn.close()


@app.post("/api/registry/cameras")
async def register_camera(body: CameraRegisterBody, user: dict[str, Any] = Depends(require_roles("admin"))):
    cid = (body.id or new_id("CAM")).strip().upper()
    with atomic_tx() as conn:
        node = conn.execute("SELECT lat, lng FROM road_nodes WHERE id=?", (body.node_id,)).fetchone()
        lat = body.lat if body.lat is not None else (node["lat"] if node else 12.9756)
        lng = body.lng if body.lng is not None else (node["lng"] if node else 77.6066)
        conn.execute(
            "INSERT INTO registered_cameras (id, name, camera_type, node_id, lat, lng, stream_url, active, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?) "
            "ON CONFLICT(id) DO UPDATE SET name=excluded.name, camera_type=excluded.camera_type, node_id=excluded.node_id, lat=excluded.lat, lng=excluded.lng, stream_url=excluded.stream_url",
            (cid, body.name.strip(), body.camera_type, body.node_id, lat, lng, body.stream_url.strip(), utc_now_iso()),
        )
        log_audit(conn, "CAMERA_REGISTERED", "camera", cid, f"Registered {body.camera_type} camera '{body.name}' at {body.node_id}", actor_id=user["id"], actor_role=user["role"])
    await _emit("registry_updated", {"camera_id": cid})
    return {"id": cid, "status": "saved"}


@app.delete("/api/registry/cameras/{camera_id}")
async def delete_camera(camera_id: str, user: dict[str, Any] = Depends(require_roles("admin"))):
    with atomic_tx() as conn:
        conn.execute("DELETE FROM registered_cameras WHERE id=?", (camera_id,))
        log_audit(conn, "CAMERA_REMOVED", "camera", camera_id, f"Removed camera {camera_id}", actor_id=user["id"], actor_role=user["role"])
    await _emit("registry_updated", {"camera_id": camera_id})
    return {"deleted": camera_id}


@app.patch("/api/registry/ambulances/{ambulance_id}/contact")
async def update_ambulance_contact(ambulance_id: str, body: AmbulanceContactBody, user: dict[str, Any] = Depends(require_roles("admin"))):
    with atomic_tx() as conn:
        cur = conn.execute("UPDATE ambulances SET driver_name=?, driver_phone=? WHERE id=?", (body.driver_name.strip(), body.driver_phone.strip(), ambulance_id))
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="Ambulance not found")
        log_audit(conn, "DRIVER_CONTACT_UPDATED", "ambulance", ambulance_id, f"Updated driver contact for {ambulance_id}", actor_id=user["id"], actor_role=user["role"])
    await _emit("registry_updated", {"ambulance_id": ambulance_id})
    return {"ambulance_id": ambulance_id, "updated": True}


@app.patch("/api/registry/hospitals/{hospital_id}/contact")
async def update_hospital_contact(hospital_id: str, body: HospitalContactBody, user: dict[str, Any] = Depends(require_roles("admin"))):
    with atomic_tx() as conn:
        cur = conn.execute("UPDATE hospitals SET emergency_phone=?, er_email=? WHERE id=?", (body.emergency_phone.strip(), body.er_email.strip(), hospital_id))
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="Hospital not found")
        log_audit(conn, "HOSPITAL_CONTACT_UPDATED", "hospital", hospital_id, f"Updated ER contact for {hospital_id}", actor_id=user["id"], actor_role=user["role"])
    await _emit("registry_updated", {"hospital_id": hospital_id})
    return {"hospital_id": hospital_id, "updated": True}


# ---------- Citizen Emergency ICE Profile & Unknown-Victim Family Lookup ----------

@app.post("/api/profiles/register")
async def register_emergency_profile(body: EmergencyProfileBody):
    pid = new_id("ICE")
    now = utc_now_iso()
    phone = body.phone.strip()
    with atomic_tx() as conn:
        conn.execute(
            """
            INSERT INTO emergency_profiles (id, full_name, phone, vehicle_plate, blood_group, allergies, ice_contact_name, ice_contact_phone, ice_relation, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(phone) DO UPDATE SET
                full_name=excluded.full_name, vehicle_plate=excluded.vehicle_plate,
                blood_group=excluded.blood_group, allergies=excluded.allergies,
                ice_contact_name=excluded.ice_contact_name, ice_contact_phone=excluded.ice_contact_phone,
                ice_relation=excluded.ice_relation, updated_at=excluded.updated_at
            """,
            (pid, body.full_name.strip(), phone, body.vehicle_plate.strip().upper(), body.blood_group.strip(), body.allergies.strip(), body.ice_contact_name.strip(), body.ice_contact_phone.strip(), body.ice_relation.strip(), now),
        )
        log_audit(conn, "ICE_PROFILE_REGISTERED", "profile", pid, f"Citizen registered ICE emergency contact profile for {phone[-4:]}", actor_id="citizen", actor_role="bystander")
    return {"status": "saved", "message": "Emergency medical & ICE family contact saved securely."}


@app.get("/api/profiles/lookup")
def lookup_profile(query: str, user: dict[str, Any] = Depends(require_roles("admin", "dispatcher", "hospital_admin", "ambulance_driver"))):
    q = query.strip()
    conn = get_conn()
    try:
        row = conn.execute(
            "SELECT * FROM emergency_profiles WHERE phone=? OR UPPER(vehicle_plate)=UPPER(?) LIMIT 1",
            (q, q),
        ).fetchone()
        if not row:
            return {"found": False, "message": "No registered ICE profile found for this phone/plate."}
        return {"found": True, "profile": dict(row)}
    finally:
        conn.close()


@app.post("/api/incidents/{incident_id}/attach-family")
async def attach_family_contact(incident_id: str, body: AttachFamilyBody):
    now = utc_now_iso()
    with atomic_tx() as conn:
        row = conn.execute("SELECT * FROM incidents WHERE id=?", (incident_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Incident not found")
        net_mode = get_network_mode(conn)
        conn.execute(
            "UPDATE incidents SET victim_name=?, family_phone=?, family_contact_status='CONTACT_REGISTERED' WHERE id=?",
            (body.victim_name.strip(), body.family_phone.strip(), incident_id),
        )
        status = "OFFLINE_STORED" if net_mode == "offline" else "DELIVERED"
        nid = new_id("NTF")
        conn.execute(
            """
            INSERT INTO notifications (
                id, incident_id, recipient_type, recipient_target, channel, payload_json,
                status, attempts, provider_name, provider_message_id, last_error, created_at, updated_at
            ) VALUES (?, ?, 'family', ?, 'sms', ?, ?, 1, 'mock_sms_adapter', ?, ?, ?, ?)
            """,
            (
                nid, incident_id, f"{body.victim_name} ICE ({body.family_phone})",
                json.dumps({"message": f"Emergency alert for {body.victim_name} ({incident_id}). Hospital: {row['assigned_hospital_id'] or 'Pending'}."}),
                status, new_id("SMS") if status == "DELIVERED" else None,
                "Stored offline — not yet sent" if status == "OFFLINE_STORED" else None,
                now, now,
            ),
        )
        log_audit(conn, "FAMILY_CONTACT_ATTACHED", "incident", incident_id, f"Identified family contact attached; SMS status: {status}")
    await _emit("incident_updated", {"incident_id": incident_id})
    return {"incident_id": incident_id, "notification_status": status}


# ---------- Scenarios A–K ----------

@app.get("/api/scenarios")
def list_scenarios():
    return {"scenarios": SCENARIO_CATALOG}


@app.post("/api/scenarios/{scenario_id}/run")
async def execute_scenario(scenario_id: str):
    try:
        res = run_scenario(scenario_id)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    await _emit("scenario_executed", {"scenario_id": scenario_id.upper()})
    return res


# ---------- Live Mobile Field Camera & Multi-Device Corroboration ----------

@app.get("/api/field-camera/events")
def list_camera_events():
    conn = get_conn()
    try:
        rows = conn.execute("SELECT * FROM camera_feed_events ORDER BY created_at DESC LIMIT 40").fetchall()
        return {"events": [dict(r) for r in rows]}
    finally:
        conn.close()


@app.post("/api/field-camera/report")
async def field_camera_report(
    device_id: str = Form(default="CAM-MOBILE-01"),
    node_id: str = Form(default="N_MG"),
    address_label: str = Form(default="MG Road Junction"),
    lat: float = Form(default=12.9756),
    lng: float = Form(default=77.6066),
    sensor_impact: bool = Form(default=False),
    possible_victims: int = Form(default=2),
    notes: str = Form(default="Live mobile camera test capture"),
    file: UploadFile | None = File(default=None),
    prev_file: UploadFile | None = File(default=None),
):
    """Ingests live camera capture from a mobile phone during examiner testing.

    Cross-device corroboration:
      - 1st phone alone -> HELD as NEEDS_VERIFICATION (proves false-alarm protection).
      - 2nd independent phone (different device_id) at same node within 5 min OR sensor impact
        -> CORROBORATED -> auto-verifies & triggers full central dispatch!
    """
    img_bytes = await file.read() if file is not None else None
    prev_bytes = await prev_file.read() if prev_file is not None else None

    if not img_bytes:
        raise HTTPException(
            status_code=400,
            detail="No camera frame captured. Please capture or upload a real photo before analyzing.",
        )

    cv_res = analyze_camera_frame(
        image_bytes=img_bytes,
        prev_image_bytes=prev_bytes,
        simulated_profile={
            "camera_id": device_id,
            "vehicles_detected": 2,
            "sudden_stop_detected": sensor_impact,
        },
    )

    # Do NOT invent an emergency when the photo shows NO accident indicators and no sensor trigger!
    if not cv_res.get("accident_detected") and not sensor_impact:
        return {
            "event_id": None,
            "incident_id": None,
            "device_id": device_id,
            "accident_detected": False,
            "cv": cv_res,
            "corroborated_with": None,
            "auto_dispatched": False,
            "dispatch": None,
            "message": f"No collision indicators detected in this photo ({cv_res['confidence']*100:.0f}% visual score). No incident created.",
        }
    evidence_list: list[dict[str, Any]] = [cv_res]
    if sensor_impact:
        evidence_list.append(
            analyze_vehicle_sensor({
                "device_id": f"{device_id}-ACCEL",
                "accel_x": 64,
                "gyro_z": 115,
                "speed_drop_kmh": 48,
                "airbag_deployed": True,
            })
        )

    now = utc_now_iso()
    cutoff = (datetime.now(timezone.utc) - timedelta(minutes=5)).isoformat()
    ev_id = new_id("CAM")
    dispatch_res = None
    corroborated_with: str | None = None
    incident_id = ""

    with atomic_tx() as conn:
        near = find_nearest_node(conn, lat, lng)
        target_node = node_id or near["id"]
        # Check for an existing unverified incident at the same node from a DIFFERENT device within 5 min
        recent_other = conn.execute(
            """
            SELECT * FROM camera_feed_events
            WHERE node_id=? AND device_id!=? AND created_at>=? AND incident_id IS NOT NULL
            ORDER BY created_at DESC LIMIT 1
            """,
            (target_node, device_id, cutoff),
        ).fetchone()

        if recent_other:
            corroborated_with = recent_other["device_id"]
            incident_id = recent_other["incident_id"]
            inc_row = conn.execute("SELECT * FROM incidents WHERE id=?", (incident_id,)).fetchone()
            if inc_row:
                prev_ev = json.loads(inc_row["evidence_json"] or "[]")
                merged_ev = prev_ev + evidence_list
                fusion = fuse_evidence_and_estimate_severity(
                    merged_ev,
                    vehicles_involved=max(2, inc_row["vehicles_involved"]),
                    possible_victims=max(possible_victims, inc_row["possible_victims"]),
                    medical_observations=[notes] if notes else None,
                )
                conn.execute(
                    """
                    UPDATE incidents
                    SET source_summary=?, evidence_json=?, confidence=?, severity=?, triage_level=?,
                        status=CASE WHEN status='NEEDS_VERIFICATION' THEN 'VERIFIED' ELSE status END,
                        verified_at=COALESCE(verified_at, ?)
                    WHERE id=?
                    """,
                    (
                        f"Corroborated: {corroborated_with} + {device_id}",
                        json.dumps(merged_ev),
                        max(fusion["confidence"], 0.86),
                        fusion["severity"] if fusion["severity"] != "Uncertain / Needs verification" else "High",
                        min(fusion["triage_level"], 2),
                        now,
                        incident_id,
                    ),
                )
                log_audit(
                    conn,
                    "CAMERA_CORROBORATED",
                    "incident",
                    incident_id,
                    f"Second independent device {device_id} corroborated {corroborated_with} → triggering emergency dispatch!",
                    {"device_1": corroborated_with, "device_2": device_id, "cv_conf": cv_res["confidence"]},
                    actor_id=device_id,
                    actor_role="field_camera",
                )
                dispatch_res = _assign_incident_in_tx(conn, incident_id, actor_id=device_id, actor_role="field_camera")
        else:
            fusion = fuse_evidence_and_estimate_severity(
                evidence_list,
                vehicles_involved=2,
                possible_victims=max(1, possible_victims),
                medical_observations=[notes] if sensor_impact else None,
            )
            incident_id = new_id("INC")
            net_mode = get_network_mode(conn)
            conn.execute(
                """
                INSERT INTO incidents (
                    id, source_summary, lat, lng, address_label, nearest_node_id,
                    severity, severity_auto, confidence, status, vehicles_involved, possible_victims,
                    medical_requirements_json, evidence_json, missing_info_json,
                    triage_level, connectivity_mode, reporter_notes, created_at, verified_at, is_demo
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 2, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
                """,
                (
                    incident_id,
                    f"Field Camera {device_id}" + (" + Sensor Impact" if sensor_impact else ""),
                    lat, lng, address_label, target_node,
                    fusion["severity"], fusion["severity"], fusion["confidence"], fusion["status"],
                    max(1, possible_victims),
                    json.dumps(fusion["medical_requirements"]),
                    json.dumps(evidence_list),
                    json.dumps(fusion["missing_info"]),
                    fusion["triage_level"], net_mode, notes, now,
                    now if fusion["status"] == "VERIFIED" else None,
                ),
            )
            log_audit(
                conn,
                "FIELD_CAMERA_CAPTURE",
                "incident",
                incident_id,
                f"Capture from {device_id} ({cv_res['confidence']*100:.0f}% conf) → {fusion['status']}",
                {"cv": cv_res, "sensor_impact": sensor_impact},
                actor_id=device_id,
                actor_role="field_camera",
            )
            if fusion["auto_dispatch_allowed"]:
                dispatch_res = _assign_incident_in_tx(conn, incident_id, actor_id=device_id, actor_role="field_camera")

        conn.execute(
            """
            INSERT INTO camera_feed_events (
                id, device_id, node_id, lat, lng, confidence, motion_delta, engine,
                summary, incident_id, corroborated, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                ev_id, device_id, target_node, lat, lng, cv_res["confidence"],
                float(cv_res.get("motion_delta", 0.0)), cv_res["engine"],
                cv_res["summary"], incident_id, 1 if (corroborated_with or sensor_impact) else 0, now,
            ),
        )

    await _emit("camera_report", {"incident_id": incident_id, "device_id": device_id, "corroborated": bool(corroborated_with or sensor_impact)})
    return {
        "event_id": ev_id,
        "incident_id": incident_id,
        "device_id": device_id,
        "cv": cv_res,
        "corroborated_with": corroborated_with,
        "auto_dispatched": bool(dispatch_res),
        "dispatch": dispatch_res,
        "message": (
            f"CORROBORATED with {corroborated_with}! Full dispatch triggered."
            if corroborated_with
            else "Sensor + Camera corroborated! Dispatch triggered."
            if sensor_impact
            else "1st camera capture logged as NEEDS_VERIFICATION. Capture from a 2nd phone (or enable Sensor Impact) to auto-corroborate and dispatch!"
        ),
    }


# ---------- Step-by-Step Live Lifecycle Stepper (for Presentation Demo) ----------

@app.post("/api/incidents/{incident_id}/advance-step")
async def advance_incident_step(incident_id: str):
    """Advances an active incident realistically along Stage 1 → Scene → Stage 2 → Hospital → Resolved."""
    now = utc_now_iso()
    with atomic_tx() as conn:
        row = conn.execute("SELECT * FROM incidents WHERE id=?", (incident_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Incident not found")
        amb_id = row["assigned_ambulance_id"]
        hosp_id = row["assigned_hospital_id"]
        st = row["status"]
        s1 = json.loads(row["stage1_route_json"]) if row["stage1_route_json"] else None
        s2 = json.loads(row["stage2_route_json"]) if row["stage2_route_json"] else None

        next_msg = ""
        if st == "DISPATCHED":
            conn.execute("UPDATE dispatches SET status='ACKNOWLEDGED', acknowledged_at=? WHERE incident_id=? AND status IN ('RESERVED','DISPATCHED')", (now, incident_id))
            if amb_id:
                mid = s1["coords"][len(s1["coords"]) // 2] if (s1 and s1.get("coords")) else [row["lat"], row["lng"]]
                conn.execute("UPDATE ambulances SET status='EN_ROUTE_TO_SCENE', lat=?, lng=?, last_ack_at=?, gps_updated_at=? WHERE id=?", (mid[0], mid[1], now, now, amb_id))
            conn.execute("UPDATE incidents SET status='AMBULANCE_ACKED', decision_notes=? WHERE id=?", (f"{amb_id} acknowledged dispatch and is en route along Stage 1 fastest route.", incident_id))
            next_msg = "Ambulance acknowledged & en route (mid-route on Stage 1)."
        elif st == "AMBULANCE_ACKED":
            if amb_id:
                conn.execute("UPDATE ambulances SET status='ON_SCENE', lat=?, lng=?, gps_updated_at=? WHERE id=?", (row["lat"], row["lng"], now, amb_id))
            if hosp_id:
                conn.execute("UPDATE incidents SET hospital_acceptance_status='ACCEPTED' WHERE id=?", (incident_id,))
            conn.execute("UPDATE incidents SET status='ON_SCENE', decision_notes=? WHERE id=?", (f"{amb_id} arrived on scene. Stabilizing patient(s); hospital {hosp_id} confirmed receiving bay.", incident_id))
            next_msg = "Ambulance arrived on scene; patient stabilization & hospital bay confirmed."
        elif st == "ON_SCENE":
            if amb_id:
                mid = s2["coords"][len(s2["coords"]) // 2] if (s2 and s2.get("coords")) else [row["lat"], row["lng"]]
                conn.execute("UPDATE ambulances SET status='TRANSPORTING', lat=?, lng=?, gps_updated_at=? WHERE id=?", (mid[0], mid[1], now, amb_id))
            conn.execute("UPDATE incidents SET status='TRANSPORTING', decision_notes=? WHERE id=?", (f"Transporting patient(s) along Stage 2 route toward {hosp_id}.", incident_id))
            next_msg = "Patient loaded; transporting toward hospital (mid-route on Stage 2)."
        elif st == "TRANSPORTING":
            hosp = conn.execute("SELECT lat, lng, name FROM hospitals WHERE id=?", (hosp_id,)).fetchone() if hosp_id else None
            if amb_id and hosp:
                conn.execute("UPDATE ambulances SET status='AT_HOSPITAL', lat=?, lng=?, gps_updated_at=? WHERE id=?", (hosp["lat"], hosp["lng"], now, amb_id))
            conn.execute("UPDATE incidents SET status='AT_HOSPITAL', decision_notes=? WHERE id=?", (f"Arrived at {hosp['name'] if hosp else 'hospital'}. ER team handover in progress; family updated.", incident_id))
            next_msg = "Arrived at hospital; ER handover & family update complete."
        elif st == "AT_HOSPITAL":
            conn.execute("UPDATE incidents SET status='RESOLVED', resolved_at=?, decision_notes=? WHERE id=?", (now, "ER handover completed. Incident closed and ambulance returned to AVAILABLE.", incident_id))
            conn.execute("UPDATE dispatches SET status='COMPLETED' WHERE incident_id=? AND status IN ('RESERVED','DISPATCHED','ACKNOWLEDGED')", (incident_id,))
            if amb_id:
                amb = conn.execute("SELECT station_node_id FROM ambulances WHERE id=?", (amb_id,)).fetchone()
                stn = conn.execute("SELECT lat, lng FROM road_nodes WHERE id=?", (amb["station_node_id"],)).fetchone() if amb else None
                if stn:
                    conn.execute("UPDATE ambulances SET status='AVAILABLE', current_incident_id=NULL, lat=?, lng=?, gps_updated_at=? WHERE id=?", (stn["lat"], stn["lng"], now, amb_id))
                else:
                    conn.execute("UPDATE ambulances SET status='AVAILABLE', current_incident_id=NULL WHERE id=?", (amb_id,))
            next_msg = "Incident resolved; ambulance released back to fleet."
        else:
            next_msg = f"No automatic advance from status '{st}'."

        log_audit(conn, "LIFECYCLE_STEP_ADVANCED", "incident", incident_id, next_msg, actor_id="presenter", actor_role="dispatcher")

    await _emit("incident_updated", {"incident_id": incident_id})
    return {"incident_id": incident_id, "message": next_msg}


# ---------- Team Collaboration & Email-Ready Access Approval ----------

@app.get("/api/team/requests")
def list_team_requests():
    conn = get_conn()
    try:
        rows = conn.execute("SELECT id, email, full_name, requested_role, reason, status, email_delivery, approved_by, decided_at, created_at FROM team_access_requests ORDER BY created_at DESC").fetchall()
        return {"requests": [dict(r) for r in rows]}
    finally:
        conn.close()


@app.post("/api/team/request-access")
async def request_team_access(body: TeamAccessRequestBody, request: Request):
    rid = new_id("REQ")
    token = secrets.token_urlsafe(24)
    now = utc_now_iso()
    base = str(request.base_url).rstrip("/")
    approve_url = f"{base}/api/team/approve-link/{token}"
    email_status = _send_approval_email_if_configured(body.email, body.full_name, body.requested_role, approve_url)

    with atomic_tx() as conn:
        conn.execute(
            """
            INSERT INTO team_access_requests (
                id, email, full_name, requested_role, reason, status,
                approval_token, email_delivery, created_at
            ) VALUES (?, ?, ?, ?, ?, 'PENDING', ?, ?, ?)
            """,
            (rid, body.email.strip().lower(), body.full_name.strip(), body.requested_role, body.reason.strip(), token, email_status, now),
        )
        log_audit(conn, "TEAM_ACCESS_REQUESTED", "team", rid, f"{body.full_name} ({body.email}) requested '{body.requested_role}' access", {"email_delivery": email_status})

    await _emit("team_updated", {"request_id": rid})
    return {
        "request_id": rid,
        "status": "PENDING",
        "email_delivery": email_status,
        "approval_link": approve_url,
    }


@app.post("/api/team/requests/{request_id}/decide")
async def decide_team_request(request_id: str, body: TeamDecisionBody):
    now = utc_now_iso()
    with atomic_tx() as conn:
        row = conn.execute("SELECT * FROM team_access_requests WHERE id=?", (request_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Access request not found")
        conn.execute(
            "UPDATE team_access_requests SET status=?, approved_by=?, decided_at=? WHERE id=?",
            (body.decision, body.approver, now, request_id),
        )
        if body.decision == "APPROVED":
            # Create demo-ready user record if not already present (temp random password — owner shares/resets securely)
            existing = conn.execute("SELECT id FROM users WHERE email=?", (row["email"],)).fetchone()
            if not existing:
                from .auth import hash_password
                conn.execute(
                    "INSERT INTO users (id, email, full_name, role, password_hash, org_id, active, created_at) VALUES (?, ?, ?, ?, ?, 'TEAM', 1, ?)",
                    (new_id("U"), row["email"], row["full_name"], row["requested_role"], hash_password(secrets.token_urlsafe(12)), now),
                )
        log_audit(conn, f"TEAM_ACCESS_{body.decision}", "team", request_id, f"{body.approver} {body.decision} access for {row['email']} ({row['requested_role']})")

    await _emit("team_updated", {"request_id": request_id})
    return {"request_id": request_id, "status": body.decision}


@app.get("/api/team/approve-link/{token}")
def approve_via_email_link(token: str):
    now = utc_now_iso()
    with atomic_tx() as conn:
        row = conn.execute("SELECT * FROM team_access_requests WHERE approval_token=?", (token,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Invalid or expired approval link")
        if row["status"] == "PENDING":
            conn.execute("UPDATE team_access_requests SET status='APPROVED', approved_by='Email Approval Link', decided_at=? WHERE id=?", (now, row["id"]))
            existing = conn.execute("SELECT id FROM users WHERE email=?", (row["email"],)).fetchone()
            if not existing:
                from .auth import hash_password
                conn.execute(
                    "INSERT INTO users (id, email, full_name, role, password_hash, org_id, active, created_at) VALUES (?, ?, ?, ?, ?, 'TEAM', 1, ?)",
                    (new_id("U"), row["email"], row["full_name"], row["requested_role"], hash_password(secrets.token_urlsafe(12)), now),
                )
            log_audit(conn, "TEAM_ACCESS_APPROVED", "team", row["id"], f"Approved via email link: {row['email']} ({row['requested_role']})")
        return {"status": "APPROVED", "email": row["email"], "role": row["requested_role"], "message": "Access approved and logged in audit trail."}


# ---------- WebSocket ----------

@app.websocket("/ws")
async def websocket_endpoint(ws: WebSocket):
    await ws_manager.connect(ws)
    try:
        await ws.send_text(json.dumps({"event": "connected", "ts": utc_now_iso()}))
        while True:
            await asyncio.wait_for(ws.receive_text(), timeout=60.0)
    except (WebSocketDisconnect, asyncio.TimeoutError, Exception):
        ws_manager.disconnect(ws)


# ---------- Serve Built React Frontend (Single-Link Deployment) ----------

_DIST_DIR = Path(__file__).resolve().parent.parent / "frontend" / "dist"
if _DIST_DIR.exists():
    _assets_dir = _DIST_DIR / "assets"
    if _assets_dir.exists():
        app.mount("/assets", StaticFiles(directory=str(_assets_dir)), name="assets")

    @app.get("/{full_path:path}")
    def serve_spa(full_path: str):
        if full_path.startswith("api/") or full_path == "ws":
            raise HTTPException(status_code=404, detail="Not found")
        candidate = (_DIST_DIR / full_path).resolve()
        if full_path and candidate.is_file() and _DIST_DIR.resolve() in candidate.parents:
            return FileResponse(str(candidate))
        return FileResponse(str(_DIST_DIR / "index.html"))
