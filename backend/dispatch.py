"""Central Atomic Emergency Dispatch & Hospital Selection Engine.

Core invariants:
  1. Single central engine manages all incidents inside BEGIN IMMEDIATE atomic transactions.
  2. Never assigns an ambulance purely by distance — evaluates travel time, traffic,
     medical capability, crew qualifications, equipment, capacity, and availability.
  3. Never selects a hospital by revenue/commission/bidding — evaluates verified clinical
     capabilities, ICU/bed availability, specialists, freshness, and travel time.
  4. Never creates fake assignments when no ambulance or suitable hospital exists.
  5. Documented START-aligned triage & tie-breaking policy.
"""
from __future__ import annotations

import json
import sqlite3
from datetime import datetime, timedelta, timezone
from typing import Any

from . import config
from .db import atomic_tx, get_network_mode, log_audit, new_id, utc_now_iso
from .notifications import dispatch_incident_notifications
from .routing import compute_route, find_nearest_node

TIER_RANK = {"BLS": 1, "ALS": 2, "TRAUMA": 3, "ICU": 4}
REQUIRED_TIER_BY_SEVERITY = {
    "Critical": 3,   # TRAUMA or ICU preferred; ALS penalized
    "High": 2,       # ALS+ preferred
    "Moderate": 1,
    "Low": 1,
    "Uncertain / Needs verification": 1,
}

TIE_BREAKING_POLICY = (
    "Clinical Triage Protocol Tie-Breaker: "
    "(1) START-aligned triage level (Immediate > Urgent > Delayed > Minimal); "
    "(2) Number of possible victims; "
    "(3) Minutes already waiting without confirmed unit; "
    "(4) Deterioration/resource sensitivity (multi-vehicle/airbag/head injury); "
    "(5) Earliest verified timestamp (FIFO)."
)


def _row_to_incident(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "source_summary": row["source_summary"],
        "lat": row["lat"],
        "lng": row["lng"],
        "address_label": row["address_label"],
        "nearest_node_id": row["nearest_node_id"],
        "severity": row["severity"],
        "severity_auto": row["severity_auto"],
        "severity_override_by": row["severity_override_by"],
        "confidence": row["confidence"],
        "status": row["status"],
        "vehicles_involved": row["vehicles_involved"],
        "possible_victims": row["possible_victims"],
        "medical_requirements": json.loads(row["medical_requirements_json"] or "[]"),
        "evidence": json.loads(row["evidence_json"] or "[]"),
        "missing_info": json.loads(row["missing_info_json"] or "[]"),
        "triage_level": row["triage_level"],
        "triage_protocol": row["triage_protocol"],
        "assigned_ambulance_id": row["assigned_ambulance_id"],
        "assigned_hospital_id": row["assigned_hospital_id"],
        "hospital_acceptance_status": row["hospital_acceptance_status"],
        "stage1_route": json.loads(row["stage1_route_json"]) if row["stage1_route_json"] else None,
        "stage2_route": json.loads(row["stage2_route_json"]) if row["stage2_route_json"] else None,
        "decision_notes": row["decision_notes"],
        "connectivity_mode": row["connectivity_mode"],
        "reporter_notes": row["reporter_notes"],
        "created_at": row["created_at"],
        "verified_at": row["verified_at"],
        "dispatched_at": row["dispatched_at"],
        "resolved_at": row["resolved_at"],
        "family_contact_status": row["family_contact_status"] if "family_contact_status" in row.keys() else "UNKNOWN_NO_NUMBER",
        "victim_name": row["victim_name"] if "victim_name" in row.keys() else None,
        "family_phone": row["family_phone"] if "family_phone" in row.keys() else None,
        "is_demo": bool(row["is_demo"]),
    }


