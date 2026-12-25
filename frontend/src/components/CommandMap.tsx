import { useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import type { Ambulance, Hospital, Incident, RoadEdge, RoadNode } from '../types';

interface Props {
  incidents: Incident[];
  ambulances: Ambulance[];
  hospitals: Hospital[];
  roadNodes: RoadNode[];
  roadEdges: RoadEdge[];
  selectedIncidentId?: string | null;
  onSelectIncident?: (id: string) => void;
  showRoadGraph?: boolean;
  offlineMode?: boolean;
  heightClass?: string;
}

export default function CommandMap({
  incidents,
  ambulances,
  hospitals,
  roadNodes,
  roadEdges,
  selectedIncidentId,
  onSelectIncident,
  showRoadGraph = true,
  offlineMode = false,
  heightClass = 'h-[470px]',
}: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const tileRef = useRef<L.TileLayer | null>(null);
  const overlayRef = useRef<L.LayerGroup | null>(null);
  const [tileError, setTileError] = useState(false);
  const [mapStyle, setMapStyle] = useState<'street' | 'dark'>('street');

  const nodeMap = useMemo(() => {
    const m: Record<string, RoadNode> = {};
    for (const n of roadNodes) m[n.id] = n;
    return m;
  }, [roadNodes]);

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;
    const map = L.map(containerRef.current, {
      center: [12.968, 77.606],
      zoom: 13,
      zoomControl: true,
    });
    const tiles = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenStreetMap contributors',
      maxZoom: 19,
    });
    tiles.on('tileerror', () => setTileError(true));
    tiles.on('tileload', () => setTileError(false));
    if (!offlineMode) tiles.addTo(map);
    const group = L.layerGroup().addTo(map);
    mapRef.current = map;
    tileRef.current = tiles;
    overlayRef.current = group;

    return () => {
      map.remove();
      mapRef.current = null;
    };
  }, []);

  // Swap tile provider between real OSM street map and dark map, or hide when offline
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (tileRef.current && map.hasLayer(tileRef.current)) {
      map.removeLayer(tileRef.current);
    }
    if (offlineMode) return;
    const url =
      mapStyle === 'street'
        ? 'https://tile.openstreetmap.org/{z}/{x}/{y}.png'
        : 'https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png';
    const next = L.tileLayer(url, {
      attribution: mapStyle === 'street' ? '&copy; OpenStreetMap contributors' : '&copy; OpenStreetMap &copy; CARTO',
      maxZoom: 19,
    });
    next.on('tileerror', () => setTileError(true));
    next.on('tileload', () => setTileError(false));
    next.addTo(map);
    next.bringToBack();
    tileRef.current = next;
  }, [offlineMode, mapStyle]);

  useEffect(() => {
    const group = overlayRef.current;
    const map = mapRef.current;
    if (!group || !map) return;
    group.clearLayers();

    // 1. Only highlight closed or heavily congested road corridors (keeps real street map clean!)
    if (showRoadGraph) {
      for (const e of roadEdges) {
        if (!e.is_closed && e.traffic_factor < 1.5 && !offlineMode) continue;
        const a = nodeMap[e.from_node];
        const b = nodeMap[e.to_node];
        if (!a || !b) continue;
        const color = e.is_closed ? '#dc2626' : e.traffic_factor >= 1.5 ? '#f59e0b' : '#475569';
        const line = L.polyline(
          [
            [a.lat, a.lng],
            [b.lat, b.lng],
          ],
          {
            color,
            weight: e.is_closed ? 5 : e.traffic_factor >= 1.5 ? 4 : 2,
            dashArray: e.is_closed ? '8 6' : undefined,
            opacity: e.is_closed ? 0.95 : 0.78,
          }
        );
        line.bindTooltip(
          `${e.road_name} • ${e.is_closed ? 'ROAD CLOSED' : `Heavy traffic (${e.traffic_factor}x)`}`,
          { sticky: true }
        );
        line.addTo(group);
      }
    }

    // 2. Real road routes (Stage 1 blue/cyan solid, Stage 2 emerald dashed)
    const activeIncidents = incidents.filter((i) => !['RESOLVED', 'FALSE_ALARM'].includes(i.status));
    for (const inc of activeIncidents) {
      const isSel = selectedIncidentId ? inc.id === selectedIncidentId : true;
      const opacity = isSel ? 0.95 : 0.35;

      if (inc.stage1_route?.coords?.length) {
        if (isSel && inc.stage1_route.alternatives) {
          for (const alt of inc.stage1_route.alternatives) {
            L.polyline(alt.coords, {
              color: '#64748b',
              weight: 3,
              dashArray: '6 8',
              opacity: 0.7,
            })
              .bindTooltip(`${alt.label}: ${alt.eta_min} min (${alt.distance_km} km)`)
              .addTo(group);
          }
        }
        // Dark casing for readability on light street map
        L.polyline(inc.stage1_route.coords, { color: '#0f172a', weight: isSel ? 8 : 5, opacity: opacity * 0.65 }).addTo(group);
        L.polyline(inc.stage1_route.coords, { color: '#0284c7', weight: isSel ? 5 : 3, opacity })
          .bindTooltip(`Ambulance → Victim: ${inc.stage1_route.eta_min ?? '—'} min • ${inc.stage1_route.distance_km} km`)
          .addTo(group);
      }
      if (inc.stage2_route?.coords?.length) {
        L.polyline(inc.stage2_route.coords, { color: '#064e3b', weight: isSel ? 7 : 4, opacity: opacity * 0.6 }).addTo(group);
        L.polyline(inc.stage2_route.coords, { color: '#10b981', weight: isSel ? 4.5 : 3, dashArray: '10 6', opacity })
          .bindTooltip(`Victim → Hospital: ${inc.stage2_route.eta_min ?? '—'} min • ${inc.stage2_route.distance_km} km`)
          .addTo(group);
      }
    }

    // 3. Hospitals (clear medical cross shield + ICU badge)
    for (const h of hospitals) {
      const col = h.ed_status === 'CLOSED' || h.ed_status === 'DIVERT' ? '#dc2626' : h.icu_beds_avail > 0 ? '#059669' : '#d97706';
      const icon = L.divIcon({
        className: 'rr-div-icon',
        html: `<div style="display:flex;align-items:center;gap:3px;padding:2px 6px;border-radius:8px;background:#ffffff;border:2px solid ${col};color:#0f172a;font-size:10px;font-weight:800;white-space:nowrap;box-shadow:0 3px 10px rgba(0,0,0,0.45);">
          <span style="color:${col};font-size:12px;">✚</span><span>ICU:${h.icu_beds_avail}</span>
        </div>`,
        iconSize: [58, 24],
        iconAnchor: [29, 12],
      });
      L.marker([h.lat, h.lng], { icon })
        .bindPopup(
          `<div class="text-xs space-y-1 min-w-[200px]">
            <div class="font-bold text-white">${h.name}</div>
            <div class="text-slate-300">${h.level} • ED: <b>${h.ed_status}</b></div>
            <div>Beds: <b>${h.general_beds_avail}/${h.general_beds_total}</b> | ICU: <b>${h.icu_beds_avail}/${h.icu_beds_total}</b> | Vent: <b>${h.ventilators_avail}</b></div>
            ${h.emergency_phone ? `<div class="text-cyan-300">ER Phone: ${h.emergency_phone}</div>` : ''}
          </div>`
        )
        .addTo(group);
    }

    // 4. Ambulances (recognizable ambulance SVG pill)
    for (const a of ambulances) {
      const bg = a.status === 'AVAILABLE' ? '#0284c7' : a.status === 'OUT_OF_SERVICE' ? '#475569' : '#ea580c';
      const icon = L.divIcon({
        className: 'rr-div-icon',
        html: `<div style="display:flex;align-items:center;gap:3px;padding:2px 7px;border-radius:999px;background:${bg};border:2px solid #ffffff;color:#ffffff;font-size:10px;font-weight:800;white-space:nowrap;box-shadow:0 3px 12px rgba(0,0,0,0.5);">
          <span>🚑</span><span>${a.callsign.replace('RR-', '').replace('MUTUAL-AID-', 'MA-')}</span>
        </div>`,
        iconSize: [74, 24],
        iconAnchor: [37, 12],
      });
      L.marker([a.lat, a.lng], { icon })
        .bindPopup(
          `<div class="text-xs space-y-1 min-w-[190px]">
            <div class="font-bold text-white">${a.callsign} (${a.capability_tier})</div>
            <div>Status: <b>${a.status}</b></div>
            <div>Driver: <b>${a.driver_name || 'Unassigned'}</b></div>
            ${a.driver_phone ? `<div class="text-cyan-300">Phone: ${a.driver_phone}</div>` : ''}
            <div class="text-slate-400">${a.network_type === 'mutual_aid' ? 'Mutual-Aid Unit' : 'Primary Fleet'}</div>
          </div>`
        )
        .addTo(group);
    }

    // 5. Victim / Accident Pin (pulsing warning triangle marker)
    for (const inc of activeIncidents) {
      const col =
        inc.severity === 'Critical' ? '#dc2626' : inc.severity === 'High' ? '#ea580c' : inc.severity === 'Moderate' ? '#0284c7' : '#7c3aed';
      const pulse = inc.severity === 'Critical' ? 'animate-ping' : '';
      const icon = L.divIcon({
        className: 'rr-div-icon',
        html: `<div style="position:relative;width:32px;height:32px;display:flex;align-items:center;justify-content:center;">
          <span class="${pulse}" style="position:absolute;width:28px;height:28px;border-radius:999px;background:${col};opacity:0.45;"></span>
          <span style="position:relative;width:26px;height:26px;border-radius:999px;background:${col};border:2.5px solid #fff;display:flex;align-items:center;justify-content:center;color:#fff;font-size:13px;font-weight:900;box-shadow:0 3px 10px rgba(0,0,0,0.55);">⚠</span>
        </div>`,
        iconSize: [32, 32],
        iconAnchor: [16, 16],
      });
      const marker = L.marker([inc.lat, inc.lng], { icon }).bindPopup(
        `<div class="text-xs space-y-1 min-w-[205px]">
          <div class="font-bold text-white">ACCIDENT: ${inc.id}</div>
          <div>Severity: <b>${inc.severity}</b> • Victims: <b>${inc.possible_victims}</b></div>
          <div>${inc.address_label}</div>
          <div>Status: <b>${inc.status}</b></div>
          <div class="text-amber-300">Family: ${inc.family_contact_status || 'UNKNOWN_NO_NUMBER'}</div>
        </div>`
      );
      if (onSelectIncident) marker.on('click', () => onSelectIncident(inc.id));
      marker.addTo(group);
    }

    if (selectedIncidentId) {
      const target = activeIncidents.find((i) => i.id === selectedIncidentId);
      if (target) map.panTo([target.lat, target.lng], { animate: true, duration: 0.4 });
    }
  }, [incidents, ambulances, hospitals, roadEdges, nodeMap, selectedIncidentId, showRoadGraph, offlineMode, onSelectIncident]);

  return (
    <div className="relative rounded-xl overflow-hidden border border-[#223043]">
      <div ref={containerRef} className={`${heightClass} w-full z-0`} />
      <div className="absolute top-3 right-3 z-[400] flex gap-1 bg-[#0c1421]/90 border border-[#223043] rounded-lg p-1 text-[10px] rr-mono">
        <button
          onClick={() => setMapStyle('street')}
          className={`px-2 py-0.5 rounded ${mapStyle === 'street' ? 'bg-cyan-500 text-[#07111d] font-bold' : 'text-slate-300'}`}
        >
          Street Map
        </button>
        <button
          onClick={() => setMapStyle('dark')}
          className={`px-2 py-0.5 rounded ${mapStyle === 'dark' ? 'bg-cyan-500 text-[#07111d] font-bold' : 'text-slate-300'}`}
        >
          Dark Map
        </button>
      </div>
      {(offlineMode || tileError) && (
        <div className="absolute top-3 left-14 z-[400] px-2.5 py-1 rounded-md text-[11px] rr-mono bg-[#0c1421]/90 border border-amber-500/40 text-amber-300">
          OFFLINE VECTOR VIEW — Cached road network active (no map tiles needed)
        </div>
      )}
      <div className="absolute bottom-3 left-3 z-[400] flex flex-wrap gap-2.5 px-2.5 py-1.5 rounded-lg bg-[#0c1421]/90 border border-[#223043] text-[10px] text-slate-200">
        <span>⚠ Accident / Victim</span>
        <span>🚑 Ambulance</span>
        <span><b className="text-emerald-400">✚</b> Hospital (ICU count)</span>
        <span className="text-sky-400 font-bold">━ Amb → Victim</span>
        <span className="text-emerald-400 font-bold">╍ Victim → Hospital</span>
        <span className="text-red-400 font-bold">╍ Closed Road</span>
      </div>
    </div>
  );
}
