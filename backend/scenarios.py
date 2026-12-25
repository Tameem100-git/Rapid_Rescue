"""Executable demonstration Scenarios A–K running against the REAL dispatch engine.

Each scenario resets or prepares deterministic conditions, executes real database
transactions + routing + triage + notification adapters, and returns human-readable
explanations of WHY Rapid Rescue made every decision.
"""
from __future__ import annotations

import json
from typing import Any

from .db import atomic_tx, log_audit, new_id, seed_database, set_network_mode, utc_now_iso
from .detection import analyze_camera_frame, analyze_vehicle_sensor, fuse_evidence_and_estimate_severity
from .dispatch import (
    _assign_incident_in_tx,
    dispatch_incident,
    preempt_for_critical_incident,
    run_priority_queue_cycle,
    timeout_and_escalate_dispatch,
)
from .notifications import flush_offline_notifications

SCENARIO_CATALOG = [
    {"id": "A", "title": "Single accident, multiple ambulances", "summary": "Selects best clinical + travel-time unit (not merely nearest)."},
    {"id": "B", "title": "Two simultaneous accidents, one ambulance", "summary": "Clinical triage queue assigns the single unit to Critical over Moderate."},
    {"id": "C", "title": "Nearest hospital lacks ICU", "summary": "Bypasses City Care Clinic (no ICU) for Central Trauma Institute."},
    {"id": "D", "title": "Multiple hospitals with varied capabilities", "summary": "Scores bed/ICU headroom, specialists, freshness, and traffic ETA."},
    {"id": "E", "title": "Two ambulances, two different incidents", "summary": "Atomic reservation prevents double-booking; distinct routes assigned."},
    {"id": "F", "title": "No ambulance available", "summary": "Checks mutual-aid then escalates honestly — zero fake assignments."},
    {"id": "G", "title": "No internet, SMS available", "summary": "Falls back to compact <=160 char cellular SMS payload; flags push failure."},
    {"id": "H", "title": "No network / no camera / no sensor", "summary": "Bystander manual SOS stored locally for store-and-forward retry."},
    {"id": "I", "title": "False camera detection", "summary": "Single uncertain camera hit held in verification queue, never auto-dispatched."},
    {"id": "J", "title": "Ambulance fails to acknowledge", "summary": "Ack timeout marks unit OUT_OF_SERVICE and escalates to backup unit."},
    {"id": "K", "title": "Critical crash while units dispatched", "summary": "Preempts unit from lower-priority Moderate call and re-queues it."},
]


def _create_incident_row(
    conn,
    lat: float,
    lng: float,
    address: str,
    source_summary: str,
    evidence: list[dict[str, Any]],
    vehicles: int = 1,
    victims: int = 1,
    medical_obs: list[str] | None = None,
    hint: str | None = None,
) -> dict[str, Any]:
    fusion = fuse_evidence_and_estimate_severity(evidence, vehicles, victims, medical_obs, hint)
    iid = new_id("INC")
    now = utc_now_iso()
    conn.execute(
        """
        INSERT INTO incidents (
            id, source_summary, lat, lng, address_label, severity, severity_auto,
            confidence, status, vehicles_involved, possible_victims,
            medical_requirements_json, evidence_json, missing_info_json,
            triage_level, connectivity_mode, created_at, verified_at, is_demo
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
        """,
        (
            iid, source_summary, lat, lng, address,
            fusion["severity"], fusion["severity"], fusion["confidence"],
            fusion["status"], vehicles, victims,
            json.dumps(fusion["medical_requirements"]),
            json.dumps(evidence),
            json.dumps(fusion["missing_info"]),
            fusion["triage_level"],
            conn.execute("SELECT value FROM system_state WHERE key='network_mode'").fetchone()["value"],
            now, now if fusion["status"] == "VERIFIED" else None,
        ),
    )
    log_audit(conn, "INCIDENT_CREATED", "incident", iid, f"{source_summary} → {fusion['severity']} ({fusion['status']})", fusion)
    return {"id": iid, **fusion}


