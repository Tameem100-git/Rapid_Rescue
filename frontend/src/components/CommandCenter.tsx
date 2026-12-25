import {
  Activity,
  Ambulance as AmbIcon,
  Building2,
  CheckCircle2,
  Heart,
  Shield,
  AlertTriangle,
  WifiOff,
  Radio,
} from 'lucide-react';
import type { SystemState } from '../types';
import { severityClasses, statusColor } from '../api';
import CommandMap from './CommandMap';

interface Props {
  state: SystemState;
  selectedIncidentId: string | null;
  onSelectIncident: (id: string) => void;
  onNavigate: (tab: string) => void;
}

export default function CommandCenter({ state, selectedIncidentId, onSelectIncident, onNavigate }: Props) {
  const { analytics, priority_queue, ambulances, hospitals, notifications, road_nodes, road_edges } = state;
  const focused =
    priority_queue.find((i) => i.id === selectedIncidentId) || priority_queue[0] || null;

  const hospAlert = focused
    ? notifications.find((n) => n.incident_id === focused.id && n.recipient_type === 'hospital')
    : undefined;
  const ambAlert = focused
    ? notifications.find((n) => n.incident_id === focused.id && n.recipient_type === 'ambulance')
    : undefined;
  const polAlert = focused
    ? notifications.find((n) => n.incident_id === focused.id && n.recipient_type === 'police')
    : undefined;
  const famAlert = focused
    ? notifications.find((n) => n.incident_id === focused.id && n.recipient_type === 'family')
    : undefined;

  const totalIcuAvail = hospitals.reduce((s, h) => s + h.icu_beds_avail, 0);
  const totalGenAvail = hospitals.reduce((s, h) => s + h.general_beds_avail, 0);

  // Preserved 5-step vertical Response Sequence timeline inspired by original prototype
  const steps = [
    {
      num: '01',
      title: 'Incident detection',
      desc: focused ? focused.source_summary : 'Sensors, cameras & SOS monitoring',
      done: Boolean(focused),
    },
    {
      num: '02',
      title: 'Evidence & triage',
      desc: focused ? `${focused.severity} • ${(focused.confidence * 100).toFixed(0)}% conf` : 'Awaiting detection signals',
      done: Boolean(focused && focused.status !== 'NEEDS_VERIFICATION'),
    },
    {
      num: '03',
      title: 'Ambulance dispatch',
      desc: focused?.assigned_ambulance_id
        ? `Assigned ${focused.assigned_ambulance_id}`
        : focused?.status === 'ESCALATED_NO_UNIT'
        ? 'NO UNIT — escalated regionally'
        : 'Atomic lock & suitability scoring',
      done: Boolean(focused?.assigned_ambulance_id),
    },
    {
      num: '04',
      title: 'Hospital coordination',
      desc: focused?.assigned_hospital_id
        ? `${focused.assigned_hospital_id} (${focused.hospital_acceptance_status})`
        : 'Capability & ICU verification',
      done: focused?.hospital_acceptance_status === 'ACCEPTED',
    },
    {
      num: '05',
      title: 'Arrival & resolution',
      desc: focused?.status === 'AMBULANCE_ACKED' || focused?.status === 'TRANSPORTING'
        ? `Active: ${focused.status}`
        : 'Live Stage 1 & Stage 2 routing',
      done: Boolean(focused && ['AT_HOSPITAL', 'RESOLVED'].includes(focused.status)),
    },
  ];

  const alertRows = [
    {
      label: 'Hospital',
      icon: Building2,
      iconColor: 'text-sky-400 bg-sky-500/10 border-sky-500/30',
      status: hospAlert ? hospAlert.status : focused?.assigned_hospital_id ? 'Pending' : 'Standby',
      sub: hospAlert?.recipient_target || focused?.assigned_hospital_id || 'Verified registry ready',
    },
    {
      label: 'Ambulance',
      icon: AmbIcon,
      iconColor: 'text-red-400 bg-red-500/10 border-red-500/30',
      status: ambAlert ? ambAlert.status : focused?.assigned_ambulance_id ? 'Assigned' : 'Standby',
      sub: ambAlert?.recipient_target || `${analytics.ambulance_available}/${analytics.ambulance_total} units available`,
    },
    {
      label: 'Police',
      icon: Shield,
      iconColor: 'text-indigo-400 bg-indigo-500/10 border-indigo-500/30',
      status: polAlert ? polAlert.status : 'Standby',
      sub: polAlert ? 'Traffic control notified (med. redacted)' : 'Corridor coordination',
    },
    {
      label: 'Family',
      icon: Heart,
      iconColor: 'text-amber-400 bg-amber-500/10 border-amber-500/30',
      status: famAlert ? famAlert.status : 'Standby',
      sub: famAlert ? `Via ${famAlert.channel.toUpperCase()}` : 'SMS fallback enabled',
    },
  ];

  return (
    <div className="space-y-4">
      {/* KPI strip */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
        <KpiCard
          label="ACTIVE EMERGENCIES"
          value={analytics.active_incidents}
          sub={`${analytics.needs_verification} awaiting verify`}
          accent={analytics.active_incidents > 0 ? 'text-red-400' : 'text-emerald-300'}
        />
        <KpiCard
          label="AMBULANCES READY"
          value={`${analytics.ambulance_available}/${analytics.ambulance_total}`}
          sub={`${analytics.ambulance_utilization_pct}% fleet utilized`}
          accent="text-cyan-300"
        />
        <KpiCard
          label="HOSPITAL CAPACITY"
          value={`${totalIcuAvail} ICU`}
          sub={`${totalGenAvail} general beds open (DEMO)`}
          accent="text-emerald-300"
        />
        <KpiCard
          label="AVG SCENE ETA"
          value={analytics.avg_eta_scene_min ? `${analytics.avg_eta_scene_min} min` : '—'}
          sub={`${analytics.dispatches_acknowledged}/${analytics.dispatches_total} acked`}
          accent="text-amber-300"
        />
        <KpiCard
          label="COMMS & NETWORK"
          value={state.network_mode.toUpperCase().replace('_', ' ')}
          sub={
            state.network_mode === 'offline'
              ? `${analytics.offline_queued_comms} queued locally`
              : `${analytics.failed_comms} failed deliveries`
          }
          accent={
            state.network_mode === 'online'
              ? 'text-emerald-300'
              : state.network_mode === 'sms_only'
              ? 'text-amber-300'
              : 'text-red-400'
          }
          icon={state.network_mode === 'offline' ? WifiOff : Radio}
        />
      </div>

      {/* Main grid mirroring prototype layout: Map left, Sequence + Alert Network right */}
      <div className="grid grid-cols-1 xl:grid-cols-[1fr_340px] gap-4">
        <div className="rr-card p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="text-[11px] rr-mono uppercase tracking-wider text-cyan-400">
                01 / LIVE COORDINATION MAP
              </div>
              <h2 className="text-lg font-bold text-white">
                Bengaluru Central Grid{' '}
                <span className="text-xs font-normal text-amber-300/90 ml-1">
                  [DEMO DATA — simulated GPS & beds]
                </span>
              </h2>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                onClick={() => onNavigate('demo')}
                className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-emerald-500/20 border border-emerald-500/40 text-emerald-300 hover:bg-emerald-500/30 transition"
              >
                ▶ Live 6-Step Demo
              </button>
              <button
                onClick={() => onNavigate('howto')}
                className="px-3 py-1.5 rounded-lg text-xs font-semibold border border-[#223043] bg-[#101a2a] hover:bg-[#17253a] text-slate-200 transition"
              >
                ? How To Use
              </button>
              <button
                onClick={() => onNavigate('detection')}
                className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-[#ff464f] hover:bg-[#ff5a62] text-white transition"
              >
                + Report / Simulate
              </button>
              <button
                onClick={() => onNavigate('scenarios')}
                className="px-3 py-1.5 rounded-lg text-xs font-semibold border border-[#223043] bg-[#101a2a] hover:bg-[#17253a] text-cyan-300 transition"
              >
                Scenarios A–K
              </button>
            </div>
          </div>

          <CommandMap
            incidents={state.incidents}
            ambulances={ambulances}
            hospitals={hospitals}
            roadNodes={road_nodes}
            roadEdges={road_edges}
            selectedIncidentId={focused?.id || null}
            onSelectIncident={onSelectIncident}
            offlineMode={state.network_mode === 'offline'}
            heightClass="h-[460px]"
          />

          {/* Active incident selector bar */}
          <div className="space-y-2 pt-1">
            <div className="flex items-center justify-between text-[11px] rr-mono text-slate-400 uppercase tracking-wider">
              <span>Priority Queue ({priority_queue.length} active)</span>
              <span>Sorted by START-aligned clinical triage</span>
            </div>
            {priority_queue.length === 0 ? (
              <div className="rounded-xl border border-dashed border-[#223043] p-4 text-center text-sm text-slate-400">
                No active emergencies. Use <button className="text-cyan-400 underline" onClick={() => onNavigate('detection')}>Accident Detection</button>, <button className="text-red-400 underline" onClick={() => onNavigate('bystander')}>Bystander SOS</button>, or <button className="text-amber-300 underline" onClick={() => onNavigate('scenarios')}>Scenarios A–K</button> to run live tests.
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                {priority_queue.slice(0, 6).map((inc) => {
                  const active = focused?.id === inc.id;
                  return (
                    <button
                      key={inc.id}
                      onClick={() => onSelectIncident(inc.id)}
                      className={`text-left p-3 rounded-xl border transition ${
                        active
                          ? 'bg-[#132136] border-cyan-400/70'
                          : 'bg-[#0b1320] border-[#223043] hover:border-slate-500'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="rr-mono text-xs font-bold text-white">
                          #{inc.queue_rank} {inc.id}
                        </span>
                        <span className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border ${severityClasses(inc.severity)}`}>
                          {inc.severity}
                        </span>
                      </div>
                      <div className="text-xs text-slate-300 mt-1 truncate">{inc.address_label}</div>
                      <div className="flex items-center justify-between mt-1.5 text-[11px] text-slate-400">
                        <span>{inc.possible_victims} victim(s) • {(inc.confidence * 100).toFixed(0)}%</span>
                        <span className={`px-1.5 py-0.5 rounded border text-[10px] ${statusColor(inc.status)}`}>
                          {inc.status}
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* Right sidebar: Response sequence + Alert network */}
        <div className="space-y-4">
          <div className="rr-card p-5">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-base font-bold text-white">Response sequence</h3>
              {focused && (
                <span className="text-[10px] rr-mono px-2 py-0.5 rounded bg-cyan-500/10 text-cyan-300 border border-cyan-500/30">
                  {focused.id}
                </span>
              )}
            </div>
            <div className="space-y-4 relative">
              {steps.map((st, idx) => (
                <div key={st.num} className="flex gap-3 relative">
                  {idx < steps.length - 1 && (
                    <div className="absolute left-[15px] top-8 bottom-[-18px] w-px bg-[#223043]" />
                  )}
                  <div
                    className={`w-8 h-8 shrink-0 rounded-full flex items-center justify-center text-[11px] rr-mono font-bold border ${
                      st.done
                        ? 'bg-emerald-500/15 border-emerald-400 text-emerald-300'
                        : 'bg-[#0b1320] border-[#223043] text-cyan-300'
                    }`}
                  >
                    {st.done ? <CheckCircle2 className="w-4 h-4" /> : st.num}
                  </div>
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-white">{st.title}</div>
                    <div className="text-xs text-slate-400 break-words">{st.desc}</div>
                  </div>
                </div>
              ))}
            </div>
            {focused?.decision_notes && (
              <div className="mt-4 p-2.5 rounded-lg bg-[#0b1320] border border-[#223043] text-[11px] text-slate-300">
                <div className="flex items-center gap-1.5 text-amber-300 font-semibold mb-1">
                  <AlertTriangle className="w-3.5 h-3.5" /> Latest engine decision
                </div>
                {focused.decision_notes}
              </div>
            )}
          </div>

          <div className="rr-card p-5">
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-base font-bold text-white">Alert network</h3>
              <button
                onClick={() => onNavigate('comms')}
                className="text-[11px] text-cyan-400 hover:underline"
              >
                Open log →
              </button>
            </div>
            <div className="space-y-2.5">
              {alertRows.map((r) => {
                const Icon = r.icon;
                return (
                  <div
                    key={r.label}
                    className="flex items-center justify-between gap-2 p-2.5 rounded-xl bg-[#0b1320] border border-[#223043]"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div className={`w-9 h-9 rounded-lg border flex items-center justify-center shrink-0 ${r.iconColor}`}>
                        <Icon className="w-4 h-4" />
                      </div>
                      <div className="min-w-0">
                        <div className="text-sm font-semibold text-white">{r.label}</div>
                        <div className="text-[11px] text-slate-400 truncate">{r.sub}</div>
                      </div>
                    </div>
                    <span className={`px-2 py-0.5 rounded text-[10px] rr-mono border shrink-0 ${statusColor(r.status)}`}>
                      {r.status}
                    </span>
                  </div>
                );
              })}
            </div>
            <div className="mt-3 text-[10px] text-slate-500 leading-relaxed">
              Mock provider adapters active — real SMS/push/voice require provider API keys in environment variables.
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function KpiCard({
  label,
  value,
  sub,
  accent,
  icon: Icon = Activity,
}: {
  label: string;
  value: string | number;
  sub: string;
  accent: string;
  icon?: typeof Activity;
}) {
  return (
    <div className="rr-card p-3.5">
      <div className="flex items-center justify-between text-[10px] rr-mono tracking-wider text-slate-400">
        <span>{label}</span>
        <Icon className="w-3.5 h-3.5 opacity-60" />
      </div>
      <div className={`text-xl font-bold mt-1 ${accent}`}>{value}</div>
      <div className="text-[11px] text-slate-400 mt-0.5">{sub}</div>
    </div>
  );
}
