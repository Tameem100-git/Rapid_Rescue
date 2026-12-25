import { useState } from 'react';
import { Camera, Cpu, AlertOctagon, ShieldAlert, CheckCircle2, Upload } from 'lucide-react';
import { api, severityClasses } from '../api';
import type { RoadNode } from '../types';

interface Props {
  roadNodes: RoadNode[];
  cvEngine: string;
  onRefresh: () => void;
  onSelectIncident: (id: string) => void;
}

export default function DetectionView({ roadNodes, cvEngine, onRefresh, onSelectIncident }: Props) {
  const [selectedNode, setSelectedNode] = useState(roadNodes[0]?.id || 'N_MG');
  const [vehicles, setVehicles] = useState(2);
  const [victims, setVictims] = useState(2);
  const [medObs, setMedObs] = useState('head injury, heavy bleeding');
  const [autoDispatch, setAutoDispatch] = useState(true);

  // Sensor simulator state
  const [accelX, setAccelX] = useState(66);
  const [gyroZ, setGyroZ] = useState(110);
  const [speedDrop, setSpeedDrop] = useState(50);
  const [airbag, setAirbag] = useState(true);
  const [sensorResult, setSensorResult] = useState<Record<string, unknown> | null>(null);

  // Camera simulator / upload state
  const [camConf, setCamConf] = useState(0.58);
  const [camDeform, setCamDeform] = useState('uncertain');
  const [camShadow, setCamShadow] = useState(false);
  const [camSuddenStop, setCamSuddenStop] = useState(true);
  const [camFile, setCamFile] = useState<File | null>(null);
  const [camResult, setCamResult] = useState<Record<string, unknown> | null>(null);

  // Fusion output
  const [evidence, setEvidence] = useState<Record<string, unknown>[]>([]);
  const [fusionOut, setFusionOut] = useState<Record<string, unknown> | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const nodeObj = roadNodes.find((n) => n.id === selectedNode) || {
    lat: 12.9756,
    lng: 77.6066,
    name: 'MG Road Junction',
  };

  async function runSensor() {
    setError(null);
    setBusy(true);
    try {
      const res = await api<Record<string, unknown>>('/api/detection/sensor', {
        method: 'POST',
        body: JSON.stringify({
          device_id: 'ESP32-MPU6050-01',
          accel_x: accelX,
          accel_y: 10,
          accel_z: 9.81,
          gyro_z: gyroZ,
          speed_drop_kmh: speedDrop,
          airbag_deployed: airbag,
        }),
      });
      setSensorResult(res);
      setEvidence((prev) => [...prev.filter((e) => e.source !== 'vehicle_sensor'), res]);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function runCamera() {
    setError(null);
    setBusy(true);
    try {
      const fd = new FormData();
      fd.append('camera_id', 'CAM-MG-01');
      fd.append('confidence', String(camConf));
      fd.append('vehicles_detected', String(vehicles));
      fd.append('visible_deformation', camDeform);
      fd.append('sudden_stop_detected', String(camSuddenStop));
      fd.append('abnormal_shadow_or_occlusion', String(camShadow));
      if (camFile) fd.append('file', camFile);
      const res = await api<Record<string, unknown>>('/api/detection/camera', {
        method: 'POST',
        body: fd,
      });
      setCamResult(res);
      setEvidence((prev) => [...prev.filter((e) => e.source !== 'computer_vision'), res]);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function addManualSOS() {
    const manual = {
      source: 'manual_sos',
      confidence: 0.92,
      summary: 'Manual emergency SOS trigger from operator/mobile device',
    };
    setEvidence((prev) => [...prev.filter((e) => e.source !== 'manual_sos'), manual]);
  }

  async function submitFusion() {
    if (evidence.length === 0) {
      setError('Add at least one evidence signal (Sensor, Camera, or Manual SOS) first.');
      return;
    }
    setError(null);
    setBusy(true);
    try {
      const obs = medObs
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const res = await api<{ incident_id: string; fusion: Record<string, unknown>; dispatch: Record<string, unknown> | null }>(
        '/api/detection/fuse-incident',
        {
          method: 'POST',
          body: JSON.stringify({
            lat: nodeObj.lat,
            lng: nodeObj.lng,
            address_label: nodeObj.name,
            source_summary: `Fused (${evidence.map((e) => e.source).join(' + ')})`,
            evidence,
            vehicles_involved: vehicles,
            possible_victims: victims,
            medical_observations: obs,
            auto_dispatch: autoDispatch,
          }),
        }
      );
      setFusionOut(res);
      onSelectIncident(res.incident_id);
      onRefresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="rr-card p-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="text-[11px] rr-mono uppercase tracking-wider text-cyan-400">
            02 / MULTI-MODAL ACCIDENT DETECTION
          </div>
          <h2 className="text-lg font-bold text-white">Sensor + Computer Vision + Manual Fusion</h2>
          <p className="text-xs text-slate-400 mt-0.5">
            CV engine: <span className="rr-mono text-cyan-300">{cvEngine}</span> • Safety rule: a single uncertain camera detection NEVER triggers autonomous dispatch.
          </p>
        </div>
        <div className="flex items-center gap-2 text-[11px] px-3 py-1.5 rounded-lg bg-amber-500/10 border border-amber-500/30 text-amber-200">
          <ShieldAlert className="w-4 h-4 shrink-0" />
          CV cannot diagnose internal injuries or survival chances.
        </div>
      </div>

      {error && (
        <div className="p-3 rounded-xl bg-red-500/10 border border-red-500/40 text-red-300 text-xs">{error}</div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* Channel A: Vehicle Sensor */}
        <div className="rr-card p-4 space-y-3">
          <div className="flex items-center gap-2 text-amber-300 font-bold text-sm">
            <Cpu className="w-4 h-4" /> A. Vehicle Sensor (ESP32 / MPU6050)
          </div>
          <div className="grid grid-cols-2 gap-3 text-xs">
            <label className="space-y-1">
              <span className="text-slate-400">Lateral Accel X (m/s²): {accelX}</span>
              <input type="range" min={0} max={95} value={accelX} onChange={(e) => setAccelX(Number(e.target.value))} className="w-full accent-amber-400" />
            </label>
            <label className="space-y-1">
              <span className="text-slate-400">Gyro Yaw Z (deg/s): {gyroZ}</span>
              <input type="range" min={0} max={260} value={gyroZ} onChange={(e) => setGyroZ(Number(e.target.value))} className="w-full accent-amber-400" />
            </label>
            <label className="space-y-1">
              <span className="text-slate-400">Speed Drop (km/h): {speedDrop}</span>
              <input type="range" min={0} max={100} value={speedDrop} onChange={(e) => setSpeedDrop(Number(e.target.value))} className="w-full accent-amber-400" />
            </label>
            <label className="flex items-center gap-2 mt-4 cursor-pointer">
              <input type="checkbox" checked={airbag} onChange={(e) => setAirbag(e.target.checked)} className="accent-red-500" />
              <span className="text-slate-200">Airbag deployed signal</span>
            </label>
          </div>
          <button
            disabled={busy}
            onClick={runSensor}
            className="w-full py-2 rounded-lg text-xs font-semibold bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/40 text-amber-200 transition"
          >
            Analyze & Attach Sensor Telemetry
          </button>
          {sensorResult && (
            <div className="p-2.5 rounded-lg bg-[#0b1320] border border-[#223043] text-xs space-y-1">
              <div className="flex justify-between">
                <span className="font-semibold text-white">Confidence: {Math.round(Number(sensorResult.confidence) * 100)}%</span>
                <span className="rr-mono text-amber-300">{String(sensorResult.g_force)}g impact</span>
              </div>
              <div className="text-slate-400">{String(sensorResult.summary)}</div>
            </div>
          )}
        </div>

        {/* Channel B: Computer Vision */}
        <div className="rr-card p-4 space-y-3">
          <div className="flex items-center gap-2 text-cyan-300 font-bold text-sm">
            <Camera className="w-4 h-4" /> B. Road Camera CV Analyzer
          </div>
          <div className="grid grid-cols-2 gap-3 text-xs">
            <label className="space-y-1">
              <span className="text-slate-400">Sim. Camera Confidence: {Math.round(camConf * 100)}%</span>
              <input type="range" min={0.1} max={0.95} step={0.01} value={camConf} onChange={(e) => setCamConf(Number(e.target.value))} className="w-full accent-cyan-400" />
            </label>
            <label className="space-y-1">
              <span className="text-slate-400">Visible Deformation Cue</span>
              <select
                value={camDeform}
                onChange={(e) => setCamDeform(e.target.value)}
                className="w-full bg-[#0b1320] border border-[#223043] rounded-lg px-2 py-1.5 text-white"
              >
                <option value="none">None</option>
                <option value="uncertain">Uncertain</option>
                <option value="moderate">Moderate</option>
                <option value="severe">Severe visible</option>
              </select>
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input type="checkbox" checked={camSuddenStop} onChange={(e) => setCamSuddenStop(e.target.checked)} className="accent-cyan-400" />
              <span className="text-slate-200">Sudden stop anomaly</span>
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input type="checkbox" checked={camShadow} onChange={(e) => setCamShadow(e.target.checked)} className="accent-purple-400" />
              <span className="text-slate-200">Shadow / glare artifact</span>
            </label>
          </div>
          <label className="flex items-center gap-2 p-2.5 rounded-lg border border-dashed border-[#223043] bg-[#0b1320] cursor-pointer text-xs text-slate-300 hover:border-cyan-500/50">
            <Upload className="w-4 h-4 text-cyan-400 shrink-0" />
            <span className="truncate">{camFile ? `Image: ${camFile.name}` : 'Optional: upload traffic frame (PNG/JPG) for real pixel analysis'}</span>
            <input type="file" accept="image/*" className="hidden" onChange={(e) => setCamFile(e.target.files?.[0] || null)} />
          </label>
          <button
            disabled={busy}
            onClick={runCamera}
            className="w-full py-2 rounded-lg text-xs font-semibold bg-cyan-500/20 hover:bg-cyan-500/30 border border-cyan-500/40 text-cyan-200 transition"
          >
            Analyze & Attach Camera Frame
          </button>
          {camResult && (
            <div className="p-2.5 rounded-lg bg-[#0b1320] border border-[#223043] text-xs space-y-1">
              <div className="flex justify-between">
                <span className="font-semibold text-white">Confidence: {Math.round(Number(camResult.confidence) * 100)}%</span>
                <span className="rr-mono text-[10px] text-cyan-300">CORROBORATION REQ.</span>
              </div>
              <div className="text-slate-400">{String(camResult.summary)}</div>
              <div className="text-[10px] text-slate-500">Engine: {String(camResult.engine)}</div>
            </div>
          )}
        </div>
      </div>

      {/* Fusion & Incident Submission */}
      <div className="rr-card p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-sm font-bold text-white flex items-center gap-2">
            <AlertOctagon className="w-4 h-4 text-red-400" /> C. Evidence Fusion & Incident Creation
          </div>
          <div className="flex gap-2">
            <button onClick={addManualSOS} className="px-3 py-1 rounded-lg text-xs font-semibold bg-red-500/20 border border-red-500/40 text-red-300 hover:bg-red-500/30">
              + Attach Manual SOS
            </button>
            <button onClick={() => { setEvidence([]); setFusionOut(null); }} className="px-3 py-1 rounded-lg text-xs border border-[#223043] text-slate-300 hover:bg-[#17253a]">
              Clear Signals
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-4 gap-3 text-xs">
          <label className="space-y-1">
            <span className="text-slate-400">Incident Location</span>
            <select value={selectedNode} onChange={(e) => setSelectedNode(e.target.value)} className="w-full bg-[#0b1320] border border-[#223043] rounded-lg px-2 py-1.5 text-white">
              {roadNodes.map((n) => (
                <option key={n.id} value={n.id}>{n.name}</option>
              ))}
            </select>
          </label>
          <label className="space-y-1">
            <span className="text-slate-400">Vehicles Involved</span>
            <input type="number" min={1} max={10} value={vehicles} onChange={(e) => setVehicles(Number(e.target.value))} className="w-full bg-[#0b1320] border border-[#223043] rounded-lg px-2 py-1.5 text-white" />
          </label>
          <label className="space-y-1">
            <span className="text-slate-400">Possible Victims</span>
            <input type="number" min={1} max={20} value={victims} onChange={(e) => setVictims(Number(e.target.value))} className="w-full bg-[#0b1320] border border-[#223043] rounded-lg px-2 py-1.5 text-white" />
          </label>
          <label className="space-y-1">
            <span className="text-slate-400">Medical Observations (comma sep.)</span>
            <input value={medObs} onChange={(e) => setMedObs(e.target.value)} placeholder="e.g. unconscious, head injury" className="w-full bg-[#0b1320] border border-[#223043] rounded-lg px-2 py-1.5 text-white" />
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="text-slate-400">Attached signals:</span>
          {evidence.length === 0 ? (
            <span className="text-slate-500 italic">None yet — attach Sensor, Camera, or Manual SOS above.</span>
          ) : (
            evidence.map((e, i) => (
              <span key={i} className="px-2 py-0.5 rounded-full bg-cyan-500/15 border border-cyan-500/40 text-cyan-200 rr-mono">
                {String(e.source)} ({Math.round(Number(e.confidence) * 100)}%)
              </span>
            ))
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
            <input type="checkbox" checked={autoDispatch} onChange={(e) => setAutoDispatch(e.target.checked)} className="accent-emerald-400" />
            Trigger Central Dispatch automatically if threshold & corroboration met
          </label>
          <button
            disabled={busy}
            onClick={submitFusion}
            className="px-4 py-2 rounded-lg text-xs font-bold bg-[#ff464f] hover:bg-[#ff5a62] text-white transition"
          >
            Fuse Evidence & Create Incident
          </button>
        </div>

        {fusionOut && (
          <div className="p-3 rounded-xl bg-[#0b1320] border border-emerald-500/30 text-xs space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 font-bold text-white">
                <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                Created {String(fusionOut.incident_id)}
              </div>
              <span className={`px-2 py-0.5 rounded-full border text-[11px] font-semibold ${severityClasses(String((fusionOut.fusion as Record<string, unknown>).severity))}`}>
                {String((fusionOut.fusion as Record<string, unknown>).severity)}
              </span>
            </div>
            <div className="text-slate-300">
              <b>Status:</b> {String((fusionOut.fusion as Record<string, unknown>).status)} •{' '}
              <b>Fused confidence:</b> {Math.round(Number((fusionOut.fusion as Record<string, unknown>).confidence) * 100)}%
            </div>
            <div className="text-slate-400">
              <b>Why:</b> {String((fusionOut.fusion as Record<string, unknown>).reasoning)}
            </div>
            {Array.isArray((fusionOut.fusion as Record<string, unknown>).missing_info) && (
              <div className="text-amber-300/90">
                <b>Missing info:</b> {((fusionOut.fusion as Record<string, unknown>).missing_info as string[]).join(' • ') || 'None'}
              </div>
            )}
            {fusionOut.dispatch ? (
              <div className="p-2 rounded bg-[#0e1725] border border-[#223043] text-cyan-200">
                <b>Dispatch:</b> {String((fusionOut.dispatch as Record<string, unknown>).message)}
              </div>
            ) : (
              <div className="p-2 rounded bg-purple-500/10 border border-purple-500/30 text-purple-200">
                Held in verification queue — no ambulance dispatched without corroboration or human confirmation.
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
