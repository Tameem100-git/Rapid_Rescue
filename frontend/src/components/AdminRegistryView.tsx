import { useState } from 'react';
import { Camera, KeyRound, Phone, Save, Trash2, Building2 } from 'lucide-react';
import type { SystemState } from '../types';
import { api } from '../api';

interface Props {
  state: SystemState;
  onRefresh: () => void;
}

export default function AdminRegistryView({ state, onRefresh }: Props) {
  const [camName, setCamName] = useState('');
  const [camType, setCamType] = useState<'cctv' | 'mobile' | 'roadside'>('cctv');
  const [camNode, setCamNode] = useState(state.road_nodes[0]?.id || 'N_MG');
  const [camMsg, setCamMsg] = useState<string | null>(null);

  const [codeRole, setCodeRole] = useState('ambulance_driver');
  const [newCode, setNewCode] = useState('');
  const [codeMsg, setCodeMsg] = useState<string | null>(null);

  const [ambDraft, setAmbDraft] = useState<Record<string, { name: string; phone: string }>>({});
  const [hospDraft, setHospDraft] = useState<Record<string, { phone: string; email: string }>>({});
  const [err, setErr] = useState<string | null>(null);

  async function addCamera(e: React.FormEvent) {
    e.preventDefault();
    setErr(null);
    setCamMsg(null);
    try {
      const r = await api<{ id: string }>('/api/registry/cameras', {
        method: 'POST',
        body: JSON.stringify({ name: camName, camera_type: camType, node_id: camNode }),
      });
      setCamMsg(`Registered camera ${r.id} in database.`);
      setCamName('');
      onRefresh();
    } catch (ex) {
      setErr((ex as Error).message);
    }
  }

  async function removeCamera(id: string) {
    setErr(null);
    try {
      await api(`/api/registry/cameras/${id}`, { method: 'DELETE' });
      onRefresh();
    } catch (ex) {
      setErr((ex as Error).message);
    }
  }

  async function saveDriver(id: string, fallbackName: string, fallbackPhone: string) {
    setErr(null);
    const d = ambDraft[id] || { name: fallbackName, phone: fallbackPhone };
    try {
      await api(`/api/registry/ambulances/${id}/contact`, {
        method: 'PATCH',
        body: JSON.stringify({ driver_name: d.name, driver_phone: d.phone }),
      });
      setCamMsg(`Saved driver phone for ${id}.`);
      onRefresh();
    } catch (ex) {
      setErr((ex as Error).message);
    }
  }

  async function saveHospital(id: string, fallbackPhone: string, fallbackEmail: string) {
    setErr(null);
    const d = hospDraft[id] || { phone: fallbackPhone, email: fallbackEmail };
    try {
      await api(`/api/registry/hospitals/${id}/contact`, {
        method: 'PATCH',
        body: JSON.stringify({ emergency_phone: d.phone, er_email: d.email }),
      });
      setCamMsg(`Saved ER contact for ${id}.`);
      onRefresh();
    } catch (ex) {
      setErr((ex as Error).message);
    }
  }

  async function rotateCode(e: React.FormEvent) {
    e.preventDefault();
    setErr(null);
    setCodeMsg(null);
    try {
      await api(`/api/admin/security-codes/${codeRole}`, {
        method: 'PATCH',
        body: JSON.stringify({ new_code: newCode }),
      });
      setCodeMsg(`Security code for '${codeRole}' updated & hashed in database.`);
      setNewCode('');
    } catch (ex) {
      setErr((ex as Error).message);
    }
  }

  return (
    <div className="space-y-4">
      <div className="rr-card p-4 border-cyan-500/30">
        <div className="text-[11px] rr-mono uppercase tracking-wider text-cyan-400">
          ADMINISTRATOR REGISTRY & SECURITY CONTROL
        </div>
        <h2 className="text-lg font-bold text-white">Cameras, Driver Numbers, Hospital Contacts & Role Codes</h2>
        <p className="text-xs text-slate-400 mt-0.5">
          Only authenticated Administrators can modify registry records or rotate access codes. All changes are recorded in the audit log.
        </p>
      </div>

      {err && <div className="p-3 rounded-xl bg-red-500/10 border border-red-500/40 text-red-300 text-xs">{err}</div>}
      {camMsg && <div className="p-2.5 rounded-xl bg-emerald-500/10 border border-emerald-500/40 text-emerald-300 text-xs">{camMsg}</div>}

      {/* 1. Security Codes */}
      <form onSubmit={rotateCode} className="rr-card p-4 space-y-3 text-xs">
        <div className="font-bold text-sm text-white flex items-center gap-2">
          <KeyRound className="w-4 h-4 text-amber-300" /> Modify Role Security Codes
        </div>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
          <select value={codeRole} onChange={(e) => setCodeRole(e.target.value)} className="bg-[#0b1320] border border-[#223043] rounded-lg px-2.5 py-2 text-white">
            <option value="admin">Administrator Code</option>
            <option value="ambulance_driver">Ambulance Driver Code</option>
            <option value="hospital_admin">Hospital ER Code</option>
            <option value="police">Traffic Police Code</option>
          </select>
          <input required minLength={4} value={newCode} onChange={(e) => setNewCode(e.target.value)} placeholder="New security code (min 4 chars)" className="bg-[#0b1320] border border-[#223043] rounded-lg px-2.5 py-2 text-white" />
          <button className="px-4 py-2 rounded-lg bg-amber-500/20 border border-amber-500/40 text-amber-200 font-bold hover:bg-amber-500/30">
            Update Security Code
          </button>
        </div>
        {codeMsg && <div className="text-emerald-300">{codeMsg}</div>}
      </form>

      {/* 2. Registered Cameras */}
      <div className="rr-card p-4 space-y-3 text-xs">
        <div className="font-bold text-sm text-white flex items-center gap-2">
          <Camera className="w-4 h-4 text-cyan-400" /> Registered Cameras ({state.registered_cameras?.length || 0})
        </div>
        <form onSubmit={addCamera} className="grid grid-cols-1 md:grid-cols-4 gap-2">
          <input required value={camName} onChange={(e) => setCamName(e.target.value)} placeholder="Camera name (e.g. Silk Board North)" className="bg-[#0b1320] border border-[#223043] rounded-lg px-2.5 py-2 text-white" />
          <select value={camType} onChange={(e) => setCamType(e.target.value as 'cctv' | 'mobile' | 'roadside')} className="bg-[#0b1320] border border-[#223043] rounded-lg px-2.5 py-2 text-white">
            <option value="cctv">Traffic CCTV</option>
            <option value="mobile">Mobile Field Camera</option>
            <option value="roadside">Roadside SOS Unit</option>
          </select>
          <select value={camNode} onChange={(e) => setCamNode(e.target.value)} className="bg-[#0b1320] border border-[#223043] rounded-lg px-2.5 py-2 text-white">
            {state.road_nodes.map((n) => (
              <option key={n.id} value={n.id}>{n.name}</option>
            ))}
          </select>
          <button className="px-4 py-2 rounded-lg bg-cyan-500/20 border border-cyan-500/40 text-cyan-200 font-bold hover:bg-cyan-500/30">
            + Add Camera
          </button>
        </form>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
          {(state.registered_cameras || []).map((c) => (
            <div key={c.id} className="p-2.5 rounded-lg bg-[#0b1320] border border-[#223043] flex items-center justify-between gap-2">
              <div>
                <div className="font-bold text-white rr-mono">{c.id} <span className="text-cyan-300 font-normal uppercase text-[10px]">[{c.camera_type}]</span></div>
                <div className="text-slate-400">{c.name} • {c.node_id}</div>
              </div>
              <button onClick={() => removeCamera(c.id)} className="p-1.5 rounded text-red-400 hover:bg-red-500/15" title="Remove camera">
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>
          ))}
        </div>
      </div>

      {/* 3. Ambulance Driver Phone Numbers */}
      <div className="rr-card p-4 space-y-2.5 text-xs">
        <div className="font-bold text-sm text-white flex items-center gap-2">
          <Phone className="w-4 h-4 text-emerald-400" /> Ambulance Driver Directory (DB Contacts)
        </div>
        {state.ambulances.map((a) => {
          const d = ambDraft[a.id] || { name: a.driver_name || '', phone: a.driver_phone || '' };
          return (
            <div key={a.id} className="grid grid-cols-1 md:grid-cols-[120px_1fr_1fr_auto] gap-2 items-center p-2 rounded-lg bg-[#0b1320] border border-[#223043]">
              <span className="rr-mono font-bold text-cyan-300">{a.callsign}</span>
              <input value={d.name} onChange={(e) => setAmbDraft({ ...ambDraft, [a.id]: { ...d, name: e.target.value } })} placeholder="Driver name" className="bg-[#0e1725] border border-[#223043] rounded px-2 py-1 text-white" />
              <input value={d.phone} onChange={(e) => setAmbDraft({ ...ambDraft, [a.id]: { ...d, phone: e.target.value } })} placeholder="Phone number" className="bg-[#0e1725] border border-[#223043] rounded px-2 py-1 text-white" />
              <button onClick={() => saveDriver(a.id, a.driver_name || '', a.driver_phone || '')} className="px-2.5 py-1 rounded bg-emerald-500/20 border border-emerald-500/40 text-emerald-300 flex items-center gap-1">
                <Save className="w-3 h-3" /> Save
              </button>
            </div>
          );
        })}
      </div>

      {/* 4. Hospital Emergency Contacts */}
      <div className="rr-card p-4 space-y-2.5 text-xs">
        <div className="font-bold text-sm text-white flex items-center gap-2">
          <Building2 className="w-4 h-4 text-amber-300" /> Hospital Emergency Desk Contacts
        </div>
        {state.hospitals.map((h) => {
          const d = hospDraft[h.id] || { phone: h.emergency_phone || '', email: h.er_email || '' };
          return (
            <div key={h.id} className="grid grid-cols-1 md:grid-cols-[200px_1fr_1fr_auto] gap-2 items-center p-2 rounded-lg bg-[#0b1320] border border-[#223043]">
              <span className="font-bold text-white truncate">{h.name}</span>
              <input value={d.phone} onChange={(e) => setHospDraft({ ...hospDraft, [h.id]: { ...d, phone: e.target.value } })} placeholder="ER phone" className="bg-[#0e1725] border border-[#223043] rounded px-2 py-1 text-white" />
              <input value={d.email} onChange={(e) => setHospDraft({ ...hospDraft, [h.id]: { ...d, email: e.target.value } })} placeholder="ER email" className="bg-[#0e1725] border border-[#223043] rounded px-2 py-1 text-white" />
              <button onClick={() => saveHospital(h.id, h.emergency_phone || '', h.er_email || '')} className="px-2.5 py-1 rounded bg-emerald-500/20 border border-emerald-500/40 text-emerald-300 flex items-center gap-1">
                <Save className="w-3 h-3" /> Save
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}
