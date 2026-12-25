import { useState } from 'react';
import { Check, Copy, Mail, ShieldCheck, UserPlus, X } from 'lucide-react';
import type { TeamAccessRequest } from '../types';
import { api, fmtTime, statusColor } from '../api';

interface Props {
  requests: TeamAccessRequest[];
  onRefresh: () => void;
}

export default function TeamAccessView({ requests, onRefresh }: Props) {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [role, setRole] = useState('dispatcher');
  const [reason, setReason] = useState('Co-developer modifying & testing Rapid Rescue');
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState<{ approval_link: string; email_delivery: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setErr(null);
    setCreated(null);
    setBusy(true);
    try {
      const res = await api<{ approval_link: string; email_delivery: string }>('/api/team/request-access', {
        method: 'POST',
        body: JSON.stringify({ full_name: name, email, requested_role: role, reason }),
      });
      setCreated(res);
      setName('');
      setEmail('');
      onRefresh();
    } catch (ex) {
      setErr((ex as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function decide(id: string, decision: 'APPROVED' | 'REJECTED') {
    setBusy(true);
    try {
      await api(`/api/team/requests/${id}/decide`, {
        method: 'POST',
        body: JSON.stringify({ decision, approver: 'Project Owner' }),
      });
      onRefresh();
    } finally {
      setBusy(false);
    }
  }

  function copyLink() {
    if (!created) return;
    navigator.clipboard?.writeText(created.approval_link);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  }

  return (
    <div className="space-y-4">
      <div className="rr-card p-4">
        <div className="text-[11px] rr-mono uppercase tracking-wider text-cyan-400">
          TEAM COLLABORATION & ACCESS APPROVAL
        </div>
        <h2 className="text-lg font-bold text-white flex items-center gap-2">
          <UserPlus className="w-5 h-5 text-cyan-400" /> Email-Based Member Access & Code Sharing
        </h2>
        <p className="text-xs text-slate-400 mt-0.5">
          Approve teammates inside the app (uses real SMTP when <code>SMTP_HOST</code>/<code>SMTP_USER</code>/<code>SMTP_PASS</code> are set; otherwise generates a copyable approval link).
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 text-xs">
        <form onSubmit={submit} className="rr-card p-4 space-y-3">
          <div className="font-bold text-sm text-white flex items-center gap-2">
            <Mail className="w-4 h-4 text-amber-300" /> Invite / Request Collaborator Access
          </div>
          <input required value={name} onChange={(e) => setName(e.target.value)} placeholder="Teammate full name" className="w-full bg-[#0b1320] border border-[#223043] rounded-lg px-3 py-2 text-white" />
          <input required type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="Teammate email" className="w-full bg-[#0b1320] border border-[#223043] rounded-lg px-3 py-2 text-white" />
          <select value={role} onChange={(e) => setRole(e.target.value)} className="w-full bg-[#0b1320] border border-[#223043] rounded-lg px-3 py-2 text-white">
            <option value="admin">admin (full modification & system control)</option>
            <option value="dispatcher">dispatcher (verify, dispatch, override)</option>
            <option value="hospital_admin">hospital_admin (manage beds & acceptances)</option>
            <option value="ambulance_operator">ambulance_operator (fleet status)</option>
            <option value="police">police (traffic & location only)</option>
          </select>
          <textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={2} className="w-full bg-[#0b1320] border border-[#223043] rounded-lg px-3 py-2 text-white" />
          {err && <div className="text-red-400">{err}</div>}
          <button disabled={busy} className="w-full py-2 rounded-lg bg-[#ff464f] hover:bg-[#ff5a62] text-white font-bold">
            Send Access Approval Request
          </button>

          {created && (
            <div className="p-3 rounded-lg bg-[#0b1320] border border-emerald-500/40 space-y-1.5">
              <div className="font-bold text-emerald-300">Request logged! Email status: {created.email_delivery}</div>
              <div className="flex items-center gap-2">
                <input readOnly value={created.approval_link} className="flex-1 bg-[#080e18] border border-[#223043] rounded px-2 py-1 rr-mono text-[10px] text-cyan-200" />
                <button type="button" onClick={copyLink} className="px-2 py-1 rounded bg-cyan-500/20 border border-cyan-500/40 text-cyan-200 flex items-center gap-1">
                  <Copy className="w-3 h-3" /> {copied ? 'Copied' : 'Copy'}
                </button>
              </div>
            </div>
          )}
        </form>

        <div className="space-y-4">
          <div className="rr-card p-4 space-y-2 border-emerald-500/30">
            <div className="font-bold text-sm text-emerald-300 flex items-center gap-2">
              <ShieldCheck className="w-4 h-4" /> How Teammates Safely Modify the Source Code
            </div>
            <p className="text-slate-300 leading-relaxed">
              This dashboard manages <b>app-level access</b>. To let teammates edit the <b>actual code</b> with automatic email approval:
            </p>
            <ol className="list-decimal list-inside text-slate-300 space-y-1">
              <li>Push this folder to a private <b>GitHub repository</b>.</li>
              <li>Open <b>Settings → Collaborators → Add people</b> and enter each teammate’s email/username.</li>
              <li>GitHub automatically emails them an invite link they must accept before modifying code.</li>
            </ol>
          </div>

          <div className="rr-card p-4 space-y-2">
            <div className="font-bold text-sm text-white">Access Requests ({requests.length})</div>
            {requests.length === 0 ? (
              <div className="text-slate-500">No requests yet.</div>
            ) : (
              <div className="space-y-2 max-h-60 overflow-y-auto">
                {requests.map((r) => (
                  <div key={r.id} className="p-2.5 rounded-lg bg-[#0b1320] border border-[#223043] flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="font-bold text-white">{r.full_name} <span className="text-cyan-300 rr-mono">({r.requested_role})</span></div>
                      <div className="text-[10px] text-slate-400">{r.email} • {fmtTime(r.created_at)}</div>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <span className={`px-2 py-0.5 rounded border text-[10px] rr-mono ${statusColor(r.status === 'APPROVED' ? 'ACCEPTED' : r.status === 'REJECTED' ? 'FAILED' : 'BUSY')}`}>
                        {r.status}
                      </span>
                      {r.status === 'PENDING' && (
                        <>
                          <button disabled={busy} onClick={() => decide(r.id, 'APPROVED')} className="p-1 rounded bg-emerald-500/20 border border-emerald-500/40 text-emerald-300"><Check className="w-3.5 h-3.5" /></button>
                          <button disabled={busy} onClick={() => decide(r.id, 'REJECTED')} className="p-1 rounded bg-red-500/20 border border-red-500/40 text-red-300"><X className="w-3.5 h-3.5" /></button>
                        </>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
