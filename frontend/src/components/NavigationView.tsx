import { useState } from 'react';
import { Navigation, AlertTriangle, Ban } from 'lucide-react';
import type { SystemState } from '../types';
import { api } from '../api';
import CommandMap from './CommandMap';

interface Props {
  state: SystemState;
  selectedIncidentId: string | null;
  onSelectIncident: (id: string) => void;
  onRefresh: () => void;
}

export default function NavigationView({ state, selectedIncidentId, onSelectIncident, onRefresh }: Props) {
  const [busy, setBusy] = useState(false);
  const focused = state.priority_queue.find((i) => i.id === selectedIncidentId) || state.priority_queue[0] || null;

  async function updateEdge(id: number, body: Record<string, unknown>) {
    setBusy(true);
    try {
      await api(`/api/routing/edge/${id}`, { method: 'POST', body: JSON.stringify(body) });
      onRefresh();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="rr-card p-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="text-[11px] rr-mono uppercase tracking-wider text-cyan-400">
            05 / AMBULANCE NAVIGATION & TRAFFIC
          </div>
          <h2 className="text-lg font-bold text-white">Stage 1 & Stage 2 Travel-Time Optimization</h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Fastest practical route with traffic congestion & closures. Does NOT assume automatic traffic-signal preemption.
          </p>
        </div>
        {state.priority_queue.length > 0 && (
          <select
            value={focused?.id || ''}
            onChange={(e) => onSelectIncident(e.target.value)}
            className="bg-[#0b1320] border border-[#223043] rounded-lg px-3 py-1.5 text-xs text-white"
          >
            {state.priority_queue.map((i) => (
              <option key={i.id} value={i.id}>{i.id} — {i.address_label}</option>
            ))}
          </select>
        )}
      </div>

      <CommandMap
        incidents={state.incidents}
        ambulances={state.ambulances}
        hospitals={state.hospitals}
        roadNodes={state.road_nodes}
        roadEdges={state.road_edges}
        selectedIncidentId={focused?.id || null}
        onSelectIncident={onSelectIncident}
        offlineMode={state.network_mode === 'offline'}
        heightClass="h-[400px]"
      />

      {focused && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
          <RouteCard title="Stage 1: Ambulance → Incident" accent="text-cyan-300" route={focused.stage1_route} />
          <RouteCard title="Stage 2: Incident → Selected Hospital" accent="text-emerald-300" route={focused.stage2_route} />
        </div>
      )}

      {/* Road traffic / closure controls */}
      <div className="rr-card p-4 space-y-3">
        <div className="flex items-center gap-2 font-bold text-sm text-white">
          <Navigation className="w-4 h-4 text-amber-300" /> Live Traffic Congestion & Road Closures (Simulated)
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2.5 text-xs">
          {state.road_edges.slice(0, 15).map((e) => (
            <div key={e.id} className="p-2.5 rounded-xl bg-[#0b1320] border border-[#223043] space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-white truncate">{e.road_name}</span>
                <button
                  disabled={busy}
                  onClick={() => updateEdge(e.id, { is_closed: !e.is_closed, closure_reason: !e.is_closed ? 'Simulated accident block' : '' })}
                  className={`flex items-center gap-1 px-2 py-0.5 rounded border text-[10px] rr-mono ${
                    e.is_closed
                      ? 'bg-red-500/20 border-red-500/50 text-red-300'
                      : 'bg-[#101a2a] border-[#223043] text-slate-300 hover:border-red-500/40'
                  }`}
                >
                  <Ban className="w-3 h-3" /> {e.is_closed ? 'CLOSED' : 'Open'}
                </button>
              </div>
              <div className="flex items-center gap-2">
                <span className="text-[10px] text-slate-400 rr-mono w-16">{e.traffic_factor.toFixed(2)}x</span>
                <input
                  type="range"
                  min={0.9}
                  max={3.5}
                  step={0.15}
                  value={e.traffic_factor}
                  onChange={(ev) => updateEdge(e.id, { traffic_factor: Number(ev.target.value) })}
                  className="flex-1 accent-amber-400"
                />
                <span className="text-[10px] text-slate-500">{e.distance_km}km</span>
              </div>
            </div>
          ))}
        </div>
        <div className="flex items-center gap-1.5 text-[11px] text-amber-200/90">
          <AlertTriangle className="w-3.5 h-3.5" />
          Changing traffic or closing a road immediately recalculates Stage 1 & Stage 2 routes on the backend.
        </div>
      </div>
    </div>
  );
}

function RouteCard({ title, accent, route }: { title: string; accent: string; route: SystemState['incidents'][0]['stage1_route'] }) {
  return (
    <div className="rr-card p-4 space-y-2">
      <div className={`font-bold text-sm ${accent}`}>{title}</div>
      {!route ? (
        <div className="text-slate-400">No route assigned yet.</div>
      ) : !route.reachable ? (
        <div className="text-red-400 font-semibold">{route.error}</div>
      ) : (
        <>
          <div className="flex flex-wrap gap-3 text-slate-200">
            <span>ETA: <b className={accent}>{route.eta_min} min</b></span>
            <span>Distance: <b>{route.distance_km} km</b></span>
            <span>Traffic: <b>{route.congestion}</b></span>
          </div>
          {route.shortest_vs_fastest_note && (
            <div className="text-[11px] text-cyan-200/80">{route.shortest_vs_fastest_note}</div>
          )}
          <div className="text-[11px] text-slate-400">
            Path: {route.segments?.map((s) => s.road_name).join(' → ')}
          </div>
          {route.alternatives && route.alternatives.length > 0 && (
            <div className="text-[10px] text-slate-500 pt-1 border-t border-[#223043]">
              Alternatives compared: {route.alternatives.map((a) => `${a.label} (${a.eta_min}m / ${a.distance_km}km)`).join(' • ')}
            </div>
          )}
          <div className="text-[10px] text-slate-500">{route.signal_preemption_note}</div>
        </>
      )}
    </div>
  );
}
