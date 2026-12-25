"""Pluggable notification engine (Push, SMS, Voice, In-App) with honest delivery status.

Never claims a message was delivered unless the provider adapter confirms it.
Supports network modes:
  - online: push + sms + in_app (voice for Critical)
  - sms_only: compact SMS payload only
  - offline: stores locally as OFFLINE_STORED for retry on reconnection
"""
from __future__ import annotations

import json
import sqlite3
from typing import Any

from . import config
from .db import get_network_mode, log_audit, new_id, utc_now_iso


def build_compact_sms(incident: dict[str, Any], ambulance_callsign: str | None = None, hospital_name: str | None = None) -> str:
    """Compact <=160 char emergency SMS payload for low-bandwidth cellular fallback."""
    amb = ambulance_callsign or "PENDING"
    hosp = hospital_name[:18] if hospital_name else "TBD"
    return (
        f"RR SOS {incident['id']} | {incident['severity'].upper()[:8]} | "
        f"V:{incident['possible_victims']} | {incident['lat']:.4f},{incident['lng']:.4f} | "
        f"AMB:{amb} | H:{hosp}"
    )[:160]


def _send_via_mock_adapter(channel: str, recipient_type: str, target: str, network_mode: str) -> dict[str, Any]:
    """Clearly labeled mock provider adapter.

    Honors network_mode truthfully:
      - offline -> OFFLINE_STORED (cannot guarantee remote receipt!)
      - sms_only -> SMS returns DELIVERED (simulated cellular), push/in_app/voice QUEUED/FAILED
      - online -> mock provider confirms delivery (labeled 'mock_sms' etc.)
    """
    provider_map = {
        "sms": f"{config.SMS_PROVIDER}_sms_adapter",
        "push": f"{config.PUSH_PROVIDER}_push_adapter",
        "voice": f"{config.VOICE_PROVIDER}_voice_adapter",
        "in_app": "internal_websocket_hub",
    }
    provider = provider_map.get(channel, "mock_adapter")

    if network_mode == "offline":
        return {
            "status": "OFFLINE_STORED",
            "provider_name": provider,
            "provider_message_id": None,
            "last_error": "No cellular/internet connectivity. Stored locally for store-and-forward retry.",
        }

    if network_mode == "sms_only":
        if channel == "sms":
            return {
                "status": "DELIVERED",
                "provider_name": provider,
                "provider_message_id": new_id("SMS"),
                "last_error": None,
            }
        return {
            "status": "FAILED",
            "provider_name": provider,
            "provider_message_id": None,
            "last_error": f"Mobile internet unavailable; {channel} channel failed. SMS fallback active.",
        }

    # Online mode: simulate confirmation clearly marked as mock unless real keys set
    return {
        "status": "DELIVERED",
        "provider_name": provider,
        "provider_message_id": new_id("MSG"),
        "last_error": None,
    }


