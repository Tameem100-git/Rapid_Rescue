import { useState } from 'react';
import { Wifi, WifiOff, MessageSquareWarning, RefreshCw, Database } from 'lucide-react';
import type { NetworkMode, SystemState } from '../types';
import { api, clearLocalOfflineSOS, getLocalOfflineQueue } from '../api';

interface Props {
  state: SystemState;
  onRefresh: () => void;
}

export default function OfflineView({ state, onRefresh }: Props) {
  const [busy, setBusy] = useState(false);
  const [syncMsg, setSyncMsg] = useState<string | null>(null);
  const localQueue = getLocalOfflineQueue();

  const serverQueued = state.notifications.filter((n) =>
    ['OFFLINE_STORED', 'FAILED'].includes(n.status)
  );

  async function setMode(mode: NetworkMode) {
    setBusy(true);
    setSyncMsg(null);
    try {
      await api('/api/system/network-mode', {
        method: 'POST',
        body: JSON.stringify({ mode }),
      });
      onRefresh();
    } finally {
      setBusy(false);
    }
  }

  async function syncAll() {
    setBusy(true);
    setSyncMsg(null);
    try {
      // Flush browser-local offline SOS items first if online/sms
      let browserFlushed = 0;
      if (state.network_mode !== 'offline' && localQueue.length > 0) {
        for (const item of localQueue) {
          await api('/api/bystander/sos', {
            method: 'POST',
            body: JSON.stringify(item.payload),
          });
          browserFlushed++;
        }
        clearLocalOfflineSOS();
      }
      const res = await api<{ flushed: number; remaining: number; network_mode: string }>('/api/system/sync', {
        method: 'POST',
      });
      setSyncMsg(
        `Sync complete (${res.network_mode}): flushed ${res.flushed} server alert(s) and ${browserFlushed} local browser SOS item(s). Remaining queued: ${res.remaining}.`
      );
      onRefresh();
    } catch (e) {
      setSyncMsg((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="rr-card p-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="text-[11px] rr-mono uppercase tracking-wider text-cyan-400">
            08 / OFFLINE & LOW-NETWORK OPERATIONS
          </div>
          <h2 className="text-lg font-bold text-white">Store-and-Forward, SMS Fallback & Cached Map</h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Never displays false delivery confirmation when connectivity fails. Offline mode switches map to cached vector graph.
          </p>
        </div>
        <button
          disabled={busy}
          onClick={syncAll}
          className="flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-bold bg-emerald-500/20 border border-emerald-500/40 text-emerald-300 hover:bg-emerald-500/30"
        >
          <RefreshCw className="w-3.5 h-3.5" /> Sync Pending Queue
        </button>
      </div>

      {syncMsg && (
        <div className="p-3 rounded-xl bg-cyan-500/10 border border-cyan-500/30 text-cyan-200 text-xs">{syncMsg}</div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        {[
          {
            mode: 'online' as NetworkMode,
            title: 'Full Online',
            icon: Wifi,
            desc: 'Push, SMS, Voice, In-App WebSockets & OSM dark tiles active.',
            col: 'border-emerald-500/60 bg-emerald-500/10 text-emerald-300',
          },
          {
            mode: 'sms_only' as NetworkMode,
            title: 'No Internet / SMS Only',
            icon: MessageSquareWarning,
            desc: 'Push/Voice fail honestly; compact <=160 char cellular SMS payload sent.',
            col: 'border-amber-500/60 bg-amber-500/10 text-amber-300',
          },
          {
            mode: 'offline' as NetworkMode,
            title: 'No Connectivity (Offline)',
            icon: WifiOff,
            desc: 'Local storage & cached vector map only. Remote alerts queued, NOT confirmed.',
            col: 'border-red-500/60 bg-red-500/10 text-red-300',
          },
        ].map((card) => {
          const Icon = card.icon;
          const active = state.network_mode === card.mode;
          return (
            <button
              key={card.mode}
              disabled={busy}
              onClick={() => setMode(card.mode)}
              className={`rr-card p-4 text-left space-y-2 border-2 transition ${
                active ? card.col : 'border-[#223043] hover:border-slate-500'
              }`}
            >
              <div className="flex items-center justify-between">
                <Icon className="w-5 h-5" />
                {active && <span className="rr-mono text-[10px] font-bold px-2 py-0.5 rounded bg-black/30">ACTIVE</span>}
              </div>
              <div className="font-bold text-white text-sm">{card.title}</div>
              <div className="text-xs text-slate-300/90">{card.desc}</div>
            </button>
          );
        })}
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
        <div className="rr-card p-4 space-y-2">
          <div className="font-bold text-sm text-white flex items-center gap-2">
            <Database className="w-4 h-4 text-amber-300" /> Server Retry Queue ({serverQueued.length})
          </div>
          {serverQueued.length === 0 ? (
            <div className="text-slate-400">All server alerts synced.</div>
          ) : (
            <div className="space-y-1.5 max-h-60 overflow-y-auto">
              {serverQueued.map((q) => (
                <div key={q.id} className="p-2 rounded-lg bg-[#0b1320] border border-[#223043]">
                  <div className="flex justify-between">
                    <span className="rr-mono text-white">{q.id} • {q.recipient_type}</span>
                    <span className="text-amber-300 rr-mono text-[10px]">{q.status}</span>
                  </div>
                  <div className="text-[10px] text-slate-400 mt-0.5">{q.last_error}</div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="rr-card p-4 space-y-2">
          <div className="font-bold text-sm text-white">Local Browser Storage SOS Queue ({localQueue.length})</div>
          <div className="text-slate-400">
            Cached road network: <b className="text-emerald-300">{state.road_nodes.length} nodes / {state.road_edges.length} road segments</b> stored in memory.
          </div>
          {localQueue.length === 0 ? (
            <div className="text-slate-500">No unsynced local SOS reports stored in this browser.</div>
          ) : (
            localQueue.map((item) => (
              <div key={item.localId} className="p-2 rounded-lg bg-[#0b1320] border border-amber-500/30">
                <div className="font-semibold text-amber-200">{item.payload.address_label}</div>
                <div className="text-[10px] text-slate-400">{item.payload.description}</div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
