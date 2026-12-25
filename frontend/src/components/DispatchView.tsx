import { useState } from 'react';
import { Ambulance, CheckCircle2, Clock, RefreshCw, ShieldCheck, Zap } from 'lucide-react';
import type { SystemState } from '../types';
import { api, statusColor } from '../api';

interface Props {
  state: SystemState;
  onRefresh: () => void;
}

export default function DispatchView({ state, onRefresh }: Props) {
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function act(fn: () => Promise<Record<string, unknown>>) {
    setErr(null);
    setMsg(null);
    setBusy(true);
    try {
      const r = await fn();
      setMsg(JSON.stringify(r, null, 2));
      onRefresh();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="rr-card p-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="text-[11px] rr-mono uppercase tracking-wider text-cyan-400">
            03 / CENTRAL ATOMIC DISPATCH ENGINE
          </div>
          <h2 className="text-lg font-bold text-white">Suitability Scoring, Locking & Escalation</h2>
          <p className="text-xs text-slate-400 mt-0.5">
            SQLite <span className="rr-mono">BEGIN IMMEDIATE</span> + partial unique index prevents double-booking. Zero bidding or commission logic.
          </p>
        </div>
        <button
          disabled={busy}
          onClick={() => act(() => api('/api/dispatch/run-queue', { method: 'POST' }))}
          className="flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-bold bg-cyan-500/20 border border-cyan-500/40 text-cyan-200 hover:bg-cyan-500/30"
        >
          <RefreshCw className="w-3.5 h-3.5" /> Re-evaluate Priority Queue
        </button>
      </div>

      {err && <div className="p-3 rounded-xl bg-red-500/10 border border-red-500/40 text-red-300 text-xs">{err}</div>}
      {msg && (
        <pre className="p-3 rounded-xl bg-[#0b1320] border border-emerald-500/30 text-emerald-200 text-[11px] rr-mono overflow-x-auto max-h-40">
          {msg}
        </pre>
      )}

      {/* Fleet table */}
      <div className="rr-card p-4 overflow-x-auto">
        <div className="flex items-center gap-2 font-bold text-sm text-white mb-3">
          <Ambulance className="w-4 h-4 text-cyan-400" /> Ambulance Fleet ({state.ambulances.length})
        </div>
        <table className="w-full text-xs text-left">
          <thead className="text-[10px] rr-mono uppercase text-slate-400 border-b border-[#223043]">
            <tr>
              <th className="py-2 pr-3">Callsign</th>
              <th className="py-2 pr-3">Network</th>
              <th className="py-2 pr-3">Tier</th>
              <th className="py-2 pr-3">Cap</th>
              <th className="py-2 pr-3">Equipment / Crew</th>
              <th className="py-2 pr-3">Status</th>
              <th className="py-2 pr-3">Incident</th>
              <th className="py-2">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#223043]/60">
            {state.ambulances.map((a) => (
              <tr key={a.id} className="hover:bg-[#101a2a]/60">
                <td className="py-2.5 pr-3 font-bold text-white rr-mono">{a.callsign}</td>
                <td className="py-2.5 pr-3">
                  <span className={`px-2 py-0.5 rounded text-[10px] border ${a.network_type === 'mutual_aid' ? 'text-purple-300 bg-purple-500/10 border-purple-500/30' : 'text-slate-300 bg-slate-500/10 border-slate-500/30'}`}>
                    {a.network_type === 'mutual_aid' ? 'MUTUAL-AID' : 'PRIMARY'}
                  </span>
                </td>
                <td className="py-2.5 pr-3 font-semibold text-cyan-300">{a.capability_tier}</td>
                <td className="py-2.5 pr-3 text-slate-300">{a.patient_capacity}</td>
                <td className="py-2.5 pr-3 text-slate-400 max-w-[260px] truncate" title={a.equipment.join(', ')}>
                  {a.equipment.slice(0, 4).join(', ')}
                </td>
                <td className="py-2.5 pr-3">
                  <span className={`px-2 py-0.5 rounded border text-[10px] rr-mono ${statusColor(a.status)}`}>
                    {a.status}
                  </span>
                </td>
                <td className="py-2.5 pr-3 rr-mono text-slate-300">{a.current_incident_id || '—'}</td>
                <td className="py-2.5">
                  <select
                    value={a.status}
                    onChange={(e) =>
                      act(() =>
                        api(`/api/ambulances/${a.id}/status`, {
                          method: 'POST',
                          body: JSON.stringify({ status: e.target.value }),
                        })
                      )
                    }
                    className="bg-[#0b1320] border border-[#223043] rounded px-1.5 py-1 text-[11px] text-slate-200"
                  >
                    {['AVAILABLE', 'DISPATCHED', 'EN_ROUTE_TO_SCENE', 'ON_SCENE', 'TRANSPORTING', 'AT_HOSPITAL', 'OUT_OF_SERVICE'].map((s) => (
                      <option key={s} value={s}>{s}</option>
                    ))}
                  </select>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Dispatches with full reasoning audit */}
      <div className="rr-card p-4 space-y-3">
        <div className="flex items-center gap-2 font-bold text-sm text-white">
          <ShieldCheck className="w-4 h-4 text-emerald-400" /> Dispatch Decisions & Reasoning ({state.dispatches.length})
        </div>
        {state.dispatches.length === 0 ? (
          <div className="text-xs text-slate-400 py-4 text-center">No dispatches yet. Trigger one from Detection, Bystander SOS, or Scenarios A–K.</div>
        ) : (
          <div className="space-y-3">
            {state.dispatches.map((d) => {
              const canAct = ['RESERVED', 'DISPATCHED'].includes(d.status);
              return (
                <div key={d.id} className="p-3.5 rounded-xl bg-[#0b1320] border border-[#223043] space-y-2 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="rr-mono font-bold text-white">{d.id}</span>
                      <span className="text-slate-400">Incident: <b className="text-cyan-300">{d.incident_id}</b></span>
                      <span className="text-slate-400">Unit: <b className="text-white">{d.ambulance_id}</b></span>
                      <span className="text-slate-400">Score: <b className="text-emerald-300">{d.suitability_score}</b></span>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className={`px-2 py-0.5 rounded border text-[10px] rr-mono ${statusColor(d.status)}`}>{d.status}</span>
                      {canAct && (
                        <>
                          <button
                            disabled={busy}
                            onClick={() => act(() => api(`/api/dispatch/${d.id}/ack`, { method: 'POST' }))}
                            className="flex items-center gap-1 px-2.5 py-1 rounded bg-emerald-500/20 border border-emerald-500/40 text-emerald-300 hover:bg-emerald-500/30"
                          >
                            <CheckCircle2 className="w-3 h-3" /> Acknowledge
                          </button>
                          <button
                            disabled={busy}
                            onClick={() => act(() => api(`/api/dispatch/${d.id}/timeout`, { method: 'POST' }))}
                            className="flex items-center gap-1 px-2.5 py-1 rounded bg-red-500/20 border border-red-500/40 text-red-300 hover:bg-red-500/30"
                          >
                            <Clock className="w-3 h-3" /> Simulate Ack Timeout
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-1">
                    <div className="p-2.5 rounded-lg bg-[#0e1725] border border-[#223043]/80 space-y-1">
                      <div className="font-semibold text-cyan-300 flex items-center gap-1">
                        <Zap className="w-3 h-3" /> Ambulance Selection Reasoning
                      </div>
                      <ul className="list-disc list-inside text-slate-300 space-y-0.5">
                        {d.reasoning.ambulance_selection?.reasons?.map((r, i) => (
                          <li key={i}>{r}</li>
                        ))}
                      </ul>
                    </div>
                    <div className="p-2.5 rounded-lg bg-[#0e1725] border border-[#223043]/80 space-y-1">
                      <div className="font-semibold text-emerald-300">
                        Hospital Selection: {d.reasoning.hospital_selection?.selected || 'NONE (Escalated)'}
                      </div>
                      <ul className="list-disc list-inside text-slate-300 space-y-0.5">
                        {d.reasoning.hospital_selection?.reasons?.map((r, i) => (
                          <li key={i}>{r}</li>
                        ))}
                      </ul>
                      {d.reasoning.hospital_selection?.rejected && d.reasoning.hospital_selection.rejected.length > 0 && (
                        <div className="text-[10px] text-amber-300/90 pt-1">
                          <b>Rejected ({d.reasoning.hospital_selection.rejected.length}):</b>{' '}
                          {d.reasoning.hospital_selection.rejected.map((x) => `${x.name} [${x.reasons.join('; ')}]`).join(' • ')}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