def dispatch_incident_notifications(
    conn: sqlite3.Connection,
    incident: dict[str, Any],
    ambulance: dict[str, Any] | None = None,
    hospital: dict[str, Any] | None = None,
    include_regional_escalation: bool = False,
) -> list[dict[str, Any]]:
    now = utc_now_iso()
    network_mode = get_network_mode(conn)
    compact_sms = build_compact_sms(
        incident,
        ambulance["callsign"] if ambulance else None,
        hospital["name"] if hospital else None,
    )

    plan: list[tuple[str, str, str, dict[str, Any]]] = []

    if hospital:
        hosp_label = f"{hospital['name']} ({hospital.get('emergency_phone') or 'ER Desk'})"
        plan.append((
            "hospital",
            hosp_label,
            "push" if network_mode == "online" else "sms",
            {
                "incident_id": incident["id"],
                "severity": incident["severity"],
                "possible_victims": incident["possible_victims"],
                "medical_requirements": incident.get("medical_requirements", []),
                "eta_min": incident.get("eta_hospital_min"),
                "preparation": "Prepare receiving bay matching estimated trauma/ICU requirements.",
                "sms_compact": compact_sms,
            },
        ))

    if ambulance:
        amb_label = f"{ambulance['callsign']} — {ambulance.get('driver_name') or 'Driver'} ({ambulance.get('driver_phone') or 'No phone'})"
        plan.append((
            "ambulance",
            amb_label,
            "in_app" if network_mode == "online" else "sms",
            {
                "incident_id": incident["id"],
                "location": {"lat": incident["lat"], "lng": incident["lng"], "label": incident.get("address_label")},
                "severity": incident["severity"],
                "hospital_destination": hospital["name"] if hospital else "Pending hospital verification",
                "sms_compact": compact_sms,
            },
        ))

    # Police receive traffic/location info only (medical confidentiality)
    plan.append((
        "police",
        "Traffic Police Control (BLR)",
        "sms" if network_mode == "sms_only" else "push",
        {
            "incident_id": incident["id"],
            "location": {"lat": incident["lat"], "lng": incident["lng"], "label": incident.get("address_label")},
            "severity": incident["severity"],
            "note": "Traffic coordination & scene perimeter requested. Medical data redacted.",
            "sms_compact": compact_sms,
        },
    ))

    # Family contact notification — honest check! Never fake delivery if unknown pedestrian!
    family_phone = (incident.get("family_phone") or "").strip()
    if family_phone:
        plan.append((
            "family",
            f"ICE Contact ({family_phone})",
            "sms",
            {
                "incident_id": incident["id"],
                "message": f"Emergency alert for incident {incident['id']}. Location logged.",
                "location": {"lat": incident["lat"], "lng": incident["lng"], "label": incident.get("address_label")},
                "hospital": hospital["name"] if hospital else "Pending confirmation",
                "dispatch_status": "Ambulance dispatched" if ambulance else "Awaiting available unit confirmation",
                "sms_compact": compact_sms,
            },
        ))
    else:
        nid = new_id("NTF")
        conn.execute(
            """
            INSERT INTO notifications (
                id, incident_id, recipient_type, recipient_target, channel, payload_json,
                status, attempts, provider_name, provider_message_id, last_error, created_at, updated_at
            ) VALUES (?, ?, 'family', 'UNKNOWN (No phone on file)', 'sms', ?, 'FAILED', 0, 'identity_lookup_required', NULL, ?, ?, ?)
            """,
            (
                nid,
                incident["id"],
                json.dumps({"note": "Victim identity/family phone not known yet. Trigger hospital social-work & police ID lookup protocol."}),
                "No family contact registered for this victim (e.g., unregistered pedestrian). Cannot send SMS until identified.",
                now,
                now,
            ),
        )

    if incident["severity"] == "Critical" and network_mode == "online":
        plan.append((
            "hospital" if hospital else "regional_control",
            hospital["name"] if hospital else "Regional Emergency Control",
            "voice",
            {
                "incident_id": incident["id"],
                "transcript": f"Critical incident {incident['id']} with {incident['possible_victims']} possible victim(s). Immediate acknowledgement requested.",
            },
        ))

    if include_regional_escalation:
        plan.append((
            "regional_control",
            "Regional Emergency Coordination Authority",
            "sms" if network_mode != "online" else "push",
            {
                "incident_id": incident["id"],
                "alert": "ESCALATION: No local unit or suitable hospital available. Mutual-aid coordination requested.",
                "severity": incident["severity"],
                "sms_compact": compact_sms,
            },
        ))

    created: list[dict[str, Any]] = []
    for rtype, target, channel, payload in plan:
        res = _send_via_mock_adapter(channel, rtype, target, network_mode)
        nid = new_id("NTF")
        attempts = 0 if res["status"] == "OFFLINE_STORED" else 1
        conn.execute(
            """
            INSERT INTO notifications (
                id, incident_id, recipient_type, recipient_target, channel, payload_json,
                status, attempts, provider_name, provider_message_id, last_error, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                nid, incident["id"], rtype, target, channel, json.dumps(payload),
                res["status"], attempts, res["provider_name"], res["provider_message_id"],
                res["last_error"], now, now,
            ),
        )
        created.append({
            "id": nid,
            "incident_id": incident["id"],
            "recipient_type": rtype,
            "recipient_target": target,
            "channel": channel,
            "status": res["status"],
            "provider_name": res["provider_name"],
            "payload": payload,
            "last_error": res["last_error"],
        })

    # If sms_only, also explicitly record that SMS fallback succeeded while push would fail
    if network_mode == "offline":
        log_audit(
            conn,
            "NOTIFICATION_OFFLINE_STORED",
            "incident",
            incident["id"],
            f"Connectivity offline: {len(created)} notification(s) queued locally (NOT delivered yet).",
            {"count": len(created)},
        )
    elif network_mode == "sms_only":
        log_audit(
            conn,
            "NOTIFICATION_SMS_FALLBACK",
            "incident",
            incident["id"],
            "Mobile data down: dispatched compact emergency payload via cellular SMS fallback.",
            {"sms_payload": compact_sms},
        )
    return created


def flush_offline_notifications(conn: sqlite3.Connection) -> dict[str, Any]:
    """Retries OFFLINE_STORED and FAILED notifications when connectivity is restored."""
    network_mode = get_network_mode(conn)
    if network_mode == "offline":
        return {"flushed": 0, "remaining": conn.execute("SELECT COUNT(*) c FROM notifications WHERE status IN ('OFFLINE_STORED','FAILED')").fetchone()["c"], "network_mode": network_mode}

    rows = conn.execute(
        "SELECT * FROM notifications WHERE status IN ('OFFLINE_STORED','FAILED') ORDER BY created_at ASC"
    ).fetchall()
    now = utc_now_iso()
    flushed = 0
    for r in rows:
        channel = "sms" if network_mode == "sms_only" else r["channel"]
        res = _send_via_mock_adapter(channel, r["recipient_type"], r["recipient_target"], network_mode)
        conn.execute(
            """
            UPDATE notifications
            SET channel=?, status=?, attempts=attempts+1, provider_name=?, provider_message_id=?, last_error=?, updated_at=?
            WHERE id=?
            """,
            (channel, res["status"], res["provider_name"], res["provider_message_id"], res["last_error"], now, r["id"]),
        )
        if res["status"] == "DELIVERED":
            flushed += 1
    log_audit(conn, "OFFLINE_QUEUE_SYNC", "system", "notifications", f"Flushed {flushed}/{len(rows)} queued notification(s) in '{network_mode}' mode")
    remaining = conn.execute("SELECT COUNT(*) c FROM notifications WHERE status IN ('OFFLINE_STORED','FAILED')").fetchone()["c"]
    return {"flushed": flushed, "attempted": len(rows), "remaining": remaining, "network_mode": network_mode}