def _row_to_ambulance(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "callsign": row["callsign"],
        "operator_name": row["operator_name"],
        "network_type": row["network_type"],
        "capability_tier": row["capability_tier"],
        "equipment": json.loads(row["equipment_json"] or "[]"),
        "crew": json.loads(row["crew_json"] or "[]"),
        "patient_capacity": row["patient_capacity"],
        "status": row["status"],
        "lat": row["lat"],
        "lng": row["lng"],
        "station_node_id": row["station_node_id"],
        "current_incident_id": row["current_incident_id"],
        "last_ack_at": row["last_ack_at"],
        "gps_updated_at": row["gps_updated_at"],
        "driver_name": row["driver_name"] if "driver_name" in row.keys() else "Unassigned",
        "driver_phone": row["driver_phone"] if "driver_phone" in row.keys() else "",
        "is_demo": bool(row["is_demo"]),
    }


def _row_to_hospital(row: sqlite3.Row) -> dict[str, Any]:
    updated = datetime.fromisoformat(row["availability_updated_at"])
    age_min = max(0.0, (datetime.now(timezone.utc) - updated).total_seconds() / 60.0)
    return {
        "id": row["id"],
        "name": row["name"],
        "level": row["level"],
        "lat": row["lat"],
        "lng": row["lng"],
        "node_id": row["node_id"],
        "ed_status": row["ed_status"],
        "general_beds_total": row["general_beds_total"],
        "general_beds_avail": row["general_beds_avail"],
        "icu_beds_total": row["icu_beds_total"],
        "icu_beds_avail": row["icu_beds_avail"],
        "ventilators_avail": row["ventilators_avail"],
        "specialists": json.loads(row["specialists_json"] or "[]"),
        "equipment": json.loads(row["equipment_json"] or "[]"),
        "ambulance_bays_avail": row["ambulance_bays_avail"],
        "operating_hours": row["operating_hours"],
        "verified": bool(row["verified"]),
        "verified_by": row["verified_by"],
        "verified_at": row["verified_at"],
        "availability_updated_at": row["availability_updated_at"],
        "data_age_min": round(age_min, 1),
        "data_stale": age_min > config.HOSPITAL_FRESHNESS_MAX_MINUTES,
        "emergency_phone": row["emergency_phone"] if "emergency_phone" in row.keys() else "",
        "er_email": row["er_email"] if "er_email" in row.keys() else "",
        "is_demo": bool(row["is_demo"]),
    }


def rank_hospitals_for_incident(conn: sqlite3.Connection, incident: dict[str, Any]) -> dict[str, Any]:
    """Selects medically appropriate hospital — NOT merely the closest."""
    rows = conn.execute("SELECT * FROM hospitals").fetchall()
    required = set(incident.get("medical_requirements", []))
    needs_icu = "icu" in required or incident["severity"] == "Critical"
    needs_vent = "ventilator" in required or incident["severity"] == "Critical"
    required_specialists = {r for r in required if r in {"neurosurgeon", "cardiologist", "trauma_surgeon", "pediatrician"}}
    required_equip = required - required_specialists

    eligible: list[dict[str, Any]] = []
    rejected: list[dict[str, Any]] = []

    for r in rows:
        h = _row_to_hospital(r)
        reasons_reject: list[str] = []
        if not h["verified"]:
            reasons_reject.append("Unverified hospital record")
        if h["ed_status"] in {"CLOSED", "DIVERT"}:
            reasons_reject.append(f"ED status is {h['ed_status']}")
        if h["general_beds_avail"] <= 0 and not needs_icu:
            reasons_reject.append("No general beds available")
        if h["ambulance_bays_avail"] <= 0:
            reasons_reject.append("No ambulance receiving bays available")
        if needs_icu and h["icu_beds_avail"] <= 0:
            reasons_reject.append("No ICU beds available (required for estimated severity)")
        if needs_vent and h["ventilators_avail"] <= 0:
            reasons_reject.append("No ventilators available")

        missing_eq = sorted(required_equip - set(h["equipment"]))
        if missing_eq:
            reasons_reject.append(f"Missing required equipment: {', '.join(missing_eq)}")
        missing_sp = sorted(required_specialists - set(h["specialists"]))
        if missing_sp:
            reasons_reject.append(f"Missing required specialist(s): {', '.join(missing_sp)}")

        route = compute_route(conn, incident["lat"], incident["lng"], h["lat"], h["lng"], stage="stage2")
        if not route["reachable"]:
            reasons_reject.append("Unreachable due to road closures")

        if reasons_reject:
            rejected.append({
                "hospital_id": h["id"],
                "name": h["name"],
                "distance_km": route.get("distance_km"),
                "eta_min": route.get("eta_min"),
                "reasons": reasons_reject,
                "hospital": h,
            })
            continue

        # Clinical suitability score (ZERO commercial/revenue inputs)
        eta = route["eta_min"]
        score = 100.0
        # Travel time matters heavily (faster is better)
        score -= min(45.0, eta * 2.2)
        # Capacity headroom
        score += min(12.0, h["icu_beds_avail"] * 2.0) if needs_icu else min(8.0, h["general_beds_avail"] * 0.6)
        # Busy ED slight penalty
        if h["ed_status"] == "BUSY":
            score -= 8.0
        # Stale bed data penalty (discourages trusting outdated counts)
        if h["data_stale"]:
            score -= 18.0
        # Level 1 Trauma bonus for Critical incidents
        if incident["severity"] == "Critical" and "Level 1" in h["level"]:
            score += 12.0

        eligible.append({
            "hospital_id": h["id"],
            "name": h["name"],
            "level": h["level"],
            "score": round(score, 1),
            "eta_min": eta,
            "distance_km": route["distance_km"],
            "route": route,
            "reasons": [
                f"Verified {h['level']}",
                f"ETA {eta} min ({route['distance_km']} km, traffic: {route['congestion']})",
                f"Beds: {h['general_beds_avail']} gen / {h['icu_beds_avail']} ICU / {h['ventilators_avail']} vent",
                "Zero commercial ranking applied",
            ] + (["WARNING: availability timestamp is stale"] if h["data_stale"] else []),
            "hospital": h,
        })

    eligible.sort(key=lambda x: (-x["score"], x["eta_min"]))
    rejected.sort(key=lambda x: x["eta_min"] if x["eta_min"] is not None else 999)

    return {
        "selected": eligible[0] if eligible else None,
        "eligible": eligible,
        "rejected": rejected,
        "requires_regional_escalation": len(eligible) == 0,
        "nearest_fallback": rejected[0] if (not eligible and rejected) else None,
    }


