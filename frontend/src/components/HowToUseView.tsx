import { BookOpen, ArrowRight, ShieldCheck, Building2, PhoneCall, Users } from 'lucide-react';

export default function HowToUseView({ onNavigate }: { onNavigate: (tab: string) => void }) {
  const roles = [
    {
      title: 'Citizens & Bystanders (Open Access)',
      icon: PhoneCall,
      color: 'text-red-300 border-red-500/30',
      desc: 'No login required. Submit one-tap SOS reports with GPS or manual landmark, open offline SMS distress beacon if mobile data is unavailable, view nearby hospitals, and register personal ICE family emergency contacts.',
    },
    {
      title: 'Ambulance Drivers (Driver Security Code)',
      icon: ShieldCheck,
      color: 'text-amber-300 border-amber-500/30',
      desc: 'View assigned dispatches, acknowledge calls, follow lowest-traffic road routing to the incident and destination hospital, and update mission status (En Route → On Scene → Transporting → At Hospital).',
    },
    {
      title: 'Hospital ER Staff (Hospital Security Code)',
      icon: Building2,
      color: 'text-emerald-300 border-emerald-500/30',
      desc: 'Maintain real-time general bed, ICU, ventilator, and receiving-bay availability. Accept or decline incoming ambulance requests so crews never arrive at an unequipped or full emergency room.',
    },
    {
      title: 'Government / NGO Administrators (Admin Security Code)',
      icon: Users,
      color: 'text-cyan-300 border-cyan-500/30',
      desc: 'Manage registered CCTV and mobile cameras, ambulance driver phone numbers, hospital emergency contacts, security access codes, team approvals, incident verification, priority queues, traffic closures, and audit logs.',
    },
  ];

  const guide = [
    { tab: 'bystander', title: 'Public Emergency SOS & Offline Beacon', desc: 'Report an accident quickly without registration. Includes satellite GPS capture (works without mobile data) and a one-tap SMS beacon opening your phone SMS app with coordinates.' },
    { tab: 'profile', title: 'ICE Family & Medical Profile', desc: 'Citizens register blood group, allergies, vehicle plate, and family phone numbers so responders can immediately contact relatives if the person is injured or unconscious.' },
    { tab: 'fieldcam', title: 'Camera Monitoring & Field Capture', desc: 'Connect registered CCTV or mobile field cameras to analyze captured frames. Calm/empty photos return No Accident Detected. Unverified single-camera alerts wait for corroboration or operator confirmation.' },
    { tab: 'command', title: 'Live Operations Map', desc: 'Displays OpenStreetMap street maps (with Dark toggle and offline vector fallback), active victims, ambulances, hospitals with ICU counts, closures, and fastest routes.' },
    { tab: 'navigation', title: 'Traffic & Route Management', desc: 'Increase traffic congestion or close flooded/blocked roads to immediately recalculate Stage 1 (Ambulance → Victim) and Stage 2 (Victim → Hospital) routes.' },
    { tab: 'dispatch', title: 'Central Dispatch Engine', desc: 'Assigns ambulances atomically using ETA, medical tier, onboard equipment, and capacity — never solely by distance and never by commercial bidding.' },
    { tab: 'hospitals', title: 'Hospital Coordination & Bed Registry', desc: 'Verified bed, ICU, ventilator, and specialist directory with timestamped updates and acceptance acknowledgements.' },
    { tab: 'registry', title: 'Admin Registry & Security Codes', desc: 'Add/remove CCTV or mobile cameras, edit ambulance driver phone numbers, hospital ER contacts, and rotate role security codes.' },
  ];

  return (
    <div className="space-y-4">
      <div className="rr-card p-5 border-cyan-500/30 space-y-2">
        <div className="text-[11px] rr-mono uppercase tracking-wider text-cyan-400 flex items-center gap-1.5">
          <BookOpen className="w-3.5 h-3.5" /> OFFICIAL OPERATIONS MANUAL
        </div>
        <h2 className="text-xl font-bold text-white">RAPID RESCUE — Public, Government & NGO Guide</h2>
        <p className="text-xs text-slate-300 leading-relaxed max-w-3xl">
          RAPID RESCUE is a public-interest emergency response coordination platform designed for road-safety authorities, municipal agencies, emergency medical services, hospitals, NGOs, and citizens. Allocations are strictly governed by verified medical capacity, urgency, and travel time — never commissions or commercial bidding.
        </p>
      </div>

      {/* Role Overview */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        {roles.map((r) => {
          const Icon = r.icon;
          return (
            <div key={r.title} className={`rr-card p-4 border ${r.color} space-y-1.5 text-xs`}>
              <div className="font-bold text-sm text-white flex items-center gap-2">
                <Icon className="w-4 h-4 shrink-0" /> {r.title}
              </div>
              <p className="text-slate-300 leading-relaxed">{r.desc}</p>
            </div>
          );
        })}
      </div>

      {/* Low-Connectivity & Unknown Victim Protocols */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
        <div className="rr-card p-4 space-y-1.5">
          <div className="font-bold text-sm text-amber-300">Low-Internet & No-Internet Operation</div>
          <ul className="list-disc list-inside text-slate-300 space-y-1">
            <li><b>GPS works without internet:</b> Smartphones compute latitude/longitude directly from satellites.</li>
            <li><b>SMS Coordinate Beacon:</b> When mobile data drops, citizens tap <b>Send via SMS</b> to transmit coordinates over basic 2G/3G GSM cellular service.</li>
            <li><b>Offline Storage & Sync:</b> Reports submitted with zero signal are saved locally on the device and queued for retry once connectivity returns.</li>
            <li><b>Cached Hospital Directory:</b> Previously loaded hospitals and emergency phone numbers remain viewable offline.</li>
          </ul>
        </div>
        <div className="rr-card p-4 space-y-1.5">
          <div className="font-bold text-sm text-emerald-300">Unidentified Victim / Walking Pedestrian Protocol</div>
          <ul className="list-disc list-inside text-slate-300 space-y-1">
            <li>The platform <b>never assumes</b> a family phone number exists or falsely marks a relative as notified.</li>
            <li>If the victim matches a registered <b>ICE Medical Profile</b> (phone or vehicle plate), the listed family contact is alerted immediately.</li>
            <li>If unregistered/unconscious, the incident is honestly tagged <b>UNKNOWN_NO_NUMBER</b> and escalated to police/hospital social-work identification workflows.</li>
            <li>Once identified, authorized staff attach the family contact and trigger the SMS update.</li>
          </ul>
        </div>
      </div>

      {/* Module Reference */}
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3">
        {guide.map((g) => (
          <div key={g.tab} className="rr-card p-3.5 flex flex-col justify-between gap-2 text-xs">
            <div className="space-y-1">
              <div className="font-bold text-white">{g.title}</div>
              <p className="text-slate-400 leading-relaxed">{g.desc}</p>
            </div>
            <button onClick={() => onNavigate(g.tab)} className="inline-flex items-center gap-1 text-cyan-400 hover:text-cyan-300 font-semibold">
              Open <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}
