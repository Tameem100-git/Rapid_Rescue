import { useEffect, useRef, useState } from 'react';
import { Camera, CheckCircle2, ShieldAlert, Smartphone, Video, VideoOff, Zap } from 'lucide-react';
import type { CameraFeedEvent, RegisteredCamera, RoadNode } from '../types';
import { api, fmtTime } from '../api';

interface Props {
  roadNodes: RoadNode[];
  registeredCameras: RegisteredCamera[];
  cameraEvents: CameraFeedEvent[];
  cvEngine: string;
  onRefresh: () => void;
  onOpenCommand: (incidentId: string) => void;
}

export default function FieldCameraView({
  roadNodes,
  registeredCameras,
  cameraEvents,
  cvEngine,
  onRefresh,
  onOpenCommand,
}: Props) {
  const defaultCam = registeredCameras[0]?.id || 'CAM-MOBILE-01';
  const [deviceId, setDeviceId] = useState(defaultCam);
  const [nodeId, setNodeId] = useState(roadNodes[0]?.id || 'N_MG');
  const [victims, setVictims] = useState(1);
  const [sensorImpact, setSensorImpact] = useState(false);
  const [notes, setNotes] = useState('');
  const [streamActive, setStreamActive] = useState(false);
  const [streamError, setStreamError] = useState<string | null>(null);
  const [capturedBlob, setCapturedBlob] = useState<Blob | null>(null);
  const [prevBlob, setPrevBlob] = useState<Blob | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [phaseText, setPhaseText] = useState<string | null>(null);
  const [result, setResult] = useState<Record<string, unknown> | null>(null);

  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);

  const nodeObj = roadNodes.find((n) => n.id === nodeId) || {
    id: 'N_MG',
    name: 'MG Road Junction',
    lat: 12.9756,
    lng: 77.6066,
  };

  useEffect(() => {
    return () => {
      streamRef.current?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  async function startCamera() {
    setStreamError(null);
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
      setStreamError(
        'Direct live video preview requires HTTPS on mobile phones. Tap "Take Photo (Phone Camera)" below — it opens your native mobile camera on both HTTP and HTTPS.'
      );
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' } },
        audio: false,
      });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
      }
      setStreamActive(true);
    } catch (e) {
      setStreamError(`Camera permission denied or unavailable (${(e as Error).message}). Use "Take Photo (Phone Camera)" below.`);
    }
  }

  function stopCamera() {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    setStreamActive(false);
  }

  function snapFrame() {
    const video = videoRef.current;
    if (!video) return;
    const canvas = document.createElement('canvas');
    canvas.width = 480;
    canvas.height = 360;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    canvas.toBlob(
      (blob) => {
        if (!blob) return;
        if (capturedBlob) setPrevBlob(capturedBlob);
        setCapturedBlob(blob);
        setPreviewUrl(URL.createObjectURL(blob));
        setResult(null);
      },
      'image/jpeg',
      0.85
    );
  }

  function onFilePicked(file: File | null) {
    if (!file) return;
    if (capturedBlob) setPrevBlob(capturedBlob);
    setCapturedBlob(file);
    setPreviewUrl(URL.createObjectURL(file));
    setResult(null);
    setStreamError(null);
  }

  async function sendCapture() {
    if (!capturedBlob) {
      setStreamError('Please capture or upload a real photo first. The system will NOT analyze an empty submission.');
      return;
    }
    setBusy(true);
    setStreamError(null);
    setResult(null);
    try {
      setPhaseText('Uploading frame to vision analyzer…');
      await new Promise((r) => setTimeout(r, 350));
      setPhaseText('Analyzing visible edges, debris, hazard colors & motion change…');

      const fd = new FormData();
      fd.append('device_id', deviceId);
      fd.append('node_id', nodeObj.id);
      fd.append('address_label', nodeObj.name);
      fd.append('lat', String(nodeObj.lat));
      fd.append('lng', String(nodeObj.lng));
      fd.append('sensor_impact', String(sensorImpact));
      fd.append('possible_victims', String(victims));
      fd.append('notes', notes || 'Field camera capture');
      fd.append('file', capturedBlob, 'capture.jpg');
      if (prevBlob) fd.append('prev_file', prevBlob, 'prev.jpg');

      const res = await api<Record<string, unknown>>('/api/field-camera/report', {
        method: 'POST',
        body: fd,
      });
      setResult(res);
      onRefresh();
    } catch (e) {
      setStreamError((e as Error).message);
    } finally {
      setBusy(false);
      setPhaseText(null);
    }
  }

  return (
    <div className="space-y-4">
      <div className="rr-card p-4">
        <div className="text-[11px] rr-mono uppercase tracking-wider text-cyan-400">
          CAMERA MONITORING & FIELD CAPTURE
        </div>
        <h2 className="text-lg font-bold text-white flex items-center gap-2">
          <Smartphone className="w-5 h-5 text-cyan-400" /> Analyze Real Camera Frame
        </h2>
        <p className="text-xs text-slate-400 mt-0.5">
          Engine: <span className="rr-mono text-cyan-300">{cvEngine}</span> • A real captured photo is strictly required. Calm images return <b>No Accident Detected</b>.
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="rr-card p-4 space-y-3 text-xs">
          <div className="grid grid-cols-2 gap-2">
            <label className="space-y-1">
              <span className="text-slate-400">Registered Camera</span>
              <select
                value={deviceId}
                onChange={(e) => {
                  const cid = e.target.value;
                  setDeviceId(cid);
                  const found = registeredCameras.find((c) => c.id === cid);
                  if (found) setNodeId(found.node_id);
                }}
                className="w-full bg-[#0b1320] border border-[#223043] rounded-lg px-2 py-1.5 text-white rr-mono"
              >
                {registeredCameras.map((c) => (
                  <option key={c.id} value={c.id}>{c.id} — {c.name}</option>
                ))}
              </select>
            </label>
            <label className="space-y-1">
              <span className="text-slate-400">Location Junction</span>
              <select
                value={nodeId}
                onChange={(e) => setNodeId(e.target.value)}
                className="w-full bg-[#0b1320] border border-[#223043] rounded-lg px-2 py-1.5 text-white"
              >
                {roadNodes.map((n) => (
                  <option key={n.id} value={n.id}>{n.name}</option>
                ))}
              </select>
            </label>
          </div>

          <div className="relative rounded-xl overflow-hidden bg-[#070d16] border border-[#223043] aspect-video flex items-center justify-center">
            <video ref={videoRef} playsInline muted className={`w-full h-full object-cover ${streamActive ? 'block' : 'hidden'}`} />
            {!streamActive && previewUrl && (
              <img src={previewUrl} alt="Captured frame" className="w-full h-full object-cover" />
            )}
            {!streamActive && !previewUrl && (
              <div className="text-center p-4 text-slate-400 space-y-1">
                <Camera className="w-8 h-8 mx-auto text-slate-500" />
                <div>No image captured yet. Take a photo to begin analysis.</div>
              </div>
            )}
          </div>

          <div className="flex flex-wrap gap-2">
            <label className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-cyan-500/20 border border-cyan-500/40 text-cyan-200 font-semibold cursor-pointer hover:bg-cyan-500/30">
              <Camera className="w-3.5 h-3.5" /> Take Photo (Phone Camera)
              <input
                type="file"
                accept="image/*"
                capture="environment"
                className="hidden"
                onChange={(e) => onFilePicked(e.target.files?.[0] || null)}
              />
            </label>

            {!streamActive ? (
              <button onClick={startCamera} className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-[#101a2a] border border-[#223043] text-slate-200">
                <Video className="w-3.5 h-3.5" /> Live Stream (HTTPS)
              </button>
            ) : (
              <>
                <button onClick={snapFrame} className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-emerald-500/20 border border-emerald-500/40 text-emerald-200 font-semibold">
                  <Camera className="w-3.5 h-3.5" /> Snap Frame
                </button>
                <button onClick={stopCamera} className="flex items-center gap-1.5 px-3 py-2 rounded-lg border border-[#223043] text-slate-300">
                  <VideoOff className="w-3.5 h-3.5" /> Stop
                </button>
              </>
            )}
          </div>

          {streamError && (
            <div className="p-2.5 rounded-lg bg-amber-500/10 border border-amber-500/30 text-amber-200">{streamError}</div>
          )}

          <div className="grid grid-cols-2 gap-2">
            <label className="space-y-1">
              <span className="text-slate-400">Visible Victims (est.)</span>
              <input type="number" min={1} max={15} value={victims} onChange={(e) => setVictims(Number(e.target.value))} className="w-full bg-[#0b1320] border border-[#223043] rounded-lg px-2 py-1.5 text-white" />
            </label>
            <label className="flex items-center gap-2 mt-5 cursor-pointer text-amber-200">
              <input type="checkbox" checked={sensorImpact} onChange={(e) => setSensorImpact(e.target.checked)} className="accent-amber-400" />
              Confirm hardware impact sensor
            </label>
          </div>
          <input value={notes} onChange={(e) => setNotes(e.target.value)} className="w-full bg-[#0b1320] border border-[#223043] rounded-lg px-2.5 py-1.5 text-white" placeholder="Optional operator observation" />

          <button
            disabled={busy || !capturedBlob}
            onClick={sendCapture}
            className="w-full py-2.5 rounded-lg bg-[#ff464f] hover:bg-[#ff5a62] disabled:opacity-40 disabled:cursor-not-allowed text-white font-bold flex items-center justify-center gap-2"
          >
            <Zap className="w-4 h-4" />
            {busy ? phaseText || 'Analyzing…' : capturedBlob ? `Analyze Frame from ${deviceId}` : 'Capture a Photo First'}
          </button>
          <p className="text-[10px] text-slate-500">
            Visual analysis estimates surface cues only and cannot diagnose internal injuries. Single uncorroborated captures never auto-dispatch ambulances.
          </p>
        </div>

        <div className="space-y-4">
          {result && (
            <div
              className={`rr-card p-4 text-xs space-y-2 border ${
                result.accident_detected === false
                  ? 'border-slate-500/40'
                  : result.auto_dispatched
                  ? 'border-emerald-500/50'
                  : 'border-amber-500/40'
              }`}
            >
              <div className="font-bold text-white flex items-center gap-2">
                {result.accident_detected === false ? (
                  <ShieldAlert className="w-4 h-4 text-slate-300" />
                ) : (
                  <CheckCircle2 className={`w-4 h-4 ${result.auto_dispatched ? 'text-emerald-400' : 'text-amber-300'}`} />
                )}
                {String(result.message)}
              </div>
              <div className="text-slate-300">
                Visual Confidence: <b>{Math.round(Number((result.cv as Record<string, unknown>).confidence) * 100)}%</b> • Motion delta: <b>{String((result.cv as Record<string, unknown>).motion_delta ?? 0)}</b>
              </div>
              <ul className="list-disc list-inside text-slate-400 space-y-0.5">
                {((result.cv as Record<string, unknown>).indicators as string[] | undefined)?.map((ind, i) => (
                  <li key={i}>{ind}</li>
                ))}
              </ul>
              {result.incident_id && result.auto_dispatched ? (
                <button
                  onClick={() => onOpenCommand(String(result.incident_id))}
                  className="px-3 py-1.5 rounded-lg bg-emerald-500/20 border border-emerald-500/40 text-emerald-300 font-semibold"
                >
                  Open Live Tracking Map →
                </button>
              ) : null}
            </div>
          )}

          <div className="rr-card p-4 space-y-2 text-xs">
            <div className="font-bold text-sm text-white">Recent Camera Events ({cameraEvents.length})</div>
            {cameraEvents.length === 0 ? (
              <div className="text-slate-500 py-3">No camera-triggered incidents recorded yet.</div>
            ) : (
              <div className="space-y-1.5 max-h-64 overflow-y-auto">
                {cameraEvents.map((ev) => (
                  <div key={ev.id} className="p-2 rounded-lg bg-[#0b1320] border border-[#223043] flex justify-between gap-2">
                    <div className="min-w-0">
                      <span className="rr-mono font-bold text-cyan-300">{ev.device_id}</span>{' '}
                      <span className="text-slate-300">→ {ev.incident_id}</span>
                      <div className="text-[10px] text-slate-400 truncate">{ev.summary}</div>
                    </div>
                    <div className="text-right shrink-0">
                      <span className={`text-[10px] rr-mono px-1.5 py-0.5 rounded ${ev.corroborated ? 'bg-emerald-500/20 text-emerald-300' : 'bg-amber-500/20 text-amber-300'}`}>
                        {ev.corroborated ? 'CORROBORATED' : 'VERIFY'}
                      </span>
                      <div className="text-[9px] text-slate-500 mt-0.5">{fmtTime(ev.created_at)}</div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
