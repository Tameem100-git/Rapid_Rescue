import { useState } from 'react';
import { HeartHandshake, MessageSquare, MapPin, CheckCircle2 } from 'lucide-react';
import type { Hospital } from '../types';
import { api } from '../api';

export default function CitizenProfileView({ hospitals }: { hospitals: Hospital[] }) {
  const [fullName, setFullName] = useState('');
  const [phone, setPhone] = useState('');
  const [plate, setPlate] = useState('');
  const [blood, setBlood] = useState('O+');
  const [allergies, setAllergies] = useState('');
  const [iceName, setIceName] = useState('');
  const [icePhone, setIcePhone] = useState('');
  const [savedMsg, setSavedMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const [lat, setLat] = useState(12.9716);
  const [lng, setLng] = useState(77.5946);
  const [gpsStatus, setGpsStatus] = useState('Tap Capture Satellite GPS (works without mobile data)');

  function getGPS() {
    if (!navigator.geolocation) {
      setGpsStatus('Device GPS unavailable in this browser.');
      return;
    }
    setGpsStatus('Locking satellite GPS coordinates…');
    navigator.geolocation.getCurrentPosition(
      (p) => {
        setLat(Number(p.coords.latitude.toFixed(5)));
        setLng(Number(p.coords.longitude.toFixed(5)));
        setGpsStatus(`GPS locked (±${Math.round(p.coords.accuracy)}m) — works offline!`);
      },
      () => setGpsStatus('Permission denied. You can still type coordinates or landmark.')
    );
  }

  async function saveProfile(e: React.FormEvent) {
    e.preventDefault();
    setErr(null);
    setSavedMsg(null);
    try {
      const r = await api<{ message: string }>('/api/profiles/register', {
        method: 'POST',
        body: JSON.stringify({
          full_name: fullName,
          phone,
          vehicle_plate: plate,
          blood_group: blood,
          allergies,
          ice_contact_name: iceName,
          ice_contact_phone: icePhone,
        }),
      });
      setSavedMsg(r.message);
    } catch (ex) {
      setErr((ex as Error).message);
    }
  }

  const smsText = `SOS RAPID RESCUE | LOC:${lat},${lng} | NEED AMBULANCE | ICE:${icePhone || 'UNKNOWN'}`;
  const smsHref = `sms:112?body=${encodeURIComponent(smsText)}`;

  return (
    <div className="space-y-4 max-w-4xl mx-auto">
      <div className="rr-card p-4 border-emerald-500/30">
        <div className="text-[11px] rr-mono uppercase tracking-wider text-emerald-400">
          CITIZEN EMERGENCY PREPAREDNESS
        </div>
        <h2 className="text-lg font-bold text-white flex items-center gap-2">
          <HeartHandshake className="w-5 h-5 text-emerald-400" /> ICE Family Contact & Offline SMS Beacon
        </h2>
        <p className="text-xs text-slate-400 mt-0.5">
          Register your family contact in advance so responders can notify them even if you are walking or unconscious.
        </p>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
        <form onSubmit={saveProfile} className="rr-card p-4 space-y-2.5">
          <div className="font-bold text-sm text-white">Register ICE / Medical Profile</div>
          <input required value={fullName} onChange={(e) => setFullName(e.target.value)} placeholder="Your full name" className="w-full bg-[#0b1320] border border-[#223043] rounded-lg px-3 py-2 text-white" />
          <input required value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="Your mobile number" className="w-full bg-[#0b1320] border border-[#223043] rounded-lg px-3 py-2 text-white" />
          <div className="grid grid-cols-2 gap-2">
            <input value={plate} onChange={(e) => setPlate(e.target.value)} placeholder="Vehicle plate (optional)" className="bg-[#0b1320] border border-[#223043] rounded-lg px-3 py-2 text-white" />
            <select value={blood} onChange={(e) => setBlood(e.target.value)} className="bg-[#0b1320] border border-[#223043] rounded-lg px-3 py-2 text-white">
              {['O+', 'O-', 'A+', 'A-', 'B+', 'B-', 'AB+', 'AB-'].map((b) => <option key={b}>{b}</option>)}
            </select>
          </div>
          <input value={allergies} onChange={(e) => setAllergies(e.target.value)} placeholder="Allergies / medical notes (optional)" className="w-full bg-[#0b1320] border border-[#223043] rounded-lg px-3 py-2 text-white" />
          <input required value={iceName} onChange={(e) => setIceName(e.target.value)} placeholder="Family / ICE contact name" className="w-full bg-[#0b1320] border border-[#223043] rounded-lg px-3 py-2 text-white" />
          <input required value={icePhone} onChange={(e) => setIcePhone(e.target.value)} placeholder="Family / ICE contact phone" className="w-full bg-[#0b1320] border border-[#223043] rounded-lg px-3 py-2 text-white" />
          {err && <div className="text-red-400">{err}</div>}
          {savedMsg && <div className="text-emerald-300 flex items-center gap-1"><CheckCircle2 className="w-3.5 h-3.5" /> {savedMsg}</div>}
          <button className="w-full py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-bold">
            Save ICE Profile to Database
          </button>
        </form>

        <div className="space-y-4">
          <div className="rr-card p-4 space-y-2.5 border-amber-500/30">
            <div className="font-bold text-sm text-amber-300 flex items-center gap-2">
              <MessageSquare className="w-4 h-4" /> Zero-Internet GPS + SMS Distress Beacon
            </div>
            <p className="text-slate-300">
              Your phone’s <b>satellite GPS chip works with no internet</b>. Basic 2G/3G GSM cellular towers can carry this compact SMS even when mobile data is completely dead:
            </p>
            <button onClick={getGPS} className="w-full py-2 rounded-lg bg-cyan-500/20 border border-cyan-500/40 text-cyan-200 font-semibold flex items-center justify-center gap-1.5">
              <MapPin className="w-4 h-4" /> Capture Satellite GPS
            </button>
            <div className="text-[11px] text-slate-400">{gpsStatus}</div>
            <div className="p-2 rounded bg-[#080e18] border border-[#223043] rr-mono text-[11px] text-cyan-200 break-all">
              {smsText}
            </div>
            <a href={smsHref} className="block text-center w-full py-2.5 rounded-lg bg-[#ff464f] hover:bg-[#ff5a62] text-white font-bold">
              Open Native SMS App to Send to 112
            </a>
          </div>

          <div className="rr-card p-4 space-y-2">
            <div className="font-bold text-sm text-white">Offline Emergency Hospital Contacts</div>
            <div className="space-y-1.5 max-h-40 overflow-y-auto">
              {hospitals.map((h) => (
                <div key={h.id} className="flex justify-between p-2 rounded bg-[#0b1320] border border-[#223043]">
                  <span className="font-semibold text-white truncate">{h.name}</span>
                  <span className="rr-mono text-emerald-300 shrink-0 ml-2">{h.emergency_phone || '—'}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
