import { useState } from 'react';
import { Ambulance, Building2, Lock, Shield, ShieldCheck, X } from 'lucide-react';
import { api, setToken } from '../api';
import type { AuthUser } from '../types';

interface Props {
  open: boolean;
  onClose: () => void;
  onAuthenticated: (user: AuthUser) => void;
}

const ROLE_CARDS = [
  { role: 'admin', label: 'Administrator', desc: 'Full control, cameras, phones & security codes', icon: Shield, color: 'border-cyan-500/40 text-cyan-300' },
  { role: 'ambulance_driver', label: 'Ambulance Driver', desc: 'Assigned missions & live navigation', icon: Ambulance, color: 'border-amber-500/40 text-amber-300' },
  { role: 'hospital_admin', label: 'Hospital ER Staff', desc: 'Bed/ICU updates & patient acceptance', icon: Building2, color: 'border-emerald-500/40 text-emerald-300' },
  { role: 'police', label: 'Traffic Police', desc: 'Traffic coordination & closures (medical redacted)', icon: ShieldCheck, color: 'border-indigo-500/40 text-indigo-300' },
];

export default function AuthModal({ open, onClose, onAuthenticated }: Props) {
  const [selectedRole, setSelectedRole] = useState('admin');
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  if (!open) return null;

  async function submitCode(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const res = await api<{ access_token: string; user: AuthUser }>('/api/auth/code-login', {
        method: 'POST',
        body: JSON.stringify({ role: selectedRole, security_code: code }),
      });
      setToken(res.access_token);
      onAuthenticated(res.user);
      setCode('');
      onClose();
    } catch (ex) {
      setError((ex as Error).message);
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="fixed inset-0 z-[1000] bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="rr-card w-full max-w-md p-5 space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 font-bold text-white">
            <Lock className="w-4 h-4 text-cyan-400" /> Authorized Portal Sign In
          </div>
          <button onClick={onClose} className="text-slate-400 hover:text-white">
            <X className="w-5 h-5" />
          </button>
        </div>

        <p className="text-xs text-slate-400">
          Public citizens do <b>not</b> need a code to submit SOS or register ICE contacts. Authorized personnel enter their modifiable role security code below.
        </p>

        <div className="grid grid-cols-2 gap-2">
          {ROLE_CARDS.map((r) => {
            const Icon = r.icon;
            const active = selectedRole === r.role;
            return (
              <button
                key={r.role}
                type="button"
                onClick={() => {
                  setSelectedRole(r.role);
                  setError(null);
                }}
                className={`p-2.5 rounded-xl border text-left transition ${
                  active ? `${r.color} bg-white/5 ring-1 ring-current` : 'border-[#223043] bg-[#0b1320] text-slate-300'
                }`}
              >
                <Icon className="w-4 h-4 mb-1" />
                <div className="text-xs font-bold text-white">{r.label}</div>
                <div className="text-[10px] text-slate-400 leading-snug">{r.desc}</div>
              </button>
            );
          })}
        </div>

        <form onSubmit={submitCode} className="space-y-3">
          <input
            type="password"
            required
            placeholder={`Enter ${selectedRole.replace('_', ' ')} security code`}
            value={code}
            onChange={(e) => setCode(e.target.value)}
            className="w-full bg-[#0b1320] border border-[#223043] rounded-lg px-3 py-2.5 text-sm text-white"
          />
          {error && <div className="text-xs text-red-400">{error}</div>}
          <button
            disabled={loading}
            className="w-full py-2.5 rounded-lg bg-[#ff464f] hover:bg-[#ff5a62] text-white text-sm font-bold"
          >
            {loading ? 'Verifying Code…' : 'Enter Authorized Portal'}
          </button>
        </form>

        <div className="text-[10px] text-slate-500 border-t border-[#223043] pt-2 leading-relaxed">
          Initial setup codes can be changed immediately inside <b>Admin → Registry & Security Codes</b>: default Admin, Driver, Hospital & Police codes are configured via environment variables (`RR_ADMIN_CODE`, etc.) or documented in `README.md`.
        </div>
      </div>
    </div>
  );
}
