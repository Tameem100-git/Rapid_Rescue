const TOKEN_KEY = 'rr_auth_token';
const OFFLINE_QUEUE_KEY = 'rr_offline_pending_sos';

export function getToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setToken(token: string | null) {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
  } catch {
    /* ignore storage errors */
  }
}

export async function api<T>(path: string, opts: RequestInit = {}): Promise<T> {
  const headers: Record<string, string> = {
    ...(opts.headers as Record<string, string>),
  };
  const token = getToken();
  if (token) headers['Authorization'] = `Bearer ${token}`;
  if (!(opts.body instanceof FormData) && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }
  const res = await fetch(path, { ...opts, headers });
  if (!res.ok) {
    let msg = `Request failed (${res.status})`;
    try {
      const data = await res.json();
      msg = data.detail || msg;
    } catch {
      /* ignore */
    }
    throw new Error(msg);
  }
  return res.json() as Promise<T>;
}

// Local store-and-forward queue for browser-side offline SOS resilience
export interface OfflineQueuedSOS {
  localId: string;
  queuedAt: string;
  payload: {
    lat: number;
    lng: number;
    address_label: string;
    description: string;
    possible_victims: number;
    severity_hint?: string;
    anonymous: boolean;
  };
}

export function getLocalOfflineQueue(): OfflineQueuedSOS[] {
  try {
    return JSON.parse(localStorage.getItem(OFFLINE_QUEUE_KEY) || '[]');
  } catch {
    return [];
  }
}

export function pushLocalOfflineSOS(item: OfflineQueuedSOS) {
  const list = getLocalOfflineQueue();
  list.unshift(item);
  localStorage.setItem(OFFLINE_QUEUE_KEY, JSON.stringify(list));
}

export function clearLocalOfflineSOS() {
  localStorage.setItem(OFFLINE_QUEUE_KEY, '[]');
}

export function severityClasses(sev: string): string {
  switch (sev) {
    case 'Critical':
      return 'bg-red-500/15 text-red-400 border-red-500/40';
    case 'High':
      return 'bg-amber-500/15 text-amber-300 border-amber-500/40';
    case 'Moderate':
      return 'bg-sky-500/15 text-sky-300 border-sky-500/40';
    case 'Low':
      return 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40';
    default:
      return 'bg-purple-500/15 text-purple-300 border-purple-500/40';
  }
}

export function statusColor(status: string): string {
  if (['CRITICAL', 'ESCALATED_NO_UNIT', 'NO_SUITABLE_HOSPITAL', 'FAILED', 'TIMED_OUT', 'DIVERT', 'CLOSED'].includes(status)) {
    return 'text-red-400 bg-red-500/10 border-red-500/30';
  }
  if (['NEEDS_VERIFICATION', 'OFFLINE_STORED', 'REQUESTED_PENDING_ACK', 'BUSY', 'DISPATCHED', 'OUT_OF_SERVICE', 'REJECTED'].includes(status)) {
    return 'text-amber-300 bg-amber-500/10 border-amber-500/30';
  }
  if (['AVAILABLE', 'OPEN', 'DELIVERED', 'ACKNOWLEDGED', 'ACCEPTED', 'RESOLVED', 'AMBULANCE_ACKED', 'COMPLETED'].includes(status)) {
    return 'text-emerald-300 bg-emerald-500/10 border-emerald-500/30';
  }
  return 'text-cyan-300 bg-cyan-500/10 border-cyan-500/30';
}

export function fmtTime(iso?: string | null): string {
  if (!iso) return '—';
  try {
    return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  } catch {
    return iso;
  }
}