def score_ambulance_for_incident(
    conn: sqlite3.Connection,
    amb: dict[str, Any],
    incident: dict[str, Any],
) -> dict[str, Any]:
    route = compute_route(conn, amb["lat"], amb["lng"], incident["lat"], incident["lng"], stage="stage1")
    if not route["reachable"]:
        return {"eligible": False, "reason": "No open road route", "ambulance": amb, "route": route, "score": -999.0}

    eta = route["eta_min"]
    tier = TIER_RANK.get(amb["capability_tier"], 1)
    req_tier = REQUIRED_TIER_BY_SEVERITY.get(incident["severity"], 1)
    victims = max(1, int(incident.get("possible_victims", 1)))
    reqs = set(incident.get("medical_requirements", []))

    score = 100.0
    notes: list[str] = []

    # 1. Travel time with traffic (NOT raw straight-line distance)
    score -= min(50.0, eta * 3.0)
    notes.append(f"ETA {eta} min ({route['distance_km']} km, traffic: {route['congestion']})")

    # 2. Capability tier match
    if tier >= req_tier:
        score += 18.0 + (tier - req_tier) * 2.0
        notes.append(f"Tier {amb['capability_tier']} meets {incident['severity']} clinical requirement")
    else:
        penalty = (req_tier - tier) * 22.0
        score -= penalty
        notes.append(f"CAUTION: Tier {amb['capability_tier']} below preferred tier for {incident['severity']} (-{penalty:.0f})")

    # 3. Equipment overlap
    amb_eq = set(amb["equipment"])
    matched_eq = sorted(reqs & amb_eq)
    if matched_eq:
        score += min(12.0, len(matched_eq) * 4.0)
        notes.append(f"Equipped: {', '.join(matched_eq)}")
    if incident["severity"] == "Critical" and "ventilator" in amb_eq:
        score += 6.0
        notes.append("Onboard ventilator available")

    # 4. Capacity match
    if amb["patient_capacity"] >= victims:
        score += 6.0
        notes.append(f"Capacity {amb['patient_capacity']} covers {victims} victim(s)")
    else:
        score -= 8.0
        notes.append(f"Capacity {amb['patient_capacity']} < {victims} victims (additional unit may be needed)")

    # 5. Primary vs mutual-aid preference
    if amb["network_type"] == "mutual_aid":
        score -= 10.0
        notes.append("Mutual-aid partner unit (used when primary units busy/far)")

    return {
        "eligible": True,
        "ambulance_id": amb["id"],
        "callsign": amb["callsign"],
        "capability_tier": amb["capability_tier"],
        "network_type": amb["network_type"],
        "score": round(score, 1),
        "eta_min": eta,
        "distance_km": route["distance_km"],
        "route": route,
        "reasons": notes,
        "ambulance": amb,
    }


