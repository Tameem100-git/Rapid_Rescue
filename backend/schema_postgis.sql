-- RAPID RESCUE — Production PostgreSQL + PostGIS Schema Reference
-- Run on PostgreSQL 15+ with PostGIS 3.4+ enabled.
-- Local zero-setup runtime uses SQLite (backend/db.py) with identical entities
-- and BEGIN IMMEDIATE atomic locking.

CREATE EXTENSION IF NOT EXISTS postgis;
CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS users (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    email TEXT UNIQUE NOT NULL,
    full_name TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN (
        'admin','dispatcher','hospital_admin','ambulance_operator',
        'ambulance_driver','police','family','bystander'
    )),
    password_hash TEXT NOT NULL,
    org_id TEXT,
    active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS road_nodes (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    node_type TEXT NOT NULL,
    location GEOGRAPHY(POINT, 4326) NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_road_nodes_loc ON road_nodes USING GIST(location);

CREATE TABLE IF NOT EXISTS road_edges (
    id SERIAL PRIMARY KEY,
    from_node TEXT NOT NULL REFERENCES road_nodes(id),
    to_node TEXT NOT NULL REFERENCES road_nodes(id),
    road_name TEXT NOT NULL,
    distance_km DOUBLE PRECISION NOT NULL,
    base_speed_kmh DOUBLE PRECISION NOT NULL,
    traffic_factor DOUBLE PRECISION NOT NULL DEFAULT 1.0,
    is_closed BOOLEAN NOT NULL DEFAULT FALSE,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS ambulances (
    id TEXT PRIMARY KEY,
    callsign TEXT UNIQUE NOT NULL,
    operator_name TEXT NOT NULL,
    network_type TEXT NOT NULL DEFAULT 'primary' CHECK (network_type IN ('primary','mutual_aid')),
    capability_tier TEXT NOT NULL CHECK (capability_tier IN ('BLS','ALS','ICU','TRAUMA')),
    equipment JSONB NOT NULL DEFAULT '[]'::jsonb,
    crew_qualifications JSONB NOT NULL DEFAULT '[]'::jsonb,
    patient_capacity INT NOT NULL DEFAULT 1,
    status TEXT NOT NULL DEFAULT 'AVAILABLE' CHECK (status IN (
        'AVAILABLE','RESERVED','DISPATCHED','EN_ROUTE_TO_SCENE',
        'ON_SCENE','TRANSPORTING','AT_HOSPITAL','OUT_OF_SERVICE'
    )),
    location GEOGRAPHY(POINT, 4326) NOT NULL,
    station_node_id TEXT REFERENCES road_nodes(id),
    current_incident_id TEXT,
    last_ack_at TIMESTAMPTZ,
    gps_updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    is_demo BOOLEAN NOT NULL DEFAULT FALSE
);
CREATE INDEX IF NOT EXISTS idx_ambulances_loc ON ambulances USING GIST(location);

CREATE TABLE IF NOT EXISTS hospitals (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    level TEXT NOT NULL,
    location GEOGRAPHY(POINT, 4326) NOT NULL,
    node_id TEXT REFERENCES road_nodes(id),
    ed_status TEXT NOT NULL DEFAULT 'OPEN' CHECK (ed_status IN ('OPEN','BUSY','DIVERT','CLOSED')),
    general_beds_total INT NOT NULL,
    general_beds_avail INT NOT NULL,
    icu_beds_total INT NOT NULL,
    icu_beds_avail INT NOT NULL,
    ventilators_avail INT NOT NULL DEFAULT 0,
    specialists JSONB NOT NULL DEFAULT '[]'::jsonb,
    equipment JSONB NOT NULL DEFAULT '[]'::jsonb,
    ambulance_bays_avail INT NOT NULL DEFAULT 2,
    operating_hours TEXT NOT NULL DEFAULT '24/7',
    verified BOOLEAN NOT NULL DEFAULT FALSE,
    verified_at TIMESTAMPTZ,
    availability_updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    is_demo BOOLEAN NOT NULL DEFAULT FALSE
);
CREATE INDEX IF NOT EXISTS idx_hospitals_loc ON hospitals USING GIST(location);

CREATE TABLE IF NOT EXISTS incidents (
    id TEXT PRIMARY KEY,
    source_summary TEXT NOT NULL,
    location GEOGRAPHY(POINT, 4326) NOT NULL,
    address_label TEXT,
    severity TEXT NOT NULL CHECK (severity IN (
        'Critical','High','Moderate','Low','Uncertain / Needs verification'
    )),
    severity_override_by TEXT,
    confidence DOUBLE PRECISION NOT NULL,
    status TEXT NOT NULL CHECK (status IN (
        'DETECTED','NEEDS_VERIFICATION','VERIFIED','DISPATCHING','DISPATCHED',
        'AMBULANCE_ACKED','TRANSPORTING','AT_HOSPITAL','ESCALATED_NO_UNIT',
        'NO_SUITABLE_HOSPITAL','FALSE_ALARM','RESOLVED'
    )),
    vehicles_involved INT NOT NULL DEFAULT 1,
    possible_victims INT NOT NULL DEFAULT 1,
    medical_requirements JSONB NOT NULL DEFAULT '[]'::jsonb,
    evidence JSONB NOT NULL DEFAULT '[]'::jsonb,
    missing_info JSONB NOT NULL DEFAULT '[]'::jsonb,
    triage_level INT NOT NULL DEFAULT 4, -- 1=Immediate (Red), 2=Urgent (Orange), 3=Delayed (Yellow), 4=Minimal/Verify
    assigned_ambulance_id TEXT REFERENCES ambulances(id),
    assigned_hospital_id TEXT REFERENCES hospitals(id),
    hospital_acceptance_status TEXT DEFAULT 'PENDING',
    stage1_route JSONB,
    stage2_route JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    verified_at TIMESTAMPTZ,
    dispatched_at TIMESTAMPTZ,
    resolved_at TIMESTAMPTZ,
    is_demo BOOLEAN NOT NULL DEFAULT FALSE
);

-- Atomic double-booking guard at the database layer
CREATE TABLE IF NOT EXISTS dispatches (
    id TEXT PRIMARY KEY,
    incident_id TEXT NOT NULL REFERENCES incidents(id),
    ambulance_id TEXT NOT NULL REFERENCES ambulances(id),
    hospital_id TEXT REFERENCES hospitals(id),
    status TEXT NOT NULL CHECK (status IN (
        'RESERVED','DISPATCHED','ACKNOWLEDGED','TIMED_OUT','REASSIGNED','COMPLETED','CANCELLED'
    )),
    suitability_score DOUBLE PRECISION NOT NULL,
    reasoning JSONB NOT NULL,
    eta_scene_min DOUBLE PRECISION,
    eta_hospital_min DOUBLE PRECISION,
    ack_deadline_at TIMESTAMPTZ,
    acknowledged_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_one_active_dispatch_per_amb
    ON dispatches(ambulance_id)
    WHERE status IN ('RESERVED','DISPATCHED','ACKNOWLEDGED');

CREATE TABLE IF NOT EXISTS notifications (
    id TEXT PRIMARY KEY,
    incident_id TEXT NOT NULL REFERENCES incidents(id),
    recipient_type TEXT NOT NULL CHECK (recipient_type IN ('hospital','ambulance','police','family','regional_control')),
    recipient_target TEXT NOT NULL,
    channel TEXT NOT NULL CHECK (channel IN ('push','sms','voice','in_app')),
    payload_json JSONB NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('QUEUED','SENT_UNCONFIRMED','DELIVERED','ACKNOWLEDGED','FAILED','OFFLINE_STORED')),
    attempts INT NOT NULL DEFAULT 0,
    provider_message_id TEXT,
    last_error TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS audit_logs (
    id BIGSERIAL PRIMARY KEY,
    event_type TEXT NOT NULL,
    actor_id TEXT,
    actor_role TEXT,
    entity_type TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    summary TEXT NOT NULL,
    details JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
