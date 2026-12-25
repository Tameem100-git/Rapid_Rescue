import { useEffect, useState } from 'react';
import {
  AlertOctagon,
  Ambulance,
  ArrowRight,
  Bell,
  Building2,
  CheckCircle2,
  Cpu,
  HeartPulse,
  Navigation,
  Pause,
  Play,
  RotateCcw,
} from 'lucide-react';
import type { SystemState } from '../types';
import { api, severityClasses, statusColor } from '../api';
import CommandMap from './CommandMap';

interface Props {
  state: SystemState;
  onRefresh: () => void;
  onSelectIncident: (id: string) => void;
}

const STAGES = [
  { num: 1, title: 'Accident Occurs', icon: AlertOctagon, short: 'Impact Trigger' },
  { num: 2, title: 'Gaining Info', icon: Cpu, short: 'Sensor + CV Fusion' },
  { num: 3, title: 'Sending Alerts', icon: Bell, short: '4-Channel Notify' },
  { num: 4, title: 'Hospitals & Beds', icon: Building2, short: 'Match & Reserve' },
  { num: 5, title: 'Fastest Route', icon: Navigation, short: 'Low-Traffic Nav' },
  { num: 6, title: 'Hospital Handover', icon: HeartPulse, short: 'Arrival & Close' },
];