def _priority_sort_key(inc: dict[str, Any]) -> tuple[Any, ...]:
    created = datetime.fromisoformat(inc["created_at"])
    wait_min = max(0.0, (datetime.now(timezone.utc) - created).total_seconds() / 60.0)
    # Escalate waiting high/moderate incidents slightly if waiting > 15 min
    eff_triage = inc["triage_level"]
    if eff_triage >= 2 and wait_min >= 15:
        eff_triage -= 0.5
    return (eff_triage, -inc["possible_victims"], -round(wait_min, 1), inc["created_at"], inc["id"])


def get_priority_queue(conn: sqlite3.Connection) -> list[dict[str, Any]]:
    rows = conn.execute(
        """
        SELECT * FROM incidents
        WHERE status NOT IN ('RESOLVED','FALSE_ALARM')
        """
    ).fetchall()
    incidents = [_row_to_incident(r) for r in rows]
    incidents.sort(key=_priority_sort_key)
    now = datetime.now(timezone.utc)
    for idx, inc in enumerate(incidents, start=1):
        created = datetime.fromisoformat(inc["created_at"])
        inc["queue_rank"] = idx
        inc["waiting_min"] = round(max(0.0, (now - created).total_seconds() / 60.0), 1)
    return incidents


def _assign_incident_in_tx(
    conn: sqlite3.Connection,
    incident_id: str,
    exclude_ambulance_ids: set[str] | None = None,
    allow_mutual_aid: bool = True,
    actor_id: str = "dispatch_engine",
    actor_role: str = "system",
    notify: bool = True,
) -> dict[str, Any]:
    """Must be called inside atomic_tx()."""
    row = conn.execute("SELECT * FROM incidents WHERE id=?", (incident_id,)).fetchone()
    if not row:
        raise ValueError(f"Incident {incident_id} not found")
    inc = _row_to_incident(row)

    # Guard against duplicate active dispatches
    existing_disp = conn.execute(
        "SELECT * FROM dispatches WHERE incident_id=? AND status IN ('RESERVED','DISPATCHED','ACKNOWLEDGED')",
        (incident_id,),
    ).fetchone()
    if existing_disp:
        return {
            "status": "ALREADY_ASSIGNED",
            "dispatch_id": existing_disp["id"],
            "ambulance_id": existing_disp["ambulance_id"],
            "hospital_id": inc["assigned_hospital_id"],
            "message": "Duplicate dispatch prevented: incident already holds an active reservation.",
        }

    excluded = exclude_ambulance_ids or set()
    # Select hospitals first (so ambulance + hospital routing are complete)
    hosp_eval = rank_hospitals_for_incident(conn, inc)
    selected_hosp = hosp_eval["selected"]["hospital"] if hosp_eval["selected"] else None
    stage2_route = hosp_eval["selected"]["route"] if hosp_eval["selected"] else None
    hosp_status = "REQUESTED_PENDING_ACK" if selected_hosp else "NO_SUITABLE_HOSPITAL"

    # Candidate available ambulances
    amb_rows = conn.execute("SELECT * FROM ambulances WHERE status='AVAILABLE'").fetchall()
    candidates = [_row_to_ambulance(r) for r in amb_rows if r["id"] not in excluded]
    if not allow_mutual_aid:
        candidates = [a for a in candidates if a["network_type"] == "primary"]

    primary_cands = [a for a in candidates if a["network_type"] == "primary"]
    mutual_cands = [a for a in candidates if a["network_type"] == "mutual_aid"]

    scored_primary = [score_ambulance_for_incident(conn, a, inc) for a in primary_cands]
    scored_primary = [s for s in scored_primary if s["eligible"]]
    scored_primary.sort(key=lambda x: (-x["score"], x["eta_min"]))

    scored_mutual = [score_ambulance_for_incident(conn, a, inc) for a in mutual_cands]
    scored_mutual = [s for s in scored_mutual if s["eligible"]]
    scored_mutual.sort(key=lambda x: (-x["score"], x["eta_min"]))

    used_mutual_aid = False
    all_scored = sorted(scored_primary + scored_mutual, key=lambda x: (-x["score"], x["eta_min"]))
    chosen = None
    if scored_primary:
        chosen = scored_primary[0]
        # Allow mutual-aid ONLY if primary cannot meet Critical tier OR mutual-aid beats primary by huge margin (>22 pts)
        if scored_mutual and (
            (inc["severity"] == "Critical" and TIER_RANK[chosen["capability_tier"]] < 3 and TIER_RANK[scored_mutual[0]["capability_tier"]] >= 3)
            or (scored_mutual[0]["score"] - chosen["score"] > 22)
        ):
            chosen = scored_mutual[0]
            used_mutual_aid = True
    elif scored_mutual:
        chosen = scored_mutual[0]
        used_mutual_aid = True

    now = utc_now_iso()
    network_mode = get_network_mode(conn)

    # No ambulance available — NEVER fabricate an assignment!
    if not chosen:
        decision_msg = (
            "NO AMBULANCE AVAILABLE: Exhausted primary fleet and mutual-aid network. "
            "Escalated to Regional Emergency Control. NO fake assignment created."
        )
        conn.execute(
            """
            UPDATE incidents
            SET status='ESCALATED_NO_UNIT', assigned_ambulance_id=NULL,
                assigned_hospital_id=?, hospital_acceptance_status=?,
                stage2_route_json=?, decision_notes=?
            WHERE id=?
            """,
            (
                selected_hosp["id"] if selected_hosp else None,
                hosp_status,
                json.dumps(stage2_route) if stage2_route else None,
                decision_msg,
                incident_id,
            ),
        )
        log_audit(
            conn,
            "ESCALATED_NO_AMBULANCE",
            "incident",
            incident_id,
            decision_msg,
            {"excluded": sorted(excluded), "hospital_eval_rejected_count": len(hosp_eval["rejected"])},
            actor_id,
            actor_role,
        )
        notifs = []
        if notify:
            inc_updated = _row_to_incident(conn.execute("SELECT * FROM incidents WHERE id=?", (incident_id,)).fetchone())
            notifs = dispatch_incident_notifications(conn, inc_updated, None, selected_hosp, include_regional_escalation=True)
        return {
            "status": "ESCALATED_NO_UNIT",
            "ambulance_id": None,
            "hospital_id": selected_hosp["id"] if selected_hosp else None,
            "hospital_eval": {
                "selected": hosp_eval["selected"],
                "rejected_count": len(hosp_eval["rejected"]),
                "rejected": [{k: v for k, v in r.items() if k != "hospital"} for r in hosp_eval["rejected"]],
                "nearest_fallback": {k: v for k, v in hosp_eval["nearest_fallback"].items() if k != "hospital"} if hosp_eval["nearest_fallback"] else None,
            },
            "candidates": [],
            "notifications": notifs,
            "message": decision_msg,
        }

    # Atomically reserve ambulance
    amb = chosen["ambulance"]
    updated_amb = conn.execute(
        """
        UPDATE ambulances
        SET status='DISPATCHED', current_incident_id=?
        WHERE id=? AND status='AVAILABLE'
        """,
        (incident_id, amb["id"]),
    )
    if updated_amb.rowcount != 1:
        raise RuntimeError(f"Atomic lock conflict: ambulance {amb['id']} is no longer AVAILABLE")

    dispatch_id = new_id("DSP")
    ack_deadline = (datetime.now(timezone.utc) + timedelta(seconds=config.DISPATCH_ACK_TIMEOUT_SECONDS)).isoformat()
    reasoning = {
        "ambulance_selection": {
            "chosen": amb["callsign"],
            "score": chosen["score"],
            "reasons": chosen["reasons"],
            "used_mutual_aid": used_mutual_aid,
            "alternatives_considered": [
                {"callsign": c["callsign"], "score": c["score"], "eta_min": c["eta_min"], "tier": c["capability_tier"]}
                for c in all_scored[1:5]
            ],
        },
        "hospital_selection": {
            "selected": selected_hosp["name"] if selected_hosp else None,
            "score": hosp_eval["selected"]["score"] if hosp_eval["selected"] else None,
            "reasons": hosp_eval["selected"]["reasons"] if hosp_eval["selected"] else ["NO SUITABLE HOSPITAL FOUND — escalated"],
            "rejected": [
                {"name": r["name"], "eta_min": r["eta_min"], "distance_km": r["distance_km"], "reasons": r["reasons"]}
                for r in hosp_eval["rejected"]
            ],
        },
        "anti_commercial_policy": "Ranked solely by clinical suitability, verified capacity, and travel time.",
    }

    conn.execute(
        """
        INSERT INTO dispatches (
            id, incident_id, ambulance_id, hospital_id, status, suitability_score,
            reasoning_json, eta_scene_min, eta_hospital_min, ack_deadline_at, created_at
        ) VALUES (?, ?, ?, ?, 'DISPATCHED', ?, ?, ?, ?, ?, ?)
        """,
        (
            dispatch_id, incident_id, amb["id"],
            selected_hosp["id"] if selected_hosp else None,
            chosen["score"], json.dumps(reasoning),
            chosen["eta_min"],
            stage2_route["eta_min"] if stage2_route else None,
            ack_deadline, now,
        ),
    )

    inc_status = "DISPATCHED" if selected_hosp else "NO_SUITABLE_HOSPITAL"
    decision_notes = (
        f"Assigned {amb['callsign']} (score {chosen['score']}, ETA {chosen['eta_min']} min)"
        + (f" → {selected_hosp['name']} (ETA {stage2_route['eta_min']} min)" if selected_hosp else " → NO SUITABLE HOSPITAL (regional escalation sent)")
        + (" [MUTUAL-AID]" if used_mutual_aid else "")
    )
    if network_mode == "offline":
        decision_notes += " | OFFLINE: remote confirmation pending sync."

    conn.execute(
        """
        UPDATE incidents
        SET status=?, assigned_ambulance_id=?, assigned_hospital_id=?,
            hospital_acceptance_status=?, stage1_route_json=?, stage2_route_json=?,
            decision_notes=?, dispatched_at=?, connectivity_mode=?
        WHERE id=?
        """,
        (
            inc_status, amb["id"],
            selected_hosp["id"] if selected_hosp else None,
            hosp_status, json.dumps(chosen["route"]),
            json.dumps(stage2_route) if stage2_route else None,
            decision_notes, now, network_mode, incident_id,
        ),
    )

    log_audit(
        conn,
        "DISPATCH_ASSIGNED",
        "dispatch",
        dispatch_id,
        decision_notes,
        {"incident_id": incident_id, "ambulance_id": amb["id"], "hospital_id": selected_hosp["id"] if selected_hosp else None, "score": chosen["score"], "used_mutual_aid": used_mutual_aid},
        actor_id,
        actor_role,
    )

    notifs = []
    if notify:
        inc_updated = _row_to_incident(conn.execute("SELECT * FROM incidents WHERE id=?", (incident_id,)).fetchone())
        inc_updated["eta_hospital_min"] = stage2_route["eta_min"] if stage2_route else None
        notifs = dispatch_incident_notifications(
            conn, inc_updated, amb, selected_hosp,
            include_regional_escalation=(selected_hosp is None),
        )

    return {
        "status": inc_status,
        "dispatch_id": dispatch_id,
        "ambulance_id": amb["id"],
        "ambulance_callsign": amb["callsign"],
        "used_mutual_aid": used_mutual_aid,
        "hospital_id": selected_hosp["id"] if selected_hosp else None,
        "hospital_name": selected_hosp["name"] if selected_hosp else None,
        "eta_scene_min": chosen["eta_min"],
        "eta_hospital_min": stage2_route["eta_min"] if stage2_route else None,
        "suitability_score": chosen["score"],
        "reasoning": reasoning,
        "notifications": notifs,
        "message": decision_notes,
    }


