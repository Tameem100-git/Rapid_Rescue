"""SQLite database layer with WAL mode and BEGIN IMMEDIATE atomic transactions.

Provides zero-setup local persistence mirroring backend/schema_postgis.sql.
All demo records are flagged is_demo=1 so UI can clearly label demonstration data.
"""
from __future__ import annotations

import json
import sqlite3
import threading
import uuid
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from typing import Any, Iterator

from . import config
from .auth import hash_password

_write_lock = threading.RLock()


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def get_conn() -> sqlite3.Connection:
    conn = sqlite3.connect(str(config.SQLITE_PATH), timeout=10.0, isolation_level=None, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL;")
    conn.execute("PRAGMA foreign_keys=ON;")
    conn.execute("PRAGMA busy_timeout=5000;")
    return conn


@contextmanager
def atomic_tx() -> Iterator[sqlite3.Connection]:
    """Serializes critical dispatch/reservation mutations using BEGIN IMMEDIATE."""
    with _write_lock:
        conn = get_conn()
        try:
            conn.execute("BEGIN IMMEDIATE;")
            yield conn
            conn.execute("COMMIT;")
        except Exception:
            try:
                conn.execute("ROLLBACK;")
            except Exception:
                pass
            raise
        finally:
            conn.close()


def init_schema() -> None:
    conn = get_conn()
    try:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS users (
                id TEXT PRIMARY KEY,
                email TEXT UNIQUE NOT NULL,
                full_name TEXT NOT NULL,
                role TEXT NOT NULL,
                password_hash TEXT NOT NULL,
                org_id TEXT,
                active INTEGER NOT NULL DEFAULT 1,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS road_nodes (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                node_type TEXT NOT NULL,
                lat REAL NOT NULL,
                lng REAL NOT NULL
            );

            CREATE TABLE IF NOT EXISTS road_edges (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                from_node TEXT NOT NULL REFERENCES road_nodes(id),
                to_node TEXT NOT NULL REFERENCES road_nodes(id),
                road_name TEXT NOT NULL,
                distance_km REAL NOT NULL,
                base_speed_kmh REAL NOT NULL,
                traffic_factor REAL NOT NULL DEFAULT 1.0,
                is_closed INTEGER NOT NULL DEFAULT 0,
                closure_reason TEXT,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS ambulances (
                id TEXT PRIMARY KEY,
                callsign TEXT UNIQUE NOT NULL,
                operator_name TEXT NOT NULL,
                network_type TEXT NOT NULL DEFAULT 'primary',
                capability_tier TEXT NOT NULL,
                equipment_json TEXT NOT NULL,
                crew_json TEXT NOT NULL,
                patient_capacity INTEGER NOT NULL DEFAULT 1,
                status TEXT NOT NULL DEFAULT 'AVAILABLE',
                lat REAL NOT NULL,
                lng REAL NOT NULL,
                station_node_id TEXT NOT NULL,
                current_incident_id TEXT,
                last_ack_at TEXT,
                gps_updated_at TEXT NOT NULL,
                is_demo INTEGER NOT NULL DEFAULT 1
            );

            CREATE TABLE IF NOT EXISTS hospitals (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                level TEXT NOT NULL,
                lat REAL NOT NULL,
                lng REAL NOT NULL,
                node_id TEXT NOT NULL,
                ed_status TEXT NOT NULL DEFAULT 'OPEN',
                general_beds_total INTEGER NOT NULL,
                general_beds_avail INTEGER NOT NULL,
                icu_beds_total INTEGER NOT NULL,
                icu_beds_avail INTEGER NOT NULL,
                ventilators_avail INTEGER NOT NULL DEFAULT 0,
                specialists_json TEXT NOT NULL,
                equipment_json TEXT NOT NULL,
                ambulance_bays_avail INTEGER NOT NULL DEFAULT 2,
                operating_hours TEXT NOT NULL DEFAULT '24/7',
                verified INTEGER NOT NULL DEFAULT 1,
                verified_by TEXT,
                verified_at TEXT,
                availability_updated_at TEXT NOT NULL,
                is_demo INTEGER NOT NULL DEFAULT 1
            );

            CREATE TABLE IF NOT EXISTS incidents (
                id TEXT PRIMARY KEY,
                source_summary TEXT NOT NULL,
                lat REAL NOT NULL,
                lng REAL NOT NULL,
                address_label TEXT,
                nearest_node_id TEXT,
                severity TEXT NOT NULL,
                severity_auto TEXT NOT NULL,
                severity_override_by TEXT,
                confidence REAL NOT NULL,
                status TEXT NOT NULL,
                vehicles_involved INTEGER NOT NULL DEFAULT 1,
                possible_victims INTEGER NOT NULL DEFAULT 1,
                medical_requirements_json TEXT NOT NULL DEFAULT '[]',
                evidence_json TEXT NOT NULL DEFAULT '[]',
                missing_info_json TEXT NOT NULL DEFAULT '[]',
                triage_level INTEGER NOT NULL DEFAULT 4,
                triage_protocol TEXT NOT NULL DEFAULT 'START-Aligned Clinical Triage',
                assigned_ambulance_id TEXT,
                assigned_hospital_id TEXT,
                hospital_acceptance_status TEXT NOT NULL DEFAULT 'PENDING',
                stage1_route_json TEXT,
                stage2_route_json TEXT,
                decision_notes TEXT,
                connectivity_mode TEXT NOT NULL DEFAULT 'online',
                reporter_notes TEXT,
                created_at TEXT NOT NULL,
                verified_at TEXT,
                dispatched_at TEXT,
                resolved_at TEXT,
                is_demo INTEGER NOT NULL DEFAULT 1
            );

            CREATE TABLE IF NOT EXISTS dispatches (
                id TEXT PRIMARY KEY,
                incident_id TEXT NOT NULL REFERENCES incidents(id),
                ambulance_id TEXT NOT NULL REFERENCES ambulances(id),
                hospital_id TEXT,
                status TEXT NOT NULL,
                suitability_score REAL NOT NULL,
                reasoning_json TEXT NOT NULL,
                eta_scene_min REAL,
                eta_hospital_min REAL,
                ack_deadline_at TEXT,
                acknowledged_at TEXT,
                created_at TEXT NOT NULL
            );

            -- Enforce at DB level that one ambulance cannot hold 2 active dispatches
            CREATE UNIQUE INDEX IF NOT EXISTS idx_unique_active_amb_dispatch
                ON dispatches(ambulance_id)
                WHERE status IN ('RESERVED','DISPATCHED','ACKNOWLEDGED');

            CREATE TABLE IF NOT EXISTS notifications (
                id TEXT PRIMARY KEY,
                incident_id TEXT NOT NULL,
                recipient_type TEXT NOT NULL,
                recipient_target TEXT NOT NULL,
                channel TEXT NOT NULL,
                payload_json TEXT NOT NULL,
                status TEXT NOT NULL,
                attempts INTEGER NOT NULL DEFAULT 0,
                provider_name TEXT NOT NULL,
                provider_message_id TEXT,
                last_error TEXT,
                acknowledged_at TEXT,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS audit_logs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                event_type TEXT NOT NULL,
                actor_id TEXT,
                actor_role TEXT,
                entity_type TEXT NOT NULL,
                entity_id TEXT NOT NULL,
                summary TEXT NOT NULL,
                details_json TEXT NOT NULL DEFAULT '{}',
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS system_state (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS bystander_rate_limit (
                client_key TEXT NOT NULL,
                ts_epoch REAL NOT NULL
            );

            CREATE TABLE IF NOT EXISTS registered_cameras (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                camera_type TEXT NOT NULL DEFAULT 'cctv',
                node_id TEXT NOT NULL,
                lat REAL NOT NULL,
                lng REAL NOT NULL,
                stream_url TEXT,
                active INTEGER NOT NULL DEFAULT 1,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS emergency_profiles (
                id TEXT PRIMARY KEY,
                full_name TEXT NOT NULL,
                phone TEXT UNIQUE NOT NULL,
                vehicle_plate TEXT,
                blood_group TEXT,
                allergies TEXT,
                ice_contact_name TEXT NOT NULL,
                ice_contact_phone TEXT NOT NULL,
                ice_relation TEXT DEFAULT 'Family',
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS role_security_codes (
                role TEXT PRIMARY KEY,
                code_hash TEXT NOT NULL,
                label TEXT NOT NULL,
                updated_by TEXT,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS camera_feed_events (
                id TEXT PRIMARY KEY,
                device_id TEXT NOT NULL,
                node_id TEXT,
                lat REAL NOT NULL,
                lng REAL NOT NULL,
                confidence REAL NOT NULL,
                motion_delta REAL NOT NULL DEFAULT 0.0,
                engine TEXT NOT NULL,
                summary TEXT NOT NULL,
                incident_id TEXT,
                corroborated INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS team_access_requests (
                id TEXT PRIMARY KEY,
                email TEXT NOT NULL,
                full_name TEXT NOT NULL,
                requested_role TEXT NOT NULL,
                reason TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT 'PENDING',
                approval_token TEXT UNIQUE NOT NULL,
                email_delivery TEXT NOT NULL DEFAULT 'mock_copyable_link',
                approved_by TEXT,
                decided_at TEXT,
                created_at TEXT NOT NULL
            );
            """
        )
        # Safe additive migrations for existing SQLite DBs
        _ensure_column(conn, "ambulances", "driver_name", "TEXT DEFAULT 'Unassigned Driver'")
        _ensure_column(conn, "ambulances", "driver_phone", "TEXT DEFAULT ''")
        _ensure_column(conn, "hospitals", "emergency_phone", "TEXT DEFAULT ''")
        _ensure_column(conn, "hospitals", "er_email", "TEXT DEFAULT ''")
        _ensure_column(conn, "incidents", "family_contact_status", "TEXT DEFAULT 'UNKNOWN_NO_NUMBER'")
        _ensure_column(conn, "incidents", "victim_name", "TEXT")
        _ensure_column(conn, "incidents", "family_phone", "TEXT")
    finally:
        conn.close()


def _ensure_column(conn: sqlite3.Connection, table: str, column: str, definition: str) -> None:
    cols = {r["name"] for r in conn.execute(f"PRAGMA table_info({table})").fetchall()}
    if column not in cols:
        conn.execute(f"ALTER TABLE {table} ADD COLUMN {column} {definition}")


def ensure_defaults_seeded() -> None:
    """Ensures security codes, cameras, and sample contacts exist even on upgraded DBs."""
    init_schema()
    now = utc_now_iso()
    with atomic_tx() as conn:
        import os
        default_codes = [
            ("admin", os.getenv("RR_ADMIN_CODE", "ADMIN-2026"), "Command Administrator Code"),
            ("ambulance_driver", os.getenv("RR_DRIVER_CODE", "DRIVER-108"), "Ambulance Driver Code"),
            ("hospital_admin", os.getenv("RR_HOSPITAL_CODE", "HOSP-ER-24"), "Hospital ER Portal Code"),
            ("police", os.getenv("RR_POLICE_CODE", "POLICE-100"), "Traffic Police Code"),
        ]
        for role, code, label in default_codes:
            exists = conn.execute("SELECT role FROM role_security_codes WHERE role=?", (role,)).fetchone()
            if not exists:
                conn.execute(
                    "INSERT INTO role_security_codes (role, code_hash, label, updated_by, updated_at) VALUES (?, ?, ?, 'system_init', ?)",
                    (role, hash_password(code), label, now),
                )

        if conn.execute("SELECT COUNT(*) c FROM registered_cameras").fetchone()["c"] == 0:
            cams = [
                ("CAM-MG-01", "MG Road Junction CCTV", "cctv", "N_MG", 12.9756, 77.6066, "", 1, now),
                ("CAM-RICH-02", "Richmond Circle CCTV", "cctv", "N_RICH", 12.9658, 77.5998, "", 1, now),
                ("CAM-TRI-03", "Trinity Circle CCTV", "cctv", "N_TRI", 12.9729, 77.6203, "", 1, now),
                ("CAM-MOBILE-01", "Field Mobile Unit 01", "mobile", "N_MG", 12.9756, 77.6066, "", 1, now),
                ("CAM-MOBILE-02", "Field Mobile Unit 02", "mobile", "N_MG", 12.9756, 77.6066, "", 1, now),
            ]
            conn.executemany(
                "INSERT INTO registered_cameras (id, name, camera_type, node_id, lat, lng, stream_url, active, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                cams,
            )

        # Backfill realistic placeholder contact numbers if empty (clearly demo editable)
        amb_contacts = {
            "AMB-01": ("Karthik M", "+91-90000-00101"),
            "AMB-02": ("Suresh R", "+91-90000-00102"),
            "AMB-03": ("Imran K", "+91-90000-00103"),
            "AMB-04": ("Deepak S", "+91-90000-00104"),
            "AMB-05": ("Manjunath V", "+91-90000-00105"),
            "AMB-MA1": ("Mutual-Aid Desk", "+91-90000-00199"),
        }
        for aid, (dname, dphone) in amb_contacts.items():
            conn.execute(
                "UPDATE ambulances SET driver_name=?, driver_phone=? WHERE id=? AND (driver_phone IS NULL OR driver_phone='')",
                (dname, dphone, aid),
            )
        hosp_contacts = {
            "HOSP-TRAUMA": ("+91-80-4000-1001", "er@centraltrauma.demo"),
            "HOSP-CITY": ("+91-80-4000-1002", "desk@citycare.demo"),
            "HOSP-VICT": ("+91-80-4000-1003", "casualty@metrogeneral.demo"),
            "HOSP-SOUTH": ("+91-80-4000-1004", "er@southsideneuro.demo"),
            "HOSP-EAST": ("+91-80-4000-1005", "er@eastsidemulti.demo"),
        }
        for hid, (ph, em) in hosp_contacts.items():
            conn.execute(
                "UPDATE hospitals SET emergency_phone=?, er_email=? WHERE id=? AND (emergency_phone IS NULL OR emergency_phone='')",
                (ph, em, hid),
            )


def log_audit(
    conn: sqlite3.Connection,
    event_type: str,
    entity_type: str,
    entity_id: str,
    summary: str,
    details: dict[str, Any] | None = None,
    actor_id: str | None = "system",
    actor_role: str | None = "system",
) -> None:
    conn.execute(
        """
        INSERT INTO audit_logs (event_type, actor_id, actor_role, entity_type, entity_id, summary, details_json, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (event_type, actor_id, actor_role, entity_type, entity_id, summary, json.dumps(details or {}), utc_now_iso()),
    )


def get_network_mode(conn: sqlite3.Connection | None = None) -> str:
    owns = conn is None
    c = conn or get_conn()
    try:
        row = c.execute("SELECT value FROM system_state WHERE key='network_mode'").fetchone()
        return row["value"] if row else "online"
    finally:
        if owns:
            c.close()


def set_network_mode(mode: str, actor_id: str = "system", actor_role: str = "admin") -> None:
    if mode not in {"online", "sms_only", "offline"}:
        raise ValueError("Invalid network mode")
    with atomic_tx() as conn:
        conn.execute(
            "INSERT INTO system_state(key, value, updated_at) VALUES('network_mode', ?, ?) "
            "ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at",
            (mode, utc_now_iso()),
        )
        log_audit(conn, "NETWORK_MODE_CHANGED", "system", "network", f"Network mode set to {mode}", {"mode": mode}, actor_id, actor_role)


def _seed_road_network(conn: sqlite3.Connection) -> None:
    now = utc_now_iso()
    # Demonstration road graph anchored to central Bengaluru coordinates (OSM-compatible)
    nodes = [
        ("N_MG", "MG Road Junction", "intersection", 12.9756, 77.6066),
        ("N_VID", "Vidhana Soudha Circle", "intersection", 12.9794, 77.5907),
        ("N_CUB", "Cubbon Park Gate", "intersection", 12.9742, 77.5960),
        ("N_COR", "Corporation Circle", "intersection", 12.9665, 77.5870),
        ("N_RICH", "Richmond Circle", "intersection", 12.9658, 77.5998),
        ("N_TRI", "Trinity Circle", "intersection", 12.9729, 77.6203),
        ("N_IND", "Indiranagar 100ft Rd", "intersection", 12.9784, 77.6408),
        ("N_DOM", "Domlur Flyover", "intersection", 12.9609, 77.6387),
        ("N_KOR", "Koramangala Sony Signal", "intersection", 12.9362, 77.6245),
        ("N_JAY", "Jayanagar 4th Block", "intersection", 12.9299, 77.5824),
        ("N_LAL", "Lalbagh Main Gate", "intersection", 12.9507, 77.5848),
        ("N_SHIV", "Shivajinagar Depot", "station", 12.9857, 77.6057),
        ("N_HEB", "Hebbal Approach", "intersection", 13.0055, 77.5920),
        ("N_MAJ", "Majestic Transit Hub", "station", 12.9776, 77.5713),
        ("N_MAL", "Malleswaram Circle", "intersection", 12.9965, 77.5713),
        ("N_H_TRAUMA", "Central Trauma Institute", "hospital", 12.9690, 77.6145),
        ("N_H_CITY", "City Care Clinic", "hospital", 12.9708, 77.6002),
        ("N_H_VICT", "Metropolitan General Hospital", "hospital", 12.9634, 77.5750),
        ("N_H_SOUTH", "Southside Neuro & Cardiac", "hospital", 12.9420, 77.6020),
        ("N_H_EAST", "Eastside Multi-Specialty", "hospital", 12.9688, 77.6455),
        ("N_ST_SOUTH", "South EMS Station", "station", 12.9390, 77.5900),
        ("N_ST_EAST", "Indiranagar EMS Post", "station", 12.9740, 77.6330),
        ("N_ST_NORTH", "North Mutual-Aid Base", "station", 13.0120, 77.6120),
        ("N_HOSUR", "Hosur Rd Expressway", "intersection", 12.9522, 77.6128),
    ]
    conn.executemany(
        "INSERT INTO road_nodes (id, name, node_type, lat, lng) VALUES (?, ?, ?, ?, ?)",
        nodes,
    )

    # Undirected edges inserted both directions. (from, to, road_name, distance_km, base_speed_kmh, traffic_factor)
    edges = [
        ("N_VID", "N_CUB", "Kasturba Rd", 0.9, 38, 1.15),
        ("N_CUB", "N_MG", "MG Road West", 1.3, 40, 1.25),
        ("N_MG", "N_TRI", "MG Road East", 1.6, 40, 1.35),
        ("N_TRI", "N_IND", "Old Madras Rd", 2.4, 48, 1.20),
        ("N_TRI", "N_DOM", "Intermediate Ring North", 2.5, 50, 1.10),
        ("N_IND", "N_H_EAST", "CMH Hospital Rd", 1.2, 36, 1.10),
        ("N_DOM", "N_H_EAST", "100ft Bypass", 1.3, 44, 1.05),
        ("N_IND", "N_ST_EAST", "Defence Colony Rd", 1.0, 40, 1.05),
        ("N_ST_EAST", "N_TRI", "Ulsoor Lake Rd", 1.5, 42, 1.15),
        ("N_ST_EAST", "N_DOM", "Domlur Link", 1.6, 44, 1.10),
        ("N_CUB", "N_RICH", "Vittal Mallya Rd", 1.1, 36, 1.20),
        ("N_CUB", "N_H_CITY", "St. Marks Rd", 0.7, 32, 1.15),
        ("N_H_CITY", "N_RICH", "Residency Rd", 0.6, 30, 1.30),
        ("N_H_CITY", "N_MG", "Brigade Rd", 0.9, 28, 1.45),
        ("N_RICH", "N_H_TRAUMA", "Richmond Flyover", 1.8, 52, 1.10),
        ("N_MG", "N_H_TRAUMA", "Dickenson Rd", 1.2, 36, 1.30),
        ("N_TRI", "N_H_TRAUMA", "Cambridge Rd", 1.0, 38, 1.15),
        ("N_H_TRAUMA", "N_HOSUR", "Langford Town Link", 2.0, 45, 1.10),
        ("N_RICH", "N_HOSUR", "Double Rd", 2.1, 46, 1.20),
        ("N_COR", "N_CUB", "Nrupathunga Rd", 1.4, 38, 1.20),
        ("N_COR", "N_RICH", "Mission Rd", 1.5, 36, 1.25),
        ("N_COR", "N_H_VICT", "KR Market Rd", 1.5, 32, 1.40),
        ("N_COR", "N_LAL", "JC Rd", 1.9, 38, 1.20),
        ("N_LAL", "N_H_VICT", "Chamarajpet Link", 1.8, 36, 1.25),
        ("N_LAL", "N_ST_SOUTH", "Ashoka Pillar Rd", 1.6, 40, 1.10),
        ("N_LAL", "N_JAY", "RV Rd", 2.4, 42, 1.15),
        ("N_JAY", "N_ST_SOUTH", "Jayanagar East End", 1.5, 42, 1.05),
        ("N_ST_SOUTH", "N_H_SOUTH", "Bannerghatta Link", 1.5, 44, 1.10),
        ("N_H_SOUTH", "N_HOSUR", "Dairy Circle Rd", 1.8, 48, 1.15),
        ("N_H_SOUTH", "N_KOR", "Outer South Ring", 2.7, 52, 1.10),
        ("N_HOSUR", "N_KOR", "Hosur Main Rd", 2.3, 50, 1.25),
        ("N_DOM", "N_KOR", "Inner Ring Rd", 3.2, 56, 1.15),
        ("N_SHIV", "N_MG", "Queens Rd", 1.3, 38, 1.20),
        ("N_SHIV", "N_VID", "Raj Bhavan Rd", 1.8, 42, 1.10),
        ("N_SHIV", "N_TRI", "Ulsoor Rd", 2.3, 44, 1.15),
        ("N_SHIV", "N_HEB", "Bellary Rd", 2.9, 58, 1.10),
        ("N_VID", "N_HEB", "Palace Rd", 3.1, 52, 1.15),
        ("N_HEB", "N_ST_NORTH", "Outer Ring North", 2.6, 62, 1.05),
        ("N_ST_NORTH", "N_IND", "Banaswadi Bypass", 4.6, 58, 1.10),
        ("N_VID", "N_MAJ", "Gandhinagar Rd", 2.2, 34, 1.40),
        ("N_MAJ", "N_H_VICT", "Mysore Rd Link", 1.8, 36, 1.30),
        ("N_MAJ", "N_MAL", "Platform Rd", 2.2, 42, 1.20),
        ("N_MAL", "N_HEB", "Sankey Rd", 2.7, 50, 1.15),
        ("N_COR", "N_MAJ", "KG Rd", 2.1, 34, 1.35),
    ]
    rows = []
    for a, b, name, dist, speed, tf in edges:
        rows.append((a, b, name, dist, speed, tf, 0, None, now))
        rows.append((b, a, name, dist, speed, tf, 0, None, now))
    conn.executemany(
        """
        INSERT INTO road_edges (from_node, to_node, road_name, distance_km, base_speed_kmh, traffic_factor, is_closed, closure_reason, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        rows,
    )


def seed_database(reset: bool = False) -> None:
    init_schema()
    with atomic_tx() as conn:
        if reset:
            for tbl in (
                "dispatches",
                "notifications",
                "incidents",
                "ambulances",
                "hospitals",
                "road_edges",
                "road_nodes",
                "audit_logs",
                "system_state",
                "bystander_rate_limit",
            ):
                conn.execute(f"DELETE FROM {tbl};")
        else:
            existing = conn.execute("SELECT COUNT(*) AS c FROM hospitals").fetchone()["c"]
            if existing > 0:
                return

        now = utc_now_iso()
        fresh_ts = (datetime.now(timezone.utc) - timedelta(minutes=3)).isoformat()

        # Users (demo accounts clearly documented in AuthModal & README)
        demo_users = [
            ("u-admin", "admin@rapidrescue.demo", "Command Admin", "admin", "RapidAdmin!2026", "CENTRAL"),
            ("u-disp", "dispatcher@rapidrescue.demo", "Asha Nair (Dispatcher)", "dispatcher", "Dispatch!2026", "CENTRAL"),
            ("u-hosp", "hospital@rapidrescue.demo", "Dr. Rao (Trauma Admin)", "hospital_admin", "Hospital!2026", "HOSP-TRAUMA"),
            ("u-amb-op", "operator@rapidrescue.demo", "Fleet Supervisor", "ambulance_operator", "Fleet!2026", "EMS-PRIMARY"),
            ("u-amb-drv", "driver@rapidrescue.demo", "Karthik M (AMB-01)", "ambulance_driver", "Driver!2026", "AMB-01"),
            ("u-police", "police@rapidrescue.demo", "Inspector Vikram", "police", "Traffic!2026", "TRAFFIC-BLR"),
            ("u-family", "family@rapidrescue.demo", "Registered Family Contact", "family", "Family!2026", None),
        ]
        for uid, email, name, role, pw, org in demo_users:
            conn.execute(
                "INSERT OR IGNORE INTO users (id, email, full_name, role, password_hash, org_id, active, created_at) "
                "VALUES (?, ?, ?, ?, ?, ?, 1, ?)",
                (uid, email, name, role, hash_password(pw), org, now),
            )

        _seed_road_network(conn)

        # Hospitals (diverse capabilities — no revenue/commission fields!)
        hospitals = [
            (
                "HOSP-TRAUMA",
                "Central Trauma Institute",
                "Level 1 Trauma Center",
                12.9690,
                77.6145,
                "N_H_TRAUMA",
                "OPEN",
                45,
                14,
                18,
                6,
                5,
                ["trauma_surgeon", "neurosurgeon", "anesthesiologist", "emergency_physician", "orthopedic"],
                ["icu", "trauma_bay", "ct_scanner", "ventilator", "blood_bank", "ot_emergency"],
                4,
                "24/7",
                1,
                "Regional Health Registry (DEMO)",
                fresh_ts,
                fresh_ts,
                1,
            ),
            (
                "HOSP-CITY",
                "City Care Urgent Clinic",
                "Primary Urgent Care",
                12.9708,
                77.6002,
                "N_H_CITY",
                "OPEN",
                18,
                8,
                0,
                0,
                0,
                ["general_physician", "emergency_physician"],
                ["first_aid", "xray", "defibrillator", "minor_ot"],
                1,
                "24/7",
                1,
                "Regional Health Registry (DEMO)",
                fresh_ts,
                fresh_ts,
                1,
            ),
            (
                "HOSP-VICT",
                "Metropolitan General Hospital",
                "Level 2 Emergency Center",
                12.9634,
                77.5750,
                "N_H_VICT",
                "OPEN",
                80,
                22,
                16,
                3,
                3,
                ["emergency_physician", "orthopedic", "general_surgeon", "anesthesiologist"],
                ["icu", "trauma_bay", "ct_scanner", "ventilator", "blood_bank", "burn_unit"],
                3,
                "24/7",
                1,
                "Regional Health Registry (DEMO)",
                fresh_ts,
                fresh_ts,
                1,
            ),
            (
                "HOSP-SOUTH",
                "Southside Neuro & Cardiac Hospital",
                "Specialty Tertiary Center",
                12.9420,
                77.6020,
                "N_H_SOUTH",
                "OPEN",
                50,
                11,
                22,
                5,
                6,
                ["neurosurgeon", "cardiologist", "emergency_physician", "anesthesiologist"],
                ["icu", "ct_scanner", "cath_lab", "ventilator", "mri", "blood_bank"],
                3,
                "24/7",
                1,
                "Regional Health Registry (DEMO)",
                fresh_ts,
                fresh_ts,
                1,
            ),
            (
                "HOSP-EAST",
                "Eastside Multi-Specialty Hospital",
                "Level 2 Emergency Center",
                12.9688,
                77.6455,
                "N_H_EAST",
                "OPEN",
                40,
                10,
                10,
                2,
                2,
                ["emergency_physician", "orthopedic", "cardiologist", "pediatrician"],
                ["icu", "ct_scanner", "ventilator", "blood_bank", "pediatric_er"],
                2,
                "24/7",
                1,
                "Regional Health Registry (DEMO)",
                fresh_ts,
                fresh_ts,
                1,
            ),
        ]
        conn.executemany(
            """
            INSERT INTO hospitals (
                id, name, level, lat, lng, node_id, ed_status,
                general_beds_total, general_beds_avail, icu_beds_total, icu_beds_avail,
                ventilators_avail, specialists_json, equipment_json, ambulance_bays_avail,
                operating_hours, verified, verified_by, verified_at, availability_updated_at, is_demo
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            [
                (
                    h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7], h[8], h[9], h[10], h[11],
                    json.dumps(h[12]), json.dumps(h[13]), h[14], h[15], h[16], h[17], h[18], h[19], h[20]
                )
                for h in hospitals
            ],
        )

        # Ambulances (no bidding / no commissions; capability-tiered)
        ambulances = [
            (
                "AMB-01", "RR-ALS-01", "Central EMS (Public)", "primary", "ICU",
                ["ventilator", "defibrillator", "trauma_kit", "oxygen", "cardiac_monitor", "spinal_board", "iv_infusion"],
                ["paramedic_als", "emt_basic", "icu_nurse"],
                2, "AVAILABLE", 12.9857, 77.6057, "N_SHIV", None, now, now, 1,
            ),
            (
                "AMB-02", "RR-TRM-02", "Central EMS (Public)", "primary", "TRAUMA",
                ["trauma_kit", "extrication_kit", "defibrillator", "ventilator", "oxygen", "blood_transfusion_cooler", "spinal_board"],
                ["trauma_paramedic", "paramedic_als", "emt_basic"],
                2, "AVAILABLE", 12.9740, 77.6330, "N_ST_EAST", None, now, now, 1,
            ),
            (
                "AMB-03", "RR-ALS-03", "Central EMS (Public)", "primary", "ALS",
                ["defibrillator", "trauma_kit", "oxygen", "cardiac_monitor", "iv_infusion", "spinal_board"],
                ["paramedic_als", "emt_basic"],
                1, "AVAILABLE", 12.9390, 77.5900, "N_ST_SOUTH", None, now, now, 1,
            ),
            (
                "AMB-04", "RR-BLS-04", "Metro Volunteer EMS", "primary", "BLS",
                ["first_aid", "oxygen", "spinal_board", "aed"],
                ["emt_basic"],
                1, "AVAILABLE", 12.9776, 77.5713, "N_MAJ", None, now, now, 1,
            ),
            (
                "AMB-05", "RR-BLS-05", "Metro Volunteer EMS", "primary", "BLS",
                ["first_aid", "oxygen", "spinal_board", "aed"],
                ["emt_basic"],
                1, "AVAILABLE", 12.9665, 77.5870, "N_COR", None, now, now, 1,
            ),
            (
                "AMB-MA1", "MUTUAL-AID-N1", "Regional Mutual-Aid Network", "mutual_aid", "ICU",
                ["ventilator", "defibrillator", "trauma_kit", "oxygen", "cardiac_monitor", "spinal_board"],
                ["paramedic_als", "icu_nurse"],
                2, "AVAILABLE", 13.0120, 77.6120, "N_ST_NORTH", None, now, now, 1,
            ),
        ]
        conn.executemany(
            """
            INSERT INTO ambulances (
                id, callsign, operator_name, network_type, capability_tier,
                equipment_json, crew_json, patient_capacity, status, lat, lng,
                station_node_id, current_incident_id, last_ack_at, gps_updated_at, is_demo
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            [
                (
                    a[0], a[1], a[2], a[3], a[4], json.dumps(a[5]), json.dumps(a[6]),
                    a[7], a[8], a[9], a[10], a[11], a[12], a[13], a[14], a[15]
                )
                for a in ambulances
            ],
        )

        conn.execute(
            "INSERT INTO system_state(key, value, updated_at) VALUES('network_mode', 'online', ?)",
            (now,),
        )
        log_audit(
            conn,
            "SYSTEM_SEEDED",
            "system",
            "db",
            "Initialized Rapid Rescue demonstration dataset (clearly labeled DEMO DATA)",
            {"hospitals": len(hospitals), "ambulances": len(ambulances), "reset": reset},
        )


def new_id(prefix: str) -> str:
    return f"{prefix}-{uuid.uuid4().hex[:8].upper()}"
