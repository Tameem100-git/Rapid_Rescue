import { useState } from 'react';
import { Building2, ShieldCheck, Check, X } from 'lucide-react';
import type { Hospital, Incident } from '../types';
import { api, fmtTime, statusColor } from '../api';

interface Props {
  hospitals: Hospital[];
  incidents: Incident[];
  onRefresh: () => void;
}

export default function HospitalView({ hospitals, incidents, onRefresh }: Props) {
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  async function patchHospital(id: string, body: Record<string, unknown>) {
    setBusy(true);
    setNotice(null);
    try {
      await api(`/api/hospitals/${id}`, { method: 'PATCH', body: JSON.stringify(body) });
      setNotice(`Updated verified hospital record ${id} with new timestamp.`);
      onRefresh();
    } catch (e) {
      setNotice((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function hospDecision(incId: string, decision: 'ACCEPTED' | 'REJECTED') {
    setBusy(true);
    try {
      const r = await api<Record<string, unknown>>(`/api/incidents/${incId}/hospital-response`, {
        method: 'POST',
        body: JSON.stringify({ decision, notes: `Updated via Hospital Coordination console` }),
      });
      setNotice(`Incident ${incId}: ${JSON.stringify(r)}`);
      onRefresh();
    } finally {
      setBusy(false);
    }
  }

  const pendingAcks = incidents.filter(
    (i) => i.assigned_hospital_id && !['RESOLVED', 'FALSE_ALARM'].includes(i.status)
  );

  return (
    <div className="space-y-4">
      <div className="rr-card p-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="text-[11px] rr-mono uppercase tracking-wider text-cyan-400">
            04 / VERIFIED HOSPITAL REGISTRY
          </div>
          <h2 className="text-lg font-bold text-white">Clinical Matching, Capacity & Acceptance</h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Nearest hospital is NOT auto-selected if it lacks ICU/specialists. No commissions, payments, or revenue rankings.
          </p>
        </div>
        <span className="flex items-center gap-1.5 text-[11px] px-3 py-1.5 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-emerald-300">
          <ShieldCheck className="w-4 h-4" /> Anti-Commercial Policy Enforced
        </span>
      </div>

      {notice && (
        <div className="p-2.5 rounded-lg bg-cyan-500/10 border border-cyan-500/30 text-cyan-200 text-xs">{notice}</div>
      )}

      {/* Pending Acceptance Requests */}
      {pendingAcks.length > 0 && (
        <div className="rr-card p-4 space-y-2.5">
          <div className="font-bold text-sm text-white">Active Receiving Acknowledgements</div>
          {pendingAcks.map((inc) => (
            <div key={inc.id} className="flex flex-wrap items-center justify-between gap-2 p-3 rounded-xl bg-[#0b1320] border border-[#223043] text-xs">
              <div>
                <span className="rr-mono font-bold text-white">{inc.id}</span> →{' '}
                <b className="text-emerald-300">{inc.assigned_hospital_id}</b> ({inc.severity}, {inc.possible_victims} victim(s))
                <span className={`ml-2 px-2 py-0.5 rounded border text-[10px] rr-mono ${statusColor(inc.hospital_acceptance_status)}`}>
                  {inc.hospital_acceptance_status}
                </span>
              </div>
              {inc.hospital_acceptance_status === 'REQUESTED_PENDING_ACK' && (
                <div className="flex gap-2">
                  <button
                    disabled={busy}
                    onClick={() => hospDecision(inc.id, 'ACCEPTED')}
                    className="flex items-center gap-1 px-2.5 py-1 rounded bg-emerald-500/20 border border-emerald-500/40 text-emerald-300"
                  >
                    <Check className="w-3.5 h-3.5" /> Accept Patient
                  </button>
                  <button
                    disabled={busy}
                    onClick={() => hospDecision(inc.id, 'REJECTED')}
                    className="flex items-center gap-1 px-2.5 py-1 rounded bg-red-500/20 border border-red-500/40 text-red-300"
                  >
                    <X className="w-3.5 h-3.5" /> Reject & Reroute
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {/* Hospital Cards */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {hospitals.map((h) => (
          <div key={h.id} className="rr-card p-4 space-y-3 text-xs">
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="flex items-center gap-2 font-bold text-sm text-white">
                  <Building2 className="w-4 h-4 text-emerald-400" /> {h.name}
                </div>
                <div className="text-slate-400 mt-0.5">
                  {h.level} • {h.operating_hours} • Updated {fmtTime(h.availability_updated_at)} ({h.data_age_min}m ago)
                  {h.data_stale && <span className="ml-1 text-red-400 font-bold">STALE</span>}
                </div>
              </div>
              <select
                value={h.ed_status}
                onChange={(e) => patchHospital(h.id, { ed_status: e.target.value })}
                className={`px-2 py-1 rounded border text-[11px] rr-mono bg-[#0b1320] ${statusColor(h.ed_status)}`}
              >
                <option value="OPEN">OPEN</option>
                <option value="BUSY">BUSY</option>
                <option value="DIVERT">DIVERT</option>
                <option value="CLOSED">CLOSED</option>
              </select>
            </div>

            <div className="grid grid-cols-4 gap-2">
              <CounterBox
                label="General Beds"
                value={h.general_beds_avail}
                total={h.general_beds_total}
                onDelta={(d) => patchHospital(h.id, { general_beds_avail: Math.max(0, Math.min(h.general_beds_total, h.general_beds_avail + d)) })}
              />
              <CounterBox
                label="ICU Beds"
                value={h.icu_beds_avail}
                total={h.icu_beds_total}
                onDelta={(d) => patchHospital(h.id, { icu_beds_avail: Math.max(0, Math.min(h.icu_beds_total, h.icu_beds_avail + d)) })}
              />
              <CounterBox
                label="Ventilators"
                value={h.ventilators_avail}
                onDelta={(d) => patchHospital(h.id, { ventilators_avail: Math.max(0, h.ventilators_avail + d) })}
              />
              <CounterBox
                label="Amb. Bays"
                value={h.ambulance_bays_avail}
                onDelta={(d) => patchHospital(h.id, { ambulance_bays_avail: Math.max(0, h.ambulance_bays_avail + d) })}
              />
            </div>

            <div className="space-y-1">
              <div className="flex flex-wrap gap-1">
                {h.equipment.map((eq) => (
                  <span key={eq} className="px-2 py-0.5 rounded bg-cyan-500/10 border border-cyan-500/25 text-cyan-200 text-[10px]">
                    {eq}
                  </span>
                ))}
              </div>
              <div className="flex flex-wrap gap-1">
                {h.specialists.map((sp) => (
                  <span key={sp} className="px-2 py-0.5 rounded bg-emerald-500/10 border border-emerald-500/25 text-emerald-200 text-[10px]">
                    {sp}
                  </span>
                ))}
              </div>
            </div>
            <div className="text-[10px] text-slate-500">
              Verified by: {h.verified_by || 'Pending'} • DEMO DATA (non-production)
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function CounterBox({
  label,
  value,
  total,
  onDelta,
}: {
  label: string;
  value: number;
  total?: number;
  onDelta: (d: number) => void;
}) {
  return (
    <div className="p-2 rounded-lg bg-[#0b1320] border border-[#223043] text-center">
      <div className="text-[10px] text-slate-400">{label}</div>
      <div className={`text-sm font-bold rr-mono my-0.5 ${value === 0 ? 'text-red-400' : 'text-white'}`}>
        {value}{total !== undefined ? `/${total}` : ''}
      </div>
      <div className="flex justify-center gap-1">
        <button onClick={() => onDelta(-1)} className="w-5 h-5 rounded bg-[#152236] hover:bg-[#1f314d] text-slate-200">-</button>
        <button onClick={() => onDelta(1)} className="w-5 h-5 rounded bg-[#152236] hover:bg-[#1f314d] text-slate-200">+</button>
      </div>
    </div>
  );
}