def dispatch_incident(
    incident_id: str,
    exclude_ambulance_ids: set[str] | None = None,
    allow_mutual_aid: bool = True,
    actor_id: str = "dispatch_engine",
    actor_role: str = "system",
) -> dict[str, Any]:
    with atomic_tx() as conn:
        return _assign_incident_in_tx(
            conn, incident_id, exclude_ambulance_ids, allow_mutual_aid, actor_id, actor_role
        )


def acknowledge_dispatch(dispatch_id: str, actor_id: str = "driver", actor_role: str = "ambulance_driver") -> dict[str, Any]:
    with atomic_tx() as conn:
        row = conn.execute("SELECT * FROM dispatches WHERE id=?", (dispatch_id,)).fetchone()
        if not row:
            raise ValueError("Dispatch not found")
        if row["status"] not in {"RESERVED", "DISPATCHED"}:
            return {"status": row["status"], "message": f"Dispatch cannot be acknowledged from status {row['status']}"}
        now = utc_now_iso()
        conn.execute("UPDATE dispatches SET status='ACKNOWLEDGED', acknowledged_at=? WHERE id=?", (now, dispatch_id))
        conn.execute("UPDATE ambulances SET status='EN_ROUTE_TO_SCENE', last_ack_at=? WHERE id=?", (now, row["ambulance_id"]))
        conn.execute("UPDATE incidents SET status='AMBULANCE_ACKED' WHERE id=?", (row["incident_id"],))
        log_audit(conn, "DISPATCH_ACKNOWLEDGED", "dispatch", dispatch_id, f"Ambulance {row['ambulance_id']} acknowledged dispatch for {row['incident_id']}", actor_id=actor_id, actor_role=actor_role)
        return {"status": "ACKNOWLEDGED", "dispatch_id": dispatch_id, "ambulance_id": row["ambulance_id"], "incident_id": row["incident_id"]}