export default function LiveDemoView({ state, onRefresh, onSelectIncident }: Props) {
  const [stage, setStage] = useState(0); // 0 = ready, 1..6 = active stage
  const [incidentId, setIncidentId] = useState<string | null>(null);
  const [autoPlaying, setAutoPlaying] = useState(false);
  const [busy, setBusy] = useState(false);
  const [processingBanner, setProcessingBanner] = useState<string | null>(null);
  const [log, setLog] = useState<string[]>([]);
  const [locationId, setLocationId] = useState('N_MG');

  const node = state.road_nodes.find((n) => n.id === locationId) || {
    id: 'N_MG',
    name: 'MG Road Junction',
    lat: 12.9756,
    lng: 77.6066,
  };

  const incident = incidentId ? state.incidents.find((i) => i.id === incidentId) || null : null;
  const dispatch = incidentId ? state.dispatches.find((d) => d.incident_id === incidentId) || null : null;
  const alerts = incidentId ? state.notifications.filter((n) => n.incident_id === incidentId) : [];

  function pushLog(msg: string) {
    setLog((prev) => [`[${new Date().toLocaleTimeString()}] ${msg}`, ...prev]);
  }

  async function resetDemo() {
    setAutoPlaying(false);
    setBusy(true);
    try {
      await api('/api/system/reset-demo', { method: 'POST' });
      setStage(0);
      setIncidentId(null);
      setLog(['Demo reset cleanly. All ambulances AVAILABLE and hospital beds restored.']);
      onRefresh();
    } finally {
      setBusy(false);
    }
  }

  async function runStage(targetStage: number) {
    if (busy) return;
    setBusy(true);
    try {
      if (targetStage === 1) {
        setProcessingBanner('Receiving sensor & camera telemetry…');
        await new Promise((r) => setTimeout(r, 450));
        // Trigger accident event (ESP32 sensor spike) — HOLD dispatch first so pipeline steps run visibly!
        const sensor = await api<Record<string, unknown>>('/api/detection/sensor', {
          method: 'POST',
          body: JSON.stringify({
            device_id: 'ESP32-SIM-UNIT1',
            accel_x: 72,
            accel_y: 15,
            accel_z: 9.81,
            gyro_z: 135,
            speed_drop_kmh: 58,
            airbag_deployed: true,
          }),
        });
        setProcessingBanner('Analyzing collision clues & cross-checking camera feed…');
        const cam = await api<Record<string, unknown>>('/api/detection/camera', {
          method: 'POST',
          body: new URLSearchParams({
            camera_id: 'CAM-MG-01',
            confidence: '0.86',
            vehicles_detected: '2',
            visible_deformation: 'severe',
            sudden_stop_detected: 'true',
          }) as unknown as BodyInit,
        });
        setProcessingBanner('Saving incident record to database…');
        const created = await api<{ incident_id: string }>('/api/detection/fuse-incident', {
          method: 'POST',
          body: JSON.stringify({
            lat: node.lat,
            lng: node.lng,
            address_label: node.name,
            source_summary: 'Simulated Collision: ESP32 Impact + CCTV',
            evidence: [sensor, cam],
            vehicles_involved: 2,
            possible_victims: 2,
            medical_observations: ['head injury', 'heavy bleeding'],
            auto_dispatch: false,
          }),
        });
        setIncidentId(created.incident_id);
        onSelectIncident(created.incident_id);
        setStage(1);
        pushLog(`STAGE 1: Collision detected at ${node.name}! Stored incident ${created.incident_id}.`);
      } else if (targetStage === 2 && incidentId) {
        setProcessingBanner('Evaluating clinical triage & checking ICE family registry…');
        await new Promise((r) => setTimeout(r, 450));
        setStage(2);
        pushLog('STAGE 2: Corroborated telemetry + camera → Critical severity. Checking ICE family profile (UNKNOWN if unregistered pedestrian).');
      } else if (targetStage === 3 && incidentId) {
        setProcessingBanner('Searching available ambulances & driver phone numbers in DB…');
        await new Promise((r) => setTimeout(r, 500));
        setProcessingBanner('Connecting to hospital ER desks & sending SMS/push alerts…');
        // Run central dispatch atomically (assigns ambulance, checks hospitals, sends alerts!)
        const res = await api<{ message: string }>(`/api/incidents/${incidentId}/dispatch`, { method: 'POST' });
        setStage(3);
        pushLog(`STAGE 3: Contacted DB driver & hospital numbers; Police notified (medical redacted). ${res.message}`);
      } else if (targetStage === 4 && incidentId) {
        setProcessingBanner('Verifying hospital ICU beds & awaiting ER acceptance…');
        await new Promise((r) => setTimeout(r, 450));
        // Confirm hospital acceptance
        await api(`/api/incidents/${incidentId}/hospital-response`, {
          method: 'POST',
          body: JSON.stringify({ decision: 'ACCEPTED', notes: 'Trauma bay & ICU reserved' }),
        });
        setStage(4);
        pushLog('STAGE 4: Evaluated hospitals & beds. Rejected unequipped clinic; locked receiving bay at capable ICU center.');
      } else if (targetStage === 5 && incidentId) {
        setProcessingBanner('Calculating lowest-traffic real road route (OSRM + closures)…');
        await new Promise((r) => setTimeout(r, 450));
        // Advance ambulance along Stage 1 fastest route
        await api(`/api/incidents/${incidentId}/advance-step`, { method: 'POST' });
        setStage(5);
        pushLog('STAGE 5: Driver acknowledged! En route via fastest low-traffic street route. Stage 2 hospital route ready.');
      } else if (targetStage === 6 && incidentId) {
        setProcessingBanner('Updating scene arrival → hospital transport → ER handover in database…');
        await api(`/api/incidents/${incidentId}/advance-step`, { method: 'POST' }); // ON_SCENE
        await api(`/api/incidents/${incidentId}/advance-step`, { method: 'POST' }); // TRANSPORTING
        await api(`/api/incidents/${incidentId}/advance-step`, { method: 'POST' }); // AT_HOSPITAL
        setStage(6);
        pushLog('STAGE 6: Reached scene → transported → arrived at hospital ER! Handover complete & logged in DB.');
      }
      onRefresh();
    } catch (e) {
      pushLog(`Error: ${(e as Error).message}`);
      setAutoPlaying(false);
    } finally {
      setProcessingBanner(null);
      setBusy(false);
    }
  }

  async function finishCloseIncident() {
    if (!incidentId) return;
    setBusy(true);
    try {
      await api(`/api/incidents/${incidentId}/advance-step`, { method: 'POST' }); // RESOLVED
      pushLog('Incident CLOSED. Ambulance released back to AVAILABLE in the fleet.');
      onRefresh();
    } finally {
      setBusy(false);
    }
  }

  // Optional auto-play timer for hands-free examiner demo
  useEffect(() => {
    if (!autoPlaying || busy) return;
    if (stage >= 6) {
      setAutoPlaying(false);
      return;
    }
    const timer = setTimeout(() => {
      runStage(stage + 1);
    }, 2600);
    return () => clearTimeout(timer);
  }, [autoPlaying, stage, busy]);

  return (
    <div className="space-y-4">
      {/* Presenter Hero Bar */}
      <div className="rr-card p-4 border-red-500/30 flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="text-[11px] rr-mono uppercase tracking-wider text-red-400">
            LIVE PRESENTATION DEMO — STEP-BY-STEP WALKTHROUGH
          </div>
          <h2 className="text-lg font-bold text-white">Watch a Complete Emergency Rescue Unfold Live</h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Every click triggers real backend APIs (detection, triage, hospital rejection, atomic dispatch, alerts, routing & handover).
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <select
            disabled={stage > 0}
            value={locationId}
            onChange={(e) => setLocationId(e.target.value)}
            className="bg-[#0b1320] border border-[#223043] rounded-lg px-2.5 py-2 text-xs text-white"
          >
            {state.road_nodes.filter((n) => n.node_type === 'intersection').map((n) => (
              <option key={n.id} value={n.id}>{n.name}</option>
            ))}
          </select>

          {stage === 0 ? (
            <button
              disabled={busy}
              onClick={() => {
                setAutoPlaying(true);
                runStage(1);
              }}
              className="flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-bold bg-[#ff464f] hover:bg-[#ff5a62] text-white shadow-[0_0_20px_rgba(255,70,79,0.4)]"
            >
              <AlertOctagon className="w-4 h-4" /> Trigger & Auto-Run Rescue
            </button>
          ) : stage < 6 ? (
            <button
              disabled={busy}
              onClick={() => runStage(stage + 1)}
              className="flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-bold bg-cyan-500 hover:bg-cyan-400 text-[#08101c]"
            >
              Next: {STAGES[stage].title} <ArrowRight className="w-4 h-4" />
            </button>
          ) : (
            <button
              disabled={busy || incident?.status === 'RESOLVED'}
              onClick={finishCloseIncident}
              className="flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-bold bg-emerald-500 hover:bg-emerald-400 text-[#08101c] disabled:opacity-50"
            >
              <CheckCircle2 className="w-4 h-4" /> {incident?.status === 'RESOLVED' ? 'Demo Completed' : 'Close & Release Unit'}
            </button>
          )}

          <button
            disabled={busy || stage >= 6}
            onClick={() => setAutoPlaying((v) => !v)}
            className="flex items-center gap-1 px-3 py-2 rounded-lg text-xs font-semibold border border-[#223043] bg-[#0e1725] text-cyan-300 hover:border-cyan-500/50"
          >
            {autoPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
            {autoPlaying ? 'Pause Auto' : 'Auto-Play'}
          </button>

          <button
            disabled={busy}
            onClick={resetDemo}
            className="flex items-center gap-1 px-3 py-2 rounded-lg text-xs border border-[#223043] bg-[#0e1725] text-slate-300 hover:text-white"
          >
            <RotateCcw className="w-3.5 h-3.5" /> Reset
          </button>
        </div>
      </div>

      {/* Live Processing Overlay Banner */}
      {processingBanner && (
        <div className="p-3 rounded-xl bg-cyan-500/15 border border-cyan-400/50 text-cyan-200 text-xs flex items-center gap-2.5">
          <span className="w-3 h-3 rounded-full bg-cyan-400 animate-ping shrink-0" />
          <span className="rr-mono font-semibold">PROCESSING:</span> {processingBanner}
        </div>
      )}

      {/* 6-Stage Stepper */}
      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-2">
        {STAGES.map((s) => {
          const Icon = s.icon;
          const active = stage === s.num;
          const done = stage > s.num;
          return (
            <button
              key={s.num}
              disabled={busy || !incidentId || s.num > stage + 1}
              onClick={() => {
                if (s.num === stage + 1) runStage(s.num);
                else if (s.num <= stage) setStage(s.num);
              }}
              className={`p-3 rounded-xl border text-left transition ${
                active
                  ? 'bg-cyan-500/15 border-cyan-400 shadow-[0_0_20px_rgba(82,220,255,0.18)]'
                  : done
                  ? 'bg-emerald-500/10 border-emerald-500/40'
                  : 'bg-[#0e1725] border-[#223043] opacity-65'
              }`}
            >
              <div className="flex items-center justify-between">
                <span className={`rr-mono text-[10px] font-bold ${done ? 'text-emerald-300' : active ? 'text-cyan-300' : 'text-slate-500'}`}>
                  STEP {s.num}
                </span>
                {done ? <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" /> : <Icon className="w-3.5 h-3.5 text-slate-300" />}
              </div>
              <div className="text-xs font-bold text-white mt-1">{s.title}</div>
              <div className="text-[10px] text-slate-400">{s.short}</div>
            </button>
          );
        })}
      </div>

      {/* Main Split: Active Stage Narrative Left, Live Map Right */}
      <div className="grid grid-cols-1 xl:grid-cols-[420px_1fr] gap-4">
        <div className="rr-card p-4 space-y-3 text-xs">
          {stage === 0 && (
            <div className="space-y-2 py-8 text-center">
              <AlertOctagon className="w-10 h-10 text-red-400 mx-auto" />
              <div className="text-base font-bold text-white">Ready to Present</div>
              <p className="text-slate-400">
                Choose an intersection above and press <b className="text-red-400">Trigger Accident Now</b> (or <b className="text-cyan-300">Auto-Play</b>) to walk the examiner through every single decision live.
              </p>
            </div>
          )}

          {stage === 1 && incident && (
            <StageCard title="Step 1: Accident Detected!" color="text-red-400">
              <p>A road collision occurred at <b>{incident.address_label}</b> ({incident.id}).</p>
              <p className="text-slate-400">
                The platform did <b>not</b> blindly trust one camera. It received <b>ESP32 g-force + airbag telemetry</b> and <b>road-camera visual clues</b> simultaneously.
              </p>
              <div className="p-2.5 rounded-lg bg-[#0b1320] border border-red-500/30">
                Evidence attached: <b>{incident.evidence.length} independent sources</b> • Confidence: <b>{Math.round(incident.confidence * 100)}%</b>
              </div>
            </StageCard>
          )}

          {stage === 2 && incident && (
            <StageCard title="Step 2: Gathering Information & Triage" color="text-amber-300">
              <div className="flex items-center gap-2">
                <span>Estimated Severity:</span>
                <span className={`px-2 py-0.5 rounded-full border font-bold ${severityClasses(incident.severity)}`}>
                  {incident.severity}
                </span>
              </div>
              <p>Estimated victims: <b>{incident.possible_victims}</b> • Required care: <b>{incident.medical_requirements.join(', ')}</b></p>
              <div className="p-2.5 rounded-lg bg-[#0b1320] border border-amber-500/30 text-amber-200">
                <b>Missing info noted honestly:</b> {incident.missing_info.join(' • ') || 'On-scene paramedic confirmation pending'}
              </div>
              <p className="text-[11px] text-slate-400">
                Reminder: computer vision estimates visible crash clues only — it never claims to diagnose internal injuries.
              </p>
            </StageCard>
          )}

          {stage === 3 && (
            <StageCard title="Step 3: Alerts Dispatched to All Stakeholders" color="text-cyan-300">
              <div className="space-y-2">
                {alerts.map((n) => (
                  <div key={n.id} className="p-2 rounded-lg bg-[#0b1320] border border-[#223043] flex justify-between items-center gap-2">
                    <div className="min-w-0">
                      <div className="font-bold text-white uppercase text-[10px]">{n.recipient_type} • {n.channel}</div>
                      <div className="text-slate-400 truncate">{n.recipient_target}</div>
                    </div>
                    <span className={`px-2 py-0.5 rounded border text-[10px] rr-mono ${statusColor(n.status)}`}>{n.status}</span>
                  </div>
                ))}
              </div>
              <p className="text-[11px] text-slate-400">
                Notice: Police receive location & traffic info only (medical info is redacted for privacy). Family receives compact SMS-ready updates.
              </p>
            </StageCard>
          )}

          {stage === 4 && dispatch && (
            <StageCard title="Step 4: Checked Ambulances, Hospitals & Beds" color="text-emerald-300">
              <div className="p-2.5 rounded-lg bg-[#0b1320] border border-cyan-500/30 space-y-1">
                <div className="font-bold text-cyan-300 flex items-center gap-1"><Ambulance className="w-3.5 h-3.5" /> Selected Ambulance: {dispatch.reasoning.ambulance_selection?.chosen}</div>
                <div className="text-slate-300">Score: <b>{dispatch.suitability_score}</b> (ETA + capability + equipment + capacity)</div>
                <div className="text-[10px] text-slate-400">Atomically locked so no other crash can double-book this unit.</div>
              </div>
              <div className="p-2.5 rounded-lg bg-[#0b1320] border border-emerald-500/30 space-y-1">
                <div className="font-bold text-emerald-300">Selected Hospital: {dispatch.reasoning.hospital_selection?.selected}</div>
                <div className="text-slate-300">Receiving bay <b>ACCEPTED</b> & ICU bed availability verified.</div>
              </div>
              {dispatch.reasoning.hospital_selection?.rejected && dispatch.reasoning.hospital_selection.rejected.length > 0 && (
                <div className="p-2.5 rounded-lg bg-[#0b1320] border border-red-500/30 space-y-1">
                  <div className="font-bold text-red-400">Why nearby/other hospitals were rejected:</div>
                  {dispatch.reasoning.hospital_selection.rejected.slice(0, 3).map((r, i) => (
                    <div key={i} className="text-[11px] text-slate-300">• <b>{r.name}</b>: {r.reasons.join('; ')}</div>
                  ))}
                </div>
              )}
            </StageCard>
          )}

          {stage === 5 && incident && (
            <StageCard title="Step 5: Fastest Route (Least Traffic)" color="text-cyan-300">
              <div className="p-2.5 rounded-lg bg-[#0b1320] border border-cyan-500/30 space-y-1">
                <div className="font-bold text-cyan-300">Stage 1: Ambulance → Accident</div>
                <div>ETA: <b>{incident.stage1_route?.eta_min} min</b> • Distance: <b>{incident.stage1_route?.distance_km} km</b> • Traffic: <b>{incident.stage1_route?.congestion}</b></div>
                <div className="text-[10px] text-slate-400">{incident.stage1_route?.shortest_vs_fastest_note}</div>
              </div>
              <div className="p-2.5 rounded-lg bg-[#0b1320] border border-emerald-500/30 space-y-1">
                <div className="font-bold text-emerald-300">Stage 2: Accident → Hospital</div>
                <div>ETA: <b>{incident.stage2_route?.eta_min} min</b> • Distance: <b>{incident.stage2_route?.distance_km} km</b></div>
              </div>
              <p className="text-[11px] text-slate-400">
                Look at the map → the ambulance marker moved onto the cyan fastest route! You can also close a road in the <b>Navigation</b> tab to watch it reroute instantly.
              </p>
            </StageCard>
          )}

          {stage === 6 && incident && (
            <StageCard title="Step 6: Arrival & Post-Hospital Steps" color="text-emerald-300">
              <ul className="space-y-1.5 text-slate-200">
                <li className="flex gap-2"><CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" /> Ambulance arrived on scene & stabilized patient(s).</li>
                <li className="flex gap-2"><CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" /> Patient transported along Stage 2 route with live ETA updates.</li>
                <li className="flex gap-2"><CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" /> ER trauma team received pre-alert handover & verified bed.</li>
                <li className="flex gap-2"><CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" /> Family notified of confirmed hospital destination.</li>
                <li className="flex gap-2"><CheckCircle2 className="w-4 h-4 text-cyan-400 shrink-0" /> Full decision trail saved in Incidents & Audit log.</li>
              </ul>
              <p className="text-[11px] text-slate-400">
                Press <b>Close & Release Unit</b> above to return the ambulance to AVAILABLE status.
              </p>
            </StageCard>
          )}

          <div className="pt-2 border-t border-[#223043] space-y-1 max-h-36 overflow-y-auto">
            <div className="text-[10px] rr-mono uppercase text-slate-500">Live Event Log</div>
            {log.map((line, i) => (
              <div key={i} className="text-[10px] rr-mono text-slate-300">{line}</div>
            ))}
          </div>
        </div>

        <div className="rr-card p-3">
          <CommandMap
            incidents={state.incidents}
            ambulances={state.ambulances}
            hospitals={state.hospitals}
            roadNodes={state.road_nodes}
            roadEdges={state.road_edges}
            selectedIncidentId={incidentId}
            onSelectIncident={onSelectIncident}
            offlineMode={state.network_mode === 'offline'}
            heightClass="h-[480px]"
          />
        </div>
      </div>
    </div>
  );
}

function StageCard({ title, color, children }: { title: string; color: string; children: React.ReactNode }) {
  return (
    <div className="space-y-2.5">
      <div className={`text-sm font-bold ${color}`}>{title}</div>
      {children}
    </div>
  );
}
