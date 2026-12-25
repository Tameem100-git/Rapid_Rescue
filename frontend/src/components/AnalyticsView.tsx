import { BarChart3 } from 'lucide-react';
import type { AnalyticsSummary } from '../types';

export default function AnalyticsView({ analytics }: { analytics: AnalyticsSummary }) {
  const cards = [
    { label: 'Total Incidents Logged', value: analytics.total_incidents, color: 'text-white' },
    { label: 'Avg Dispatch Latency', value: `${analytics.avg_dispatch_latency_sec}s`, color: 'text-cyan-300' },
    { label: 'Avg Estimated Scene ETA', value: `${analytics.avg_eta_scene_min} min`, color: 'text-amber-300' },
    { label: 'Ambulance Utilization', value: `${analytics.ambulance_utilization_pct}%`, color: 'text-emerald-300' },
    { label: 'Detection Precision', value: `${analytics.detection_precision_pct}%`, color: 'text-emerald-300' },
    { label: 'Hospital Acceptances', value: `${analytics.hospital_accepted} / ${analytics.hospital_accepted + analytics.hospital_rejected}`, color: 'text-cyan-300' },
    { label: 'Ack Timeouts / Escalations', value: `${analytics.dispatches_timed_out} / ${analytics.escalated_no_unit}`, color: 'text-red-400' },
    { label: 'Failed / Offline Comms', value: `${analytics.failed_comms} / ${analytics.offline_queued_comms}`, color: 'text-amber-300' },
  ];

  const commsEntries = Object.entries(analytics.notifications_by_status);
  const maxComm = Math.max(1, ...commsEntries.map(([, c]) => c));

  return (
    <div className="space-y-4">
      <div className="rr-card p-4">
        <div className="text-[11px] rr-mono uppercase tracking-wider text-cyan-400">
          09 / OPERATIONAL ANALYTICS
        </div>
        <h2 className="text-lg font-bold text-white flex items-center gap-2">
          <BarChart3 className="w-5 h-5 text-cyan-400" /> Live Metrics Computed From Backend DB
        </h2>
        <p className="text-xs text-slate-400 mt-0.5">
          All numbers are live aggregations from demonstration transactions — zero fabricated charts.
        </p>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {cards.map((c) => (
          <div key={c.label} className="rr-card p-4">
            <div className="text-[10px] rr-mono uppercase tracking-wider text-slate-400">{c.label}</div>
            <div className={`text-2xl font-bold mt-1 ${c.color}`}>{c.value}</div>
          </div>
        ))}
      </div>

      <div className="rr-card p-4 space-y-3">
        <div className="font-bold text-sm text-white">Notification Delivery Breakdown</div>
        {commsEntries.length === 0 ? (
          <div className="text-xs text-slate-400">No notification events recorded yet.</div>
        ) : (
          <div className="space-y-2.5">
            {commsEntries.map(([st, count]) => (
              <div key={st} className="space-y-1">
                <div className="flex justify-between text-xs rr-mono">
                  <span className="text-slate-300">{st}</span>
                  <span className="text-white font-bold">{count}</span>
                </div>
                <div className="h-2.5 rounded-full bg-[#0b1320] overflow-hidden border border-[#223043]">
                  <div
                    className={`h-full rounded-full ${
                      st === 'FAILED'
                        ? 'bg-red-500'
                        : st === 'OFFLINE_STORED'
                        ? 'bg-amber-400'
                        : st === 'ACKNOWLEDGED'
                        ? 'bg-emerald-400'
                        : 'bg-cyan-400'
                    }`}
                    style={{ width: `${(count / maxComm) * 100}%` }}
                  />
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