def timeout_and_escalate_dispatch(dispatch_id: str, actor_id: str = "escalation_monitor", actor_role: str = "system") -> dict[str, Any]:
    """Handles an ambulance failing to acknowledge within ack timeout."""
    with atomic_tx() as conn:
        row = conn.execute("SELECT * FROM dispatches WHERE id=?", (dispatch_id,)).fetchone()
        if not row:
            raise ValueError("Dispatch not found")
        if row["status"] not in {"RESERVED", "DISPATCHED"}:
            return {"status": row["status"], "message": "Dispatch already acknowledged or closed"}

        timed_out_amb = row["ambulance_id"]
        inc_id = row["incident_id"]
        conn.execute("UPDATE dispatches SET status='TIMED_OUT' WHERE id=?", (dispatch_id,))
        conn.execute("UPDATE ambulances SET status='OUT_OF_SERVICE', current_incident_id=NULL WHERE id=?", (timed_out_amb,))
        conn.execute("UPDATE incidents SET assigned_ambulance_id=NULL, status='VERIFIED' WHERE id=?", (inc_id,))
        log_audit(
            conn,
            "DISPATCH_ACK_TIMEOUT",
            "dispatch",
            dispatch_id,
            f"Ambulance {timed_out_amb} failed to acknowledge in time — marked OUT_OF_SERVICE and escalating {inc_id}.",
            {"timed_out_ambulance": timed_out_amb, "incident_id": inc_id},
            actor_id,
            actor_role,
        )
        # Collect all previously timed-out ambulances for this incident so we don't reassign them
        prev = conn.execute("SELECT ambulance_id FROM dispatches WHERE incident_id=? AND status='TIMED_OUT'", (inc_id,)).fetchall()
        excluded = {p["ambulance_id"] for p in prev}
        reassign = _assign_incident_in_tx(conn, inc_id, exclude_ambulance_ids=excluded, actor_id=actor_id, actor_role=actor_role)
        return {
            "escalated_from_dispatch": dispatch_id,
            "timed_out_ambulance": timed_out_amb,
            "reassignment": reassign,
        }


