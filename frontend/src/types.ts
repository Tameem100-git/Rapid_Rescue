export type Severity =
  | 'Critical'
  | 'High'
  | 'Moderate'
  | 'Low'
  | 'Uncertain / Needs verification';

export type NetworkMode = 'online' | 'sms_only' | 'offline';

export interface RouteSegment {
  road_name: string;
  from: string;
  to: string;
  distance_km: number;
  traffic_factor: number;
  eta_min: number;
}

export interface RouteData {
  reachable: boolean;
  stage: string;
  coords: [number, number][];
  distance_km: number;
  eta_min: number | null;
  avg_traffic_factor?: number;
  congestion?: string;
  segments?: RouteSegment[];
  start_node?: string;
  goal_node?: string;
  provider?: string;
  signal_preemption_note?: string;
  shortest_vs_fastest_note?: string;
  alternatives?: Array<{
    label: string;
    coords: [number, number][];
    distance_km: number;
    eta_min: number;
    congestion: string;
  }>;
  error?: string;
}

export interface Incident {
  id: string;
  source_summary: string;
  lat: number;
  lng: number;
  address_label: string;
  severity: Severity;
  severity_auto: Severity;
  severity_override_by: string | null;
  confidence: number;
  status: string;
  vehicles_involved: number;
  possible_victims: number;
  medical_requirements: string[];
  evidence: Array<Record<string, unknown>>;
  missing_info: string[];
  triage_level: number;
  triage_protocol: string;
  queue_rank?: number;
  waiting_min?: number;
  assigned_ambulance_id: string | null;
  assigned_hospital_id: string | null;
  hospital_acceptance_status: string;
  stage1_route: RouteData | null;
  stage2_route: RouteData | null;
  decision_notes: string | null;
  connectivity_mode: NetworkMode;
  reporter_notes?: string | null;
  created_at: string;
  verified_at: string | null;
  dispatched_at: string | null;
  resolved_at: string | null;
  family_contact_status?: string;
  victim_name?: string | null;
  family_phone?: string | null;
  is_demo: boolean;
}

export interface Ambulance {
  id: string;
  callsign: string;
  operator_name: string;
  network_type: 'primary' | 'mutual_aid';
  capability_tier: 'BLS' | 'ALS' | 'ICU' | 'TRAUMA';
  equipment: string[];
  crew: string[];
  patient_capacity: number;
  status: string;
  lat: number;
  lng: number;
  station_node_id: string;
  current_incident_id: string | null;
  last_ack_at: string | null;
  gps_updated_at: string;
  driver_name?: string;
  driver_phone?: string;
  is_demo: boolean;
}

export interface Hospital {
  id: string;
  name: string;
  level: string;
  lat: number;
  lng: number;
  node_id: string;
  ed_status: 'OPEN' | 'BUSY' | 'DIVERT' | 'CLOSED';
  general_beds_total: number;
  general_beds_avail: number;
  icu_beds_total: number;
  icu_beds_avail: number;
  ventilators_avail: number;
  specialists: string[];
  equipment: string[];
  ambulance_bays_avail: number;
  operating_hours: string;
  verified: boolean;
  verified_by: string | null;
  verified_at: string | null;
  availability_updated_at: string;
  data_age_min: number;
  data_stale: boolean;
  emergency_phone?: string;
  er_email?: string;
  is_demo: boolean;
}

export interface RegisteredCamera {
  id: string;
  name: string;
  camera_type: 'cctv' | 'mobile' | 'roadside';
  node_id: string;
  lat: number;
  lng: number;
  stream_url?: string;
  active: number;
  created_at: string;
}

export interface RoadNode {
  id: string;
  name: string;
  node_type: string;
  lat: number;
  lng: number;
}

export interface RoadEdge {
  id: number;
  from_node: string;
  to_node: string;
  road_name: string;
  distance_km: number;
  base_speed_kmh: number;
  traffic_factor: number;
  is_closed: number;
  closure_reason: string | null;
}

export interface DispatchRecord {
  id: string;
  incident_id: string;
  ambulance_id: string;
  hospital_id: string | null;
  status: string;
  suitability_score: number;
  reasoning: {
    ambulance_selection?: {
      chosen: string;
      score: number;
      reasons: string[];
      used_mutual_aid: boolean;
      alternatives_considered: Array<{ callsign: string; score: number; eta_min: number; tier: string }>;
    };
    hospital_selection?: {
      selected: string | null;
      score: number | null;
      reasons: string[];
      rejected: Array<{ name: string; eta_min: number | null; distance_km: number | null; reasons: string[] }>;
    };
    anti_commercial_policy?: string;
  };
  eta_scene_min: number | null;
  eta_hospital_min: number | null;
  ack_deadline_at: string | null;
  acknowledged_at: string | null;
  created_at: string;
}

export interface NotificationItem {
  id: string;
  incident_id: string;
  recipient_type: string;
  recipient_target: string;
  channel: string;
  status: string;
  attempts: number;
  provider_name: string;
  provider_message_id: string | null;
  last_error: string | null;
  acknowledged_at: string | null;
  created_at: string;
  updated_at: string;
  payload: Record<string, unknown>;
}

export interface AuditLog {
  id: number;
  event_type: string;
  actor_id: string;
  actor_role: string;
  entity_type: string;
  entity_id: string;
  summary: string;
  details: Record<string, unknown>;
  created_at: string;
}

export interface AnalyticsSummary {
  total_incidents: number;
  active_incidents: number;
  false_alarms: number;
  needs_verification: number;
  escalated_no_unit: number;
  ambulance_total: number;
  ambulance_available: number;
  ambulance_utilization_pct: number;
  avg_dispatch_latency_sec: number;
  avg_eta_scene_min: number;
  dispatches_total: number;
  dispatches_acknowledged: number;
  dispatches_timed_out: number;
  hospital_accepted: number;
  hospital_rejected: number;
  detection_precision_pct: number;
  notifications_by_status: Record<string, number>;
  failed_comms: number;
  offline_queued_comms: number;
}

export interface CameraFeedEvent {
  id: string;
  device_id: string;
  node_id: string | null;
  lat: number;
  lng: number;
  confidence: number;
  motion_delta: number;
  engine: string;
  summary: string;
  incident_id: string | null;
  corroborated: number;
  created_at: string;
}

export interface TeamAccessRequest {
  id: string;
  email: string;
  full_name: string;
  requested_role: string;
  reason: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED';
  email_delivery: string;
  approved_by: string | null;
  decided_at: string | null;
  created_at: string;
}

export interface SystemState {
  demo_mode: boolean;
  network_mode: NetworkMode;
  cv_engine: string;
  tie_breaking_policy: string;
  priority_queue: Incident[];
  incidents: Incident[];
  ambulances: Ambulance[];
  hospitals: Hospital[];
  road_nodes: RoadNode[];
  road_edges: RoadEdge[];
  dispatches: DispatchRecord[];
  notifications: NotificationItem[];
  audit_logs: AuditLog[];
  camera_events: CameraFeedEvent[];
  registered_cameras?: RegisteredCamera[];
  emergency_profiles_count?: number;
  team_requests: TeamAccessRequest[];
  analytics: AnalyticsSummary;
}

export interface AuthUser {
  id: string;
  email: string;
  full_name: string;
  role: string;
  org_id: string | null;
}

export interface ScenarioMeta {
  id: string;
  title: string;
  summary: string;
}
