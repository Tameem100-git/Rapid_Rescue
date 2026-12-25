import { useState } from 'react';
import { Bell, CheckCircle2, RefreshCw } from 'lucide-react';
import type { NotificationItem } from '../types';
import { api, fmtTime, statusColor } from '../api';

interface Props {
  notifications: NotificationItem[];
  onRefresh: () => void;
}

export default function CommsView({ notifications, onRefresh }: Props) {
  const [filter, setFilter] = useState<string>('all');
  const [busy, setBusy] = useState(false);

  const items = filter === 'all' ? notifications : notifications.filter((n) => n.recipient_type === filter);

  async function act(path: string) {
    setBusy(true);
    try {
      await api(path, { method: 'POST' });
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
            07 / COMMUNICATION CENTRE
          </div>
          <h2 className="text-lg font-bold text-white">Stakeholder Alerts & Delivery Truth Log</h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Never reports "delivered" unless confirmed by the provider adapter. Mock adapters active in DEMO mode.
          </p>
        </div>
        <div className="flex flex-wrap gap-1.5 text-xs">
          {['all', 'hospital', 'ambulance', 'police', 'family', 'regional_control'].map((t) => (
            <button
              key={t}
              onClick={() => setFilter(t)}
              className={`px-2.5 py-1 rounded-lg border capitalize ${
                filter === t
                  ? 'bg-cyan-500/20 border-cyan-500/50 text-cyan-200'
                  : 'bg-[#0b1320] border-[#223043] text-slate-400 hover:text-white'
              }`}
            >
              {t.replace('_', ' ')}
            </button>
          ))}
        </div>
      </div>

      <div className="rr-card p-4 space-y-2.5">
        <div className="flex items-center gap-2 font-bold text-sm text-white">
          <Bell className="w-4 h-4 text-amber-300" /> Messages ({items.length})
        </div>
        {items.length === 0 ? (
          <div className="text-xs text-slate-400 py-6 text-center">No alerts in this category yet.</div>
        ) : (
          <div className="space-y-2">
            {items.map((n) => (
              <div key={n.id} className="p-3 rounded-xl bg-[#0b1320] border border-[#223043] text-xs space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rr-mono font-bold text-white">{n.id}</span>
                    <span className="px-2 py-0.5 rounded bg-slate-700/40 text-slate-200 uppercase text-[10px] rr-mono">
                      {n.recipient_type}
                    </span>
                    <span className="text-slate-300 font-semibold">{n.recipient_target}</span>
                    <span className="rr-mono text-[10px] text-cyan-300">{n.channel.toUpperCase()}</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className={`px-2 py-0.5 rounded border text-[10px] rr-mono ${statusColor(n.status)}`}>
                      {n.status}
                    </span>
                    {n.status === 'DELIVERED' && (
                      <button
                        disabled={busy}
                        onClick={() => act(`/api/notifications/${n.id}/ack`)}
                        className="flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-500/20 border border-emerald-500/40 text-emerald-300"
                      >
                        <CheckCircle2 className="w-3 h-3" /> Ack
                      </button>
                    )}
                    {['FAILED', 'OFFLINE_STORED'].includes(n.status) && (
                      <button
                        disabled={busy}
                        onClick={() => act(`/api/notifications/${n.id}/retry`)}
                        className="flex items-center gap-1 px-2 py-0.5 rounded bg-amber-500/20 border border-amber-500/40 text-amber-200"
                      >
                        <RefreshCw className="w-3 h-3" /> Retry
                      </button>
                    )}
                  </div>
                </div>
                {n.payload.sms_compact ? (
                  <div className="rr-mono text-[10px] text-cyan-200/80 bg-[#0e1725] px-2 py-1 rounded border border-[#223043]/80">
                    SMS: {String(n.payload.sms_compact)}
                  </div>
                ) : null}
                {n.last_error && <div className="text-[11px] text-red-400">Error: {n.last_error}</div>}
                <div className="text-[10px] text-slate-500">
                  Incident {n.incident_id} • Provider: {n.provider_name} • Attempts: {n.attempts} • {fmtTime(n.updated_at)}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
