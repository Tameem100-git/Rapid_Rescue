import { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  Ambulance,
  BarChart3,
  Bell,
  BookOpen,
  Building2,
  Camera,
  Database,
  FlaskConical,
  HeartHandshake,
  ListOrdered,
  LogOut,
  Navigation,
  PhoneCall,
  Play,
  RotateCcw,
  Shield,
  Smartphone,
  UserCheck,
  UserPlus,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { api, getToken, setToken } from './api';
import type { AuthUser, SystemState } from './types';
import CommandCenter from './components/CommandCenter';
import DetectionView from './components/DetectionView';
import DispatchView from './components/DispatchView';
import HospitalView from './components/HospitalView';
import NavigationView from './components/NavigationView';
import IncidentsView from './components/IncidentsView';
import CommsView from './components/CommsView';
import OfflineView from './components/OfflineView';
import AnalyticsView from './components/AnalyticsView';
import BystanderView from './components/BystanderView';
import ScenariosView from './components/ScenariosView';
import LiveDemoView from './components/LiveDemoView';
import FieldCameraView from './components/FieldCameraView';
import HowToUseView from './components/HowToUseView';
import TeamAccessView from './components/TeamAccessView';
import AdminRegistryView from './components/AdminRegistryView';
import CitizenProfileView from './components/CitizenProfileView';
import DriverPortalView from './components/DriverPortalView';
import AuthModal from './components/AuthModal';

interface NavItem {
  id: string;
  label: string;
  icon: typeof Activity;
  roles: string[]; // 'public' means visible to unauthenticated citizens too
  danger?: boolean;
  highlight?: boolean;
}

const ALL_NAV: NavItem[] = [
  // Public citizen portal items
  { id: 'bystander', label: 'Emergency SOS', icon: PhoneCall, roles: ['public', 'admin', 'police'], danger: true },
  { id: 'profile', label: 'ICE & Offline SMS', icon: HeartHandshake, roles: ['public', 'admin'] },
  { id: 'command', label: 'Live Operations Map', icon: Activity, roles: ['public', 'admin', 'police', 'hospital_admin'] },
  { id: 'howto', label: 'Operations Manual', icon: BookOpen, roles: ['public', 'admin', 'ambulance_driver', 'hospital_admin', 'police'] },

  // Driver dedicated terminal
  { id: 'driver', label: 'Driver Mission Desk', icon: Ambulance, roles: ['ambulance_driver', 'admin'], highlight: true },

  // Hospital ER view
  { id: 'hospitals', label: 'Hospitals & ICU Beds', icon: Building2, roles: ['public', 'hospital_admin', 'admin'] },

  // Police / Operations / Admin
  { id: 'navigation', label: 'Routes & Traffic', icon: Navigation, roles: ['police', 'ambulance_driver', 'admin'] },
  { id: 'demo', label: 'Live Auto-Workflow', icon: Play, roles: ['admin'], highlight: true },
  { id: 'fieldcam', label: 'Field Camera Capture', icon: Smartphone, roles: ['public', 'admin', 'police'] },
  { id: 'detection', label: 'Sensor & CV Console', icon: Camera, roles: ['admin'] },
  { id: 'dispatch', label: 'Central Dispatch', icon: Ambulance, roles: ['admin'] },
  { id: 'incidents', label: 'Incidents & Audit', icon: ListOrdered, roles: ['admin', 'police'] },
  { id: 'comms', label: 'Comms Centre', icon: Bell, roles: ['admin', 'hospital_admin'] },
  { id: 'offline', label: 'Offline Ops', icon: WifiOff, roles: ['admin'] },
  { id: 'analytics', label: 'Analytics', icon: BarChart3, roles: ['admin'] },
  { id: 'registry', label: 'Admin Registry & Codes', icon: Database, roles: ['admin'] },
  { id: 'team', label: 'Team Approvals', icon: UserPlus, roles: ['admin'] },
  { id: 'scenarios', label: 'System Tests A–K', icon: FlaskConical, roles: ['admin'] },
];

const ROLE_THEME: Record<string, { label: string; headerBg: string; accent: string }> = {
  public: { label: 'PUBLIC CITIZEN PORTAL', headerBg: 'bg-[#0c1421]/95 border-[#223043]', accent: 'text-emerald-300' },
  ambulance_driver: { label: 'AMBULANCE DRIVER PORTAL', headerBg: 'bg-[#1a1409]/95 border-amber-500/40', accent: 'text-amber-300' },
  hospital_admin: { label: 'HOSPITAL ER PORTAL', headerBg: 'bg-[#091a16]/95 border-emerald-500/40', accent: 'text-emerald-300' },
  police: { label: 'TRAFFIC POLICE PORTAL', headerBg: 'bg-[#0d1326]/95 border-indigo-500/40', accent: 'text-indigo-300' },
  admin: { label: 'ADMINISTRATOR COMMAND CENTER', headerBg: 'bg-[#091726]/95 border-cyan-500/40', accent: 'text-cyan-300' },
};

export default function App() {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [tab, setTab] = useState('bystander');
  const [state, setState] = useState<SystemState | null>(null);
  const [selectedIncidentId, setSelectedIncidentId] = useState<string | null>(null);
  const [wsConnected, setWsConnected] = useState(false);
  const [authOpen, setAuthOpen] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const activeRole = user?.role || 'public';
  const theme = ROLE_THEME[activeRole] || ROLE_THEME.public;
  const visibleNav = ALL_NAV.filter((n) => n.roles.includes(activeRole));

  const loadState = useCallback(async () => {
    try {
      const data = await api<SystemState>('/api/state');
      setState(data);
      setErr(null);
    } catch (e) {
      setErr((e as Error).message);
    }
  }, []);

  useEffect(() => {
    loadState();
    if (getToken()) {
      api<{ user: AuthUser }>('/api/auth/me')
        .then((r) => {
          setUser(r.user);
          if (r.user.role === 'admin') setTab('demo');
          else if (r.user.role === 'ambulance_driver') setTab('driver');
          else if (r.user.role === 'hospital_admin') setTab('hospitals');
          else if (r.user.role === 'police') setTab('command');
        })
        .catch(() => setToken(null));
    }
  }, [loadState]);

  useEffect(() => {
    const proto = window.location.protocol === 'https:' ? 'wss' : 'ws';
    const wsUrl = `${proto}://${window.location.host}/ws`;
    let ws: WebSocket | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let closed = false;

    const connect = () => {
      if (closed) return;
      try {
        ws = new WebSocket(wsUrl);
        ws.onopen = () => setWsConnected(true);
        ws.onmessage = (ev) => {
          try {
            const msg = JSON.parse(ev.data);
            if (msg.event !== 'connected') loadState();
          } catch {
            /* ignore */
          }
        };
        ws.onclose = () => {
          setWsConnected(false);
          if (!closed) timer = setTimeout(connect, 2500);
        };
        ws.onerror = () => ws?.close();
      } catch {
        setWsConnected(false);
      }
    };
    connect();
    return () => {
      closed = true;
      if (timer) clearTimeout(timer);
      ws?.close();
    };
  }, [loadState]);

  async function resetDemo() {
    await api('/api/system/reset-demo', { method: 'POST' });
    setSelectedIncidentId(null);
    loadState();
  }

  function onAuthenticated(u: AuthUser) {
    setUser(u);
    if (u.role === 'admin') setTab('demo');
    else if (u.role === 'ambulance_driver') setTab('driver');
    else if (u.role === 'hospital_admin') setTab('hospitals');
    else if (u.role === 'police') setTab('command');
    loadState();
  }

  function logout() {
    setToken(null);
    setUser(null);
    setTab('bystander');
    loadState();
  }

  const netBadge =
    state?.network_mode === 'offline'
      ? { text: 'OFFLINE', cls: 'text-red-400 border-red-500/40 bg-red-500/10' }
      : state?.network_mode === 'sms_only'
      ? { text: 'SMS ONLY', cls: 'text-amber-300 border-amber-500/40 bg-amber-500/10' }
      : { text: wsConnected ? 'LIVE' : 'CONNECTING', cls: wsConnected ? 'text-[#53e8b0] border-emerald-500/30 bg-emerald-500/10' : 'text-amber-300 border-amber-500/30 bg-amber-500/10' };

  return (
    <div className="min-h-screen flex flex-col bg-[#080e18] text-[#edf5ff]">
      {/* Role-themed official emergency header */}
      <header className={`sticky top-0 z-[500] h-[72px] backdrop-blur border-b px-4 flex items-center justify-between gap-3 ${theme.headerBg}`}>
        <button onClick={() => setTab(activeRole === 'admin' ? 'command' : 'bystander')} className="flex items-center gap-3 text-left shrink-0">
          <div className="w-10 h-10 rounded-xl bg-[#ff464f] flex items-center justify-center shadow-[0_0_24px_rgba(255,70,79,0.45)]">
            <Activity className="w-6 h-6 text-white stroke-[2.5]" />
          </div>
          <div>
            <div className="text-xl font-black italic tracking-tight leading-none">
              <span className="text-white">RAPID</span>{' '}
              <span className="text-[#ff525b]">RESCUE</span>
            </div>
            <div className={`text-[10px] rr-mono uppercase tracking-[0.14em] mt-0.5 font-semibold ${theme.accent}`}>
              {theme.label}
            </div>
          </div>
        </button>

        <div className="flex items-center gap-2 flex-wrap justify-end">
          <span className={`hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-[11px] rr-mono font-semibold ${netBadge.cls}`}>
            {state?.network_mode === 'offline' ? <WifiOff className="w-3 h-3" /> : <Wifi className="w-3 h-3" />}
            {netBadge.text}
          </span>

          {activeRole === 'admin' && (
            <button
              onClick={resetDemo}
              title="Reset dataset"
              className="hidden md:inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] border border-[#223043] bg-[#0e1725] text-slate-300 hover:text-white"
            >
              <RotateCcw className="w-3.5 h-3.5" /> Reset Data
            </button>
          )}

          {user ? (
            <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-cyan-500/30 bg-cyan-500/10 text-xs">
              <UserCheck className="w-3.5 h-3.5 text-cyan-300" />
              <span className="hidden sm:inline text-cyan-200 font-semibold">{user.role.replace('_', ' ')}</span>
              <button onClick={logout} title="Sign out to Public View" className="text-slate-400 hover:text-white ml-1">
                <LogOut className="w-3.5 h-3.5" />
              </button>
            </div>
          ) : (
            <button
              onClick={() => setAuthOpen(true)}
              className="flex items-center gap-1 px-3 py-1.5 rounded-lg text-[11px] font-semibold border border-cyan-500/40 bg-cyan-500/10 text-cyan-200 hover:bg-cyan-500/20"
            >
              <Shield className="w-3.5 h-3.5" /> Authorized Login
            </button>
          )}
        </div>
      </header>

      <div className="flex-1 flex flex-col lg:flex-row">
        <nav className="lg:w-[232px] shrink-0 bg-[#0c1421]/80 border-b lg:border-b-0 lg:border-r border-[#223043] p-2 lg:p-3 flex lg:flex-col gap-1 overflow-x-auto">
          {visibleNav.map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                onClick={() => setTab(item.id)}
                className={`flex items-center gap-2.5 px-3 py-2 rounded-xl text-xs font-semibold whitespace-nowrap transition border ${
                  active
                    ? item.danger
                      ? 'bg-red-500/20 border-red-500/50 text-red-200'
                      : 'bg-cyan-500/15 border-cyan-500/40 text-cyan-200'
                    : item.danger
                    ? 'border-red-500/20 text-red-300 hover:bg-red-500/10'
                    : item.highlight
                    ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20'
                    : 'border-transparent text-slate-300 hover:bg-[#101a2a] hover:text-white'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                {item.label}
              </button>
            );
          })}
          <div className="hidden lg:block mt-auto pt-4 px-2 text-[10px] text-slate-500 leading-relaxed border-t border-[#223043]/60">
            <div className="rr-mono text-slate-300 font-semibold">Emergency Helpline</div>
            Always dial official local services (<b>112 / 108</b>) when cellular calling is available.
          </div>
        </nav>

        <main className="flex-1 p-4 lg:p-5 max-w-[1440px] w-full mx-auto">
          {err && (
            <div className="mb-4 p-3 rounded-xl bg-red-500/10 border border-red-500/40 text-red-300 text-xs">
              Server connection error: {err}
            </div>
          )}
          {!state ? (
            <div className="rr-card p-10 text-center text-slate-400 text-sm">
              Connecting to Rapid Rescue Coordination Server…
            </div>
          ) : (
            <>
              {tab === 'bystander' && (
                <BystanderView roadNodes={state.road_nodes} networkMode={state.network_mode} onRefresh={loadState} />
              )}
              {tab === 'profile' && <CitizenProfileView hospitals={state.hospitals} />}
              {tab === 'driver' && <DriverPortalView state={state} onRefresh={loadState} />}
              {tab === 'howto' && <HowToUseView onNavigate={setTab} />}
              {tab === 'command' && (
                <CommandCenter
                  state={state}
                  selectedIncidentId={selectedIncidentId}
                  onSelectIncident={setSelectedIncidentId}
                  onNavigate={setTab}
                />
              )}
              {tab === 'demo' && activeRole === 'admin' && (
                <LiveDemoView state={state} onRefresh={loadState} onSelectIncident={setSelectedIncidentId} />
              )}
              {tab === 'fieldcam' && (
                <FieldCameraView
                  roadNodes={state.road_nodes}
                  registeredCameras={state.registered_cameras || []}
                  cameraEvents={state.camera_events || []}
                  cvEngine={state.cv_engine}
                  onRefresh={loadState}
                  onOpenCommand={(id) => {
                    setSelectedIncidentId(id);
                    setTab('command');
                  }}
                />
              )}
              {tab === 'detection' && activeRole === 'admin' && (
                <DetectionView roadNodes={state.road_nodes} cvEngine={state.cv_engine} onRefresh={loadState} onSelectIncident={setSelectedIncidentId} />
              )}
              {tab === 'dispatch' && activeRole === 'admin' && <DispatchView state={state} onRefresh={loadState} />}
              {tab === 'hospitals' && (
                <HospitalView hospitals={state.hospitals} incidents={state.incidents} onRefresh={loadState} />
              )}
              {tab === 'navigation' && (
                <NavigationView state={state} selectedIncidentId={selectedIncidentId} onSelectIncident={setSelectedIncidentId} onRefresh={loadState} />
              )}
              {tab === 'incidents' && (activeRole === 'admin' || activeRole === 'police') && (
                <IncidentsView state={state} onRefresh={loadState} />
              )}
              {tab === 'comms' && (activeRole === 'admin' || activeRole === 'hospital_admin') && (
                <CommsView notifications={state.notifications} onRefresh={loadState} />
              )}
              {tab === 'offline' && activeRole === 'admin' && <OfflineView state={state} onRefresh={loadState} />}
              {tab === 'analytics' && activeRole === 'admin' && <AnalyticsView analytics={state.analytics} />}
              {tab === 'registry' && activeRole === 'admin' && <AdminRegistryView state={state} onRefresh={loadState} />}
              {tab === 'team' && activeRole === 'admin' && (
                <TeamAccessView requests={state.team_requests || []} onRefresh={loadState} />
              )}
              {tab === 'scenarios' && activeRole === 'admin' && <ScenariosView onRefresh={loadState} onNavigate={setTab} />}
            </>
          )}
        </main>
      </div>

      <AuthModal open={authOpen} onClose={() => setAuthOpen(false)} onAuthenticated={onAuthenticated} />
    </div>
  );
}
