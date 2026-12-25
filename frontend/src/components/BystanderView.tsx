import { useState } from 'react';
import { PhoneCall, MapPin, ShieldCheck, AlertTriangle } from 'lucide-react';
import { api, pushLocalOfflineSOS } from '../api';
import type { NetworkMode, RoadNode } from '../types';

interface Props {
  roadNodes: RoadNode[];
  networkMode: NetworkMode;
  onRefresh: () => void;
}

export default function BystanderView({ roadNodes, networkMode, onRefresh }: Props) {
  const [lat, setLat] = useState(12.9716);
  const [lng, setLng] = useState(77.5946);
  const [label, setLabel] = useState('Manual GPS / Near MG Road');
  const [desc, setDesc] = useState('');
  const [victims, setVictims] = useState(1);
  const [anonymous, setAnonymous] = useState(true);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Record<string, unknown> | null>(null);
  const [err, setErr] = useState<string | null>(null);

  function captureGPS() {
    if (!navigator.geolocation) {
      setErr('Geolocation unavailable in this browser — enter or select a landmark manually.');
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLat(Number(pos.coords.latitude.toFixed(5)));
        setLng(Number(pos.coords.longitude.toFixed(5)));
        setLabel('Device GPS Coordinates');
      },
      () => setErr('GPS permission denied — please pick a nearby landmark below.')
    );
  }

  async function sendSOS() {
    setErr(null);
    setResult(null);
    setBusy(true);
    const payload = {
      lat,
      lng,
      address_label: label,
      description: desc || 'One-tap emergency SOS report',
      possible_victims: victims,
      anonymous,
    };
    try {
      const res = await api<Record<string, unknown>>('/api/bystander/sos', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      setResult(res);
      onRefresh();
    } catch (e) {
      // Save locally if unreachable
      pushLocalOfflineSOS({
        localId: `LOCAL-${Date.now()}`,
        queuedAt: new Date().toISOString(),
        payload,
      });
      setErr(`Network error: ${(e as Error).message}. Saved locally in browser queue for retry — CALL official emergency services directly.`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="max-w-xl mx-auto space-y-4">
      <div className="rr-card p-5 text-center space-y-3 border-red-500/30">
        <div className="text-[11px] rr-mono uppercase tracking-wider text-red-400">
          BYSTANDER EMERGENCY INTERFACE • NO REGISTRATION REQUIRED
        </div>
        <h2 className="text-xl font-bold text-white">One-Tap Emergency SOS</h2>
        <p className="text-xs text-slate-400">
          Always call official emergency services (<b className="text-white">112 / 108 / 911</b>) if available. Rate-limited to discourage false reports.
        </p>

        <button
          disabled={busy}
          onClick={sendSOS}
          className="mx-auto w-44 h-44 rounded-full bg-gradient-to-b from-[#ff5a62] to-[#d92630] hover:from-[#ff6b72] hover:to-[#e6303a] text-white font-black text-2xl tracking-wide shadow-[0_0_50px_rgba(255,70,79,0.45)] border-4 border-red-300/40 transition active:scale-95 flex flex-col items-center justify-center gap-1"
        >
          <PhoneCall className="w-8 h-8" />
          {busy ? 'SENDING…' : 'SOS'}
          <span className="text-[10px] font-semibold tracking-widest opacity-90">
            {networkMode === 'offline' ? 'SAVE OFFLINE' : 'TAP TO REPORT'}
          </span>
        </button>

        <a
          href={`sms:112?body=${encodeURIComponent(`SOS RAPID RESCUE | LOC:${lat},${lng} | ${label} | VICTIMS:${victims}`)}`}
          className="inline-block px-4 py-2 rounded-lg text-xs font-semibold bg-amber-500/20 border border-amber-500/40 text-amber-200 hover:bg-amber-500/30"
        >
          No Internet? Send Satellite GPS via Cellular SMS (112)
        </a>

        {networkMode !== 'online' && (
          <div className="p-2.5 rounded-lg bg-amber-500/15 border border-amber-500/40 text-amber-200 text-xs flex items-center gap-2 text-left">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            {networkMode === 'offline'
              ? 'No network connectivity! Report will be stored locally and NOT delivered until connectivity returns.'
              : 'No internet detected — compact cellular SMS fallback will be attempted.'}
          </div>
        )}
      </div>

      <div className="rr-card p-4 space-y-3 text-xs">
        <div className="flex items-center justify-between">
          <span className="font-bold text-white flex items-center gap-1.5">
            <MapPin className="w-4 h-4 text-cyan-400" /> Location & Details
          </span>
          <button
            onClick={captureGPS}
            className="px-2.5 py-1 rounded-lg bg-cyan-500/15 border border-cyan-500/40 text-cyan-200"
          >
            Use Device GPS
          </button>
        </div>

        <select
          value=""
          onChange={(e) => {
            const n = roadNodes.find((r) => r.id === e.target.value);
            if (n) {
              setLat(n.lat);
              setLng(n.lng);
              setLabel(n.name);
            }
          }}
          className="w-full bg-[#0b1320] border border-[#223043] rounded-lg px-2.5 py-2 text-white"
        >
          <option value="">Quick-pick landmark / manual location…</option>
          {roadNodes.map((n) => (
            <option key={n.id} value={n.id}>{n.name}</option>
          ))}
        </select>

        <div className="grid grid-cols-2 gap-2">
          <input value={lat} onChange={(e) => setLat(Number(e.target.value))} type="number" step="0.0001" className="bg-[#0b1320] border border-[#223043] rounded-lg px-2.5 py-1.5 text-white" placeholder="Latitude" />
          <input value={lng} onChange={(e) => setLng(Number(e.target.value))} type="number" step="0.0001" className="bg-[#0b1320] border border-[#223043] rounded-lg px-2.5 py-1.5 text-white" placeholder="Longitude" />
        </div>
        <input value={label} onChange={(e) => setLabel(e.target.value)} className="w-full bg-[#0b1320] border border-[#223043] rounded-lg px-2.5 py-1.5 text-white" placeholder="Location description" />
        <textarea value={desc} onChange={(e) => setDesc(e.target.value)} rows={2} className="w-full bg-[#0b1320] border border-[#223043] rounded-lg px-2.5 py-1.5 text-white" placeholder="Optional: what happened? visible injuries / number of cars" />
        <div className="flex items-center justify-between">
          <label className="flex items-center gap-2 text-slate-300">
            Possible victims:
            <input type="number" min={1} max={20} value={victims} onChange={(e) => setVictims(Number(e.target.value))} className="w-16 bg-[#0b1320] border border-[#223043] rounded px-2 py-1 text-white" />
          </label>
          <label className="flex items-center gap-2 text-slate-300 cursor-pointer">
            <input type="checkbox" checked={anonymous} onChange={(e) => setAnonymous(e.target.checked)} className="accent-cyan-400" />
            Report anonymously
          </label>
        </div>
      </div>

      {err && <div className="p-3 rounded-xl bg-red-500/10 border border-red-500/40 text-red-300 text-xs">{err}</div>}

      {result && (
        <div className="rr-card p-4 border-emerald-500/40 text-xs space-y-2">
          <div className="font-bold text-white flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-emerald-400" /> Report Logged: {String(result.incident_id)}
          </div>
          <div className="text-slate-300">{String(result.message)}</div>
          <div className="text-amber-300 font-semibold">
            Note: Do NOT assume an ambulance is on its way until a responder confirms acknowledgement.
          </div>
          {result.offline_notice ? (
            <div className="p-2 rounded bg-amber-500/10 border border-amber-500/30 text-amber-200">{String(result.offline_notice)}</div>
          ) : null}
          <ul className="list-disc list-inside text-slate-400 space-y-0.5 pt-1">
            {((result.safety_guidance as string[]) || []).map((g, i) => (
              <li key={i}>{g}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