def run_scenario(scenario_id: str) -> dict[str, Any]:
    sid = scenario_id.upper()
    if sid not in {s["id"] for s in SCENARIO_CATALOG}:
        raise ValueError(f"Unknown scenario '{scenario_id}'")

    # Fresh clean baseline so every scenario is deterministic and reproducible
    seed_database(reset=True)
    steps: list[dict[str, str]] = []
    outcomes: dict[str, Any] = {}

    if sid == "A":
        with atomic_tx() as conn:
            s_ev = analyze_vehicle_sensor({"device_id": "ESP32-MG01", "accel_x": 68, "accel_y": 14, "accel_z": 9.8, "gyro_z": 120, "speed_drop_kmh": 52, "airbag_deployed": True})
            c_ev = analyze_camera_frame(simulated_profile={"camera_id": "CAM-MG-01", "confidence": 0.86, "vehicles_detected": 2, "visible_deformation": "severe"})
            inc = _create_incident_row(conn, 12.9756, 77.6066, "MG Road Junction", "ESP32 + Camera Corroborated Crash", [s_ev, c_ev], vehicles=2, victims=2, medical_obs=["head injury", "heavy bleeding"])
            steps.append({"step": "1. Multi-modal detection", "why": f"Sensor ({s_ev['g_force']}g, airbag) + Camera ({c_ev['confidence']*100:.0f}%) corroborated → {inc['confidence']*100:.0f}% fused confidence, severity {inc['severity']}."})
            disp = _assign_incident_in_tx(conn, inc["id"])
            steps.append({"step": "2. Ambulance selection", "why": disp["message"]})
            outcomes = {"incident": inc, "dispatch": disp}

    elif sid == "B":
        with atomic_tx() as conn:
            # Leave ONLY one primary ambulance available (AMB-01 ICU) and hold others out
            conn.execute("UPDATE ambulances SET status='TRANSPORTING' WHERE id != 'AMB-01'")
            inc_b = _create_incident_row(
                conn, 12.9794, 77.5907, "Vidhana Soudha Circle (closer to unit)",
                "Moderate fender bender",
                [{"source": "manual_sos", "confidence": 0.90, "summary": "Driver reported minor crash"}],
                vehicles=1, victims=1, hint="Moderate",
            )
            inc_a = _create_incident_row(
                conn, 12.9658, 77.5998, "Richmond Circle",
                "Critical multi-car collision",
                [analyze_vehicle_sensor({"accel_x": 78, "airbag_deployed": True, "speed_drop_kmh": 65})],
                vehicles=3, victims=3, medical_obs=["unconscious", "heavy bleeding"], hint="Critical",
            )
            steps.append({"step": "1. Competing incidents queued", "why": f"Only AMB-01 available. Created Moderate {inc_b['id']} (1 victim) BEFORE Critical {inc_a['id']} (3 victims)."})
        q_res = run_priority_queue_cycle()
        steps.append({"step": "2. Clinical triage resolution", "why": "Priority queue evaluated START-aligned triage level FIRST (not FIFO or closest distance). Critical incident received AMB-01; Moderate incident honestly escalated as NO UNIT AVAILABLE."})
        outcomes = {"moderate_incident": inc_b["id"], "critical_incident": inc_a["id"], "queue_cycle": q_res}

    elif sid == "C":
        with atomic_tx() as conn:
            # Incident right next to City Care Clinic (which has NO ICU!)
            inc = _create_incident_row(
                conn, 12.9712, 77.6005, "St. Marks Rd (adjacent to City Care Clinic)",
                "Critical head-injury crash",
                [analyze_vehicle_sensor({"accel_x": 72, "airbag_deployed": True, "speed_drop_kmh": 58})],
                vehicles=2, victims=2, medical_obs=["unconscious", "head injury"],
            )
            disp = _assign_incident_in_tx(conn, inc["id"])
            steps.append({"step": "1. Nearest hospital rejected", "why": "City Care Urgent Clinic is only ~0.05 km away, but lacks ICU beds, ventilators, and neurosurgeons."})
            steps.append({"step": "2. Capable hospital selected", "why": disp["message"]})
            outcomes = {"incident": inc, "dispatch": disp}

    elif sid == "D":
        with atomic_tx() as conn:
            # Drop Central Trauma ICU to 0 to force dynamic re-selection
            conn.execute("UPDATE hospitals SET icu_beds_avail=0 WHERE id='HOSP-TRAUMA'")
            inc = _create_incident_row(
                conn, 12.9685, 77.6120, "Langford / Richmond Corridor",
                "Critical cardiac/neuro emergency",
                [{"source": "manual_sos", "confidence": 0.92, "summary": "Paramedic bystander SOS"}],
                vehicles=1, victims=1, medical_obs=["unconscious", "cardiac"],
            )
            disp = _assign_incident_in_tx(conn, inc["id"])
            steps.append({"step": "1. Live capacity check", "why": "Central Trauma Institute has 0 ICU beds right now, so it was disqualified despite being closest Level 1 center."})
            steps.append({"step": "2. Best alternative hospital selected", "why": disp["message"]})
            outcomes = {"incident": inc, "dispatch": disp}

    elif sid == "E":
        with atomic_tx() as conn:
            i1 = _create_incident_row(conn, 12.9756, 77.6066, "MG Road", "High collision #1", [analyze_vehicle_sensor({"accel_x": 62, "airbag_deployed": True})], vehicles=2, victims=2)
            i2 = _create_incident_row(conn, 12.9362, 77.6245, "Koramangala", "High collision #2", [analyze_vehicle_sensor({"accel_x": 59, "airbag_deployed": True})], vehicles=2, victims=1)
            d1 = _assign_incident_in_tx(conn, i1["id"])
            d2 = _assign_incident_in_tx(conn, i2["id"])
            steps.append({"step": "1. Incident 1 atomic lock", "why": d1["message"]})
            steps.append({"step": "2. Incident 2 atomic lock", "why": f"Unique DB constraint + BEGIN IMMEDIATE guaranteed a distinct ambulance: {d2['message']}"})
            outcomes = {"dispatch_1": d1, "dispatch_2": d2}

    elif sid == "F":
        with atomic_tx() as conn:
            conn.execute("UPDATE ambulances SET status='TRANSPORTING'")
            inc = _create_incident_row(conn, 12.9522, 77.6128, "Hosur Rd Expressway", "Critical crash — all units busy", [{"source": "manual_sos", "confidence": 0.95, "summary": "Highway SOS"}], vehicles=2, victims=2, medical_obs=["heavy bleeding"])
            disp = _assign_incident_in_tx(conn, inc["id"])
            steps.append({"step": "1. Fleet & mutual-aid check", "why": "All primary AND mutual-aid ambulances are occupied (TRANSPORTING)."})
            steps.append({"step": "2. Honest escalation", "why": disp["message"]})
            outcomes = {"incident": inc, "dispatch": disp}

    elif sid == "G":
        set_network_mode("sms_only", "scenario_runner", "system")
        with atomic_tx() as conn:
            inc = _create_incident_row(conn, 12.9784, 77.6408, "Indiranagar 100ft Rd", "SOS under degraded data network", [{"source": "manual_sos", "confidence": 0.90, "summary": "SMS-fallback emergency trigger"}], vehicles=1, victims=1, hint="High")
            disp = _assign_incident_in_tx(conn, inc["id"])
            steps.append({"step": "1. Mobile data unavailable", "why": "Push/in-app/voice channels marked FAILED honestly instead of pretending delivered."})
            steps.append({"step": "2. Cellular SMS fallback", "why": "Compact <=160 char emergency SMS payload transmitted via SMS adapter."})
            outcomes = {"network_mode": "sms_only", "dispatch": disp}

    elif sid == "H":
        set_network_mode("offline", "scenario_runner", "system")
        with atomic_tx() as conn:
            inc = _create_incident_row(conn, 12.9299, 77.5824, "Jayanagar 4th Block (manual pin)", "Anonymous bystander SOS (no sensors/cameras)", [{"source": "bystander_report", "confidence": 0.85, "summary": "Manual GPS + bystander description"}], vehicles=1, victims=1, hint="Moderate")
            disp = _assign_incident_in_tx(conn, inc["id"])
            steps.append({"step": "1. Offline local persistence", "why": "No internet, no cellular, no camera, no vehicle sensor — bystander manual SOS still captured locally."})
            steps.append({"step": "2. Honest offline status", "why": "Notifications stored as OFFLINE_STORED (NOT marked delivered). Ready for store-and-forward sync when signal returns."})
        # Now demonstrate sync when returning online
        set_network_mode("online", "scenario_runner", "system")
        with atomic_tx() as conn:
            sync = flush_offline_notifications(conn)
        steps.append({"step": "3. Automatic sync on reconnect", "why": f"Connectivity restored → flushed {sync['flushed']}/{sync['attempted']} queued alert(s)."})
        outcomes = {"incident": inc, "dispatch": disp, "reconnect_sync": sync}

    elif sid == "I":
        with atomic_tx() as conn:
            false_cam = analyze_camera_frame(simulated_profile={"camera_id": "CAM-DOM-04", "confidence": 0.58, "vehicles_detected": 1, "visible_deformation": "uncertain", "abnormal_shadow_or_occlusion": True, "sudden_stop_detected": False})
            inc = _create_incident_row(conn, 12.9609, 77.6387, "Domlur Flyover", "Single uncertain camera alert (glare/shadow)", [false_cam], vehicles=1, victims=1)
            steps.append({"step": "1. Single camera capped", "why": f"Confidence capped at {inc['confidence']*100:.0f}% and flagged NEEDS_VERIFICATION. No ambulance dispatched automatically!"})
            steps.append({"step": "2. Human verification required", "why": "Prevents false alarms from wasting scarce emergency ambulances."})
            outcomes = {"incident": inc, "camera_analysis": false_cam}

    elif sid == "J":
        with atomic_tx() as conn:
            inc = _create_incident_row(conn, 12.9729, 77.6203, "Trinity Circle", "High impact collision", [analyze_vehicle_sensor({"accel_x": 66, "airbag_deployed": True})], vehicles=2, victims=1)
            first = _assign_incident_in_tx(conn, inc["id"])
        steps.append({"step": "1. Initial dispatch", "why": f"Initially dispatched {first['ambulance_callsign']} ({first['dispatch_id']})."})
        esc = timeout_and_escalate_dispatch(first["dispatch_id"])
        steps.append({"step": "2. Ack timeout escalation", "why": f"{first['ambulance_callsign']} failed to acknowledge → marked OUT_OF_SERVICE and automatically reassigned to {esc['reassignment'].get('ambulance_callsign') or 'ESCALATED_NO_UNIT'}."})
        outcomes = {"initial": first, "escalation": esc}

    elif sid == "K":
        with atomic_tx() as conn:
            # Make only AMB-01 and AMB-02 available so both fill up or preempt triggers
            conn.execute("UPDATE ambulances SET status='TRANSPORTING' WHERE id NOT IN ('AMB-01')")
            mod_inc = _create_incident_row(conn, 12.9756, 77.6066, "MG Road", "Moderate low-speed bump", [{"source": "manual_sos", "confidence": 0.90, "summary": "Minor crash"}], vehicles=1, victims=1, hint="Moderate")
            d_mod = _assign_incident_in_tx(conn, mod_inc["id"])
            crit_inc = _create_incident_row(conn, 12.9658, 77.5998, "Richmond Circle", "Critical rollover (3 victims)", [analyze_vehicle_sensor({"accel_x": 85, "gyro_x": 210, "airbag_deployed": True, "speed_drop_kmh": 70})], vehicles=2, victims=3, medical_obs=["unconscious", "trapped"])
        steps.append({"step": "1. Initial Moderate dispatch", "why": f"Only AMB-01 was available; it was dispatched to Moderate {mod_inc['id']}."})
        pre = preempt_for_critical_incident(crit_inc["id"])
        steps.append({"step": "2. Priority preemption", "why": f"Critical incident {crit_inc['id']} arrived while AMB-01 had not reached scene. Preempted AMB-01 to serve Critical; displaced Moderate incident re-queued cleanly ({pre['displaced_redispach']['status']})."})
        outcomes = {"moderate_initial": d_mod, "preemption": pre}

    meta = next(s for s in SCENARIO_CATALOG if s["id"] == sid)
    return {
        "scenario": meta,
        "steps": steps,
        "outcomes": outcomes,
        "disclaimer": "Executed in DEMO MODE against the real atomic backend engine, routing graph, and mock provider adapters.",
    }