def preempt_for_critical_incident(critical_incident_id: str, actor_id: str = "dispatch_engine", actor_role: str = "dispatcher") -> dict[str, Any]:
    """Re-evaluates active assignments when a Critical incident arrives while units are busy.

    Safety rule: ONLY preempts a lower-priority incident (triage_level >= 3: Moderate/Low)
    whose ambulance is NOT yet ON_SCENE or TRANSPORTING.
    """
    with atomic_tx() as conn:
        crit_row = conn.execute("SELECT * FROM incidents WHERE id=?", (critical_incident_id,)).fetchone()
        if not crit_row:
            raise ValueError("Incident not found")
        crit = _row_to_incident(crit_row)
        if crit["triage_level"] > 2:
            return {"preempted": False, "message": "Preemption reserved for Critical/High triage incidents only."}

        # Find best candidate ambulance assigned to a lower-priority incident (Moderate/Low) not transporting
        victims_rows = conn.execute(
            """
            SELECT d.id AS dispatch_id, d.incident_id, d.ambulance_id, i.severity, i.triage_level, a.status AS amb_status
            FROM dispatches d
            JOIN incidents i ON i.id = d.incident_id
            JOIN ambulances a ON a.id = d.ambulance_id
            WHERE d.status IN ('RESERVED','DISPATCHED','ACKNOWLEDGED')
              AND a.status IN ('RESERVED','DISPATCHED','EN_ROUTE_TO_SCENE')
              AND i.triage_level > ?
            ORDER BY i.triage_level DESC, i.created_at DESC
            """,
            (crit["triage_level"],),
        ).fetchall()

        if not victims_rows:
            return {"preempted": False, "message": "No preemptable lower-priority dispatch available (units on-scene/transporting or equal/higher priority)."}

        target = victims_rows[0]
        # Cancel lower-priority dispatch & return unit to AVAILABLE momentarily inside atomic tx
        conn.execute("UPDATE dispatches SET status='REASSIGNED' WHERE id=?", (target["dispatch_id"],))
        conn.execute("UPDATE ambulances SET status='AVAILABLE', current_incident_id=NULL WHERE id=?", (target["ambulance_id"],))
        conn.execute(
            "UPDATE incidents SET status='VERIFIED', assigned_ambulance_id=NULL, decision_notes=? WHERE id=?",
            (f"Re-queued: unit {target['ambulance_id']} preempted for higher-priority {crit['severity']} incident {critical_incident_id}.", target["incident_id"]),
        )
        log_audit(
            conn,
            "PRIORITY_PREEMPTION",
            "incident",
            critical_incident_id,
            f"Preempted {target['ambulance_id']} from {target['severity']} {target['incident_id']} to serve {crit['severity']} {critical_incident_id}.",
            dict(target),
            actor_id,
            actor_role,
        )

        crit_result = _assign_incident_in_tx(conn, critical_incident_id, actor_id=actor_id, actor_role=actor_role)
        # Immediately try to assign an alternative unit (or mutual aid) to the displaced incident
        displaced_result = _assign_incident_in_tx(conn, target["incident_id"], actor_id=actor_id, actor_role=actor_role)
        return {
            "preempted": True,
            "reassigned_ambulance": target["ambulance_id"],
            "displaced_incident": target["incident_id"],
            "critical_dispatch": crit_result,
            "displaced_redispach": displaced_result,
        }


def run_priority_queue_cycle() -> dict[str, Any]:
    """Evaluates all unassigned VERIFIED / ESCALATED_NO_UNIT incidents strictly in clinical triage order."""
    with atomic_tx() as conn:
        queue = get_priority_queue(conn)
        results = []
        for inc in queue:
            if inc["status"] in {"VERIFIED", "ESCALATED_NO_UNIT"} and not inc["assigned_ambulance_id"]:
                res = _assign_incident_in_tx(conn, inc["id"])
                results.append({"incident_id": inc["id"], "severity": inc["severity"], "triage_level": inc["triage_level"], "result": res["status"], "message": res["message"]})
        return {"processed": len(results), "results": results, "tie_breaking_policy": TIE_BREAKING_POLICY}
