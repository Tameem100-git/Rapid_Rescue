import { useState } from 'react';
import { Ambulance, CheckCircle2, Navigation } from 'lucide-react';
import type { SystemState } from '../types';
import { api, statusColor } from '../api';
import CommandMap from './CommandMap';

export default function DriverPortalView({ state, onRefresh }: { state: SystemState; onRefresh: () => void }) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  const activeIncidents = state.priority_queue.filter((i) => i.assigned_ambulance_id);
  const focused = activeIncidents[0] || null;

  async function advance(id: string) {
    setBusy(true);
    setMsg(null);
    try {
      const r = await api<{ message: string }>(`/api/incidents/${id}/advance-step`, { method: 'POST' });
      setMsg(r.message);
      onRefresh();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="rr-card p-4 border-amber-500/40 bg-amber-500/5">
        <div className="text-[11px] rr-mono uppercase tracking-wider text-amber-300">
          AMBULANCE DRIVER MOBILE TERMINAL
        </div>
        <h2 className="text-lg font-bold text-white flex items-center gap-2">
          <Ambulance className="w-5 h-5 text-amber-300" /> Active Missions & Turn-by-Turn Navigation
        </h2>
      </div>

      {msg && (
        <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/40 text-emerald-300 text-xs">{msg}</div>
      )}

      {activeIncidents.length === 0 ? (
        <div className="rr-card p-8 text-center text-slate-400 text-sm">
          No active ambulance dispatches right now. Stand by for incoming alerts.
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-[360px_1fr] gap-4">
          <div className="space-y-3">
            {activeIncidents.map((inc) => (
              <div key={inc.id} className="rr-card p-4 space-y-2.5 text-xs border-amber-500/30">
                <div className="flex justify-between items-center">
                  <span className="rr-mono font-bold text-white">{inc.id}</span>
                  <span className={`px-2 py-0.5 rounded border text-[10px] rr-mono ${statusColor(inc.status)}`}>
                    {inc.status}
                  </span>
                </div>
                <div className="text-sm font-bold text-white">{inc.address_label}</div>
                <div className="text-slate-300">
                  Severity: <b className="text-red-400">{inc.severity}</b> • Victims: <b>{inc.possible_victims}</b>
                </div>
                <div className="text-slate-400">
                  Destination Hospital: <b className="text-emerald-300">{inc.assigned_hospital_id || 'Pending'}</b>
                </div>
                {inc.stage1_route?.eta_min !== undefined && (
                  <div className="flex items-center gap-1.5 text-cyan-300 font-semibold">
                    <Navigation className="w-3.5 h-3.5" /> Scene ETA: {inc.stage1_route?.eta_min} min ({inc.stage1_route?.distance_km} km)
                  </div>
                )}
                <button
                  disabled={busy}
                  onClick={() => advance(inc.id)}
                  className="w-full py-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-bold flex items-center justify-center gap-1.5"
                >
                  <CheckCircle2 className="w-4 h-4" />
                  {inc.status === 'DISPATCHED'
                    ? 'Accept & Start Route'
                    : inc.status === 'AMBULANCE_ACKED'
                    ? 'Mark Arrived On Scene'
                    : inc.status === 'ON_SCENE'
                    ? 'Start Transport to Hospital'
                    : inc.status === 'TRANSPORTING'
                    ? 'Mark Arrived At Hospital'
                    : 'Complete ER Handover'}
                </button>
              </div>
            ))}
          </div>

          <CommandMap
            incidents={state.incidents}
            ambulances={state.ambulances}
            hospitals={state.hospitals}
            roadNodes={state.road_nodes}
            roadEdges={state.road_edges}
            selectedIncidentId={focused?.id || null}
            offlineMode={state.network_mode === 'offline'}
            heightClass="h-[440px]"
          />
        </div>
      )}
    </div>
  );
}
