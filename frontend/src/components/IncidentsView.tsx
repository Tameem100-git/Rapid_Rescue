import { useState } from 'react';
import { ListOrdered, Shield, CheckCircle2, XCircle, Zap } from 'lucide-react';
import type { Severity, SystemState } from '../types';
import { api, fmtTime, severityClasses, statusColor } from '../api';

interface Props {
  state: SystemState;
  onRefresh: () => void;
}

export default function IncidentsView({ state, onRefresh }: Props) {
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  async function run(fn: () => Promise<unknown>, okMsg: string) {
    setBusy(true);
    setFeedback(null);
    try {
      await fn();
      setFeedback(okMsg);
      onRefresh();
    } catch (e) {
      setFeedback((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="rr-card p-4 space-y-2">
        <div className="text-[11px] rr-mono uppercase tracking-wider text-cyan-400">
          06 / INCIDENT MANAGEMENT & AUDIT TRAIL
        </div>
        <h2 className="text-lg font-bold text-white">Multi-Accident Clinical Priority Queue</h2>
        <div className="text-xs text-slate-300 p-2.5 rounded-lg bg-[#0b1320] border border-[#223043]">
          <b className="text-amber-300">Tie-breaking policy:</b> {state.tie_breaking_policy}
        </div>
      </div>

      {feedback && (
        <div className="p-2.5 rounded-lg bg-cyan-500/10 border border-cyan-500/30 text-cyan-200 text-xs">{feedback}</div>
      )}

      {/* Priority Queue */}
      <div className="rr-card p-4 space-y-3">
        <div className="flex items-center gap-2 font-bold text-sm text-white">
          <ListOrdered className="w-4 h-4 text-red-400" /> Active Incidents ({state.priority_queue.length})
        </div>
        {state.priority_queue.length === 0 ? (
          <div className="text-xs text-slate-400 py-4 text-center">No active incidents in the queue.</div>
        ) : (
          <div className="space-y-2.5">
            {state.priority_queue.map((inc) => (
              <div key={inc.id} className="p-3.5 rounded-xl bg-[#0b1320] border border-[#223043] space-y-2 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="px-2 py-0.5 rounded bg-slate-700/50 text-white rr-mono font-bold">
                      Rank #{inc.queue_rank}
                    </span>
                    <span className="rr-mono font-bold text-cyan-300">{inc.id}</span>
                    <span className={`px-2 py-0.5 rounded-full border text-[10px] font-semibold ${severityClasses(inc.severity)}`}>
                      {inc.severity}
                    </span>
                    <span className={`px-2 py-0.5 rounded border text-[10px] rr-mono ${statusColor(inc.status)}`}>
                      {inc.status}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <select
                      aria-label="Override severity"
                      value={inc.severity}
                      onChange={(e) =>
                        run(
                          () =>
                            api(`/api/incidents/${inc.id}/override-severity`, {
                              method: 'POST',
                              body: JSON.stringify({
                                severity: e.target.value as Severity,
                                reason: 'Emergency professional clinical override',
                              }),
                            }),
                          `Severity overridden for ${inc.id}`
                        )
                      }
                      className="bg-[#0e1725] border border-[#223043] rounded px-1.5 py-1 text-[10px] text-white"
                    >
                      {['Critical', 'High', 'Moderate', 'Low', 'Uncertain / Needs verification'].map((s) => (
                        <option key={s} value={s}>{s}</option>
                      ))}
                    </select>
                    {inc.status === 'NEEDS_VERIFICATION' && (
                      <>
                        <button
                          disabled={busy}
                          onClick={() => run(() => api(`/api/incidents/${inc.id}/verify`, { method: 'POST', body: JSON.stringify({ action: 'approve', notes: 'Dispatcher confirmed' }) }), `Verified & dispatched ${inc.id}`)}
                          className="flex items-center gap-1 px-2 py-1 rounded bg-emerald-500/20 border border-emerald-500/40 text-emerald-300"
                        >
                          <CheckCircle2 className="w-3 h-3" /> Verify & Dispatch
                        </button>
                        <button
                          disabled={busy}
                          onClick={() => run(() => api(`/api/incidents/${inc.id}/verify`, { method: 'POST', body: JSON.stringify({ action: 'false_alarm', notes: 'Glare/shadow false alarm' }) }), `Marked ${inc.id} false alarm`)}
                          className="flex items-center gap-1 px-2 py-1 rounded bg-red-500/20 border border-red-500/40 text-red-300"
                        >
                          <XCircle className="w-3 h-3" /> False Alarm
                        </button>
                      </>
                    )}
                    {inc.severity === 'Critical' && !inc.assigned_ambulance_id && inc.status !== 'NEEDS_VERIFICATION' && (
                      <button
                        disabled={busy}
                        onClick={() => run(() => api(`/api/incidents/${inc.id}/preempt`, { method: 'POST' }), `Preemption evaluated for ${inc.id}`)}
                        className="flex items-center gap-1 px-2 py-1 rounded bg-amber-500/20 border border-amber-500/40 text-amber-200"
                      >
                        <Zap className="w-3 h-3" /> Preempt Unit
                      </button>
                    )}
                    <button
                      disabled={busy}
                      onClick={() => run(() => api(`/api/incidents/${inc.id}/resolve`, { method: 'POST' }), `Resolved ${inc.id}`)}
                      className="px-2 py-1 rounded bg-[#101a2a] border border-[#223043] text-slate-300 hover:text-white"
                    >
                      Resolve
                    </button>
                  </div>
                </div>
                <div className="text-slate-300">
                  <b>{inc.address_label}</b> • {inc.source_summary} • Victims: <b>{inc.possible_victims}</b> • Waiting: <b>{inc.waiting_min}m</b> • Unit: <b>{inc.assigned_ambulance_id || 'Unassigned'}</b> • Hospital: <b>{inc.assigned_hospital_id || 'None'}</b>
                </div>
                {inc.decision_notes && <div className="text-[11px] text-amber-200/90">{inc.decision_notes}</div>}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Audit Log */}
      <div className="rr-card p-4 space-y-2">
        <div className="flex items-center gap-2 font-bold text-sm text-white">
          <Shield className="w-4 h-4 text-emerald-400" /> Auditable Decision History ({state.audit_logs.length})
        </div>
        <div className="max-h-80 overflow-y-auto divide-y divide-[#223043]/60 text-xs">
          {state.audit_logs.map((a) => (
            <div key={a.id} className="py-2 flex flex-wrap justify-between gap-2">
              <div className="min-w-0">
                <span className="rr-mono text-[10px] px-1.5 py-0.5 rounded bg-[#0b1320] border border-[#223043] text-cyan-300 mr-2">
                  {a.event_type}
                </span>
                <span className="text-slate-200">{a.summary}</span>
              </div>
              <div className="text-[10px] rr-mono text-slate-500 shrink-0">
                {a.actor_role} • {fmtTime(a.created_at)}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
