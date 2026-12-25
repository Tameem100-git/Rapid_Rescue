"""Travel-time optimized ambulance routing engine.

Uses Dijkstra on the weighted road graph (traffic multipliers + road closures),
returning both Stage 1 (ambulance -> incident) and Stage 2 (incident -> hospital),
plus alternative paths. Includes adapter hook for external OSRM when OSRM_BASE_URL is set.

Note: Does NOT assume automatic traffic-signal preemption or ambulance-only lanes.
"""
from __future__ import annotations

import heapq
import math
import sqlite3
from typing import Any

import httpx

from . import config


_osrm_cache: dict[tuple[float, float, float, float], tuple[list[list[float]], float, float] | None] = {}


def _fetch_osrm_geometry(from_lat: float, from_lng: float, to_lat: float, to_lng: float) -> tuple[list[list[float]], float, float] | None:
    """Queries public OSRM for real road geometry (returns coords, distance_km, eta_min).
    Gracefully returns None when offline or unreachable."""
    key = (round(from_lat, 4), round(from_lng, 4), round(to_lat, 4), round(to_lng, 4))
    if key in _osrm_cache:
        return _osrm_cache[key]
    base = (config.OSRM_BASE_URL or "https://router.project-osrm.org").rstrip("/")
    url = f"{base}/route/v1/driving/{from_lng},{from_lat};{to_lng},{to_lat}?overview=full&geometries=geojson"
    try:
        with httpx.Client(timeout=1.8) as client:
            res = client.get(url)
            if res.status_code != 200:
                _osrm_cache[key] = None
                return None
            data = res.json()
            routes = data.get("routes") or []
            if not routes:
                _osrm_cache[key] = None
                return None
            r0 = routes[0]
            coords = [[p[1], p[0]] for p in r0["geometry"]["coordinates"]]
            result = (coords, round(r0["distance"] / 1000.0, 2), round(r0["duration"] / 60.0, 1))
            _osrm_cache[key] = result
            return result
    except Exception:
        _osrm_cache[key] = None
        return None


def haversine_km(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    r = 6371.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lng2 - lng1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.atan2(math.sqrt(a), math.sqrt(1 - a))


def find_nearest_node(conn: sqlite3.Connection, lat: float, lng: float) -> dict[str, Any]:
    rows = conn.execute("SELECT id, name, node_type, lat, lng FROM road_nodes").fetchall()
    best = None
    best_d = 1e9
    for r in rows:
        d = haversine_km(lat, lng, r["lat"], r["lng"])
        if d < best_d:
            best_d = d
            best = dict(r)
            best["offset_km"] = round(d, 3)
    return best  # type: ignore[return-value]


def _load_graph(conn: sqlite3.Connection) -> tuple[dict[str, dict[str, Any]], dict[str, list[dict[str, Any]]]]:
    nodes = {r["id"]: dict(r) for r in conn.execute("SELECT * FROM road_nodes").fetchall()}
    adj: dict[str, list[dict[str, Any]]] = {nid: [] for nid in nodes}
    for e in conn.execute("SELECT * FROM road_edges").fetchall():
        adj[e["from_node"]].append(dict(e))
    return nodes, adj


def _edge_travel_min(edge: dict[str, Any]) -> float:
    # Effective speed drops with traffic_factor (>1 means congestion)
    eff_speed = max(8.0, edge["base_speed_kmh"] / max(0.5, edge["traffic_factor"]))
    return (edge["distance_km"] / eff_speed) * 60.0


def _dijkstra(
    nodes: dict[str, dict[str, Any]],
    adj: dict[str, list[dict[str, Any]]],
    start: str,
    goal: str,
    penalized_edges: set[tuple[str, str]] | None = None,
    mode: str = "fastest",
) -> dict[str, Any] | None:
    if start not in nodes or goal not in nodes:
        return None
    penalized = penalized_edges or set()
    heap: list[tuple[float, str]] = [(0.0, start)]
    dist_cost: dict[str, float] = {start: 0.0}
    prev: dict[str, tuple[str, dict[str, Any]]] = {}

    while heap:
        cost, u = heapq.heappop(heap)
        if u == goal:
            break
        if cost > dist_cost.get(u, 1e12):
            continue
        for edge in adj.get(u, []):
            if edge["is_closed"]:
                continue
            v = edge["to_node"]
            if mode == "shortest":
                w = edge["distance_km"]
            else:
                w = _edge_travel_min(edge)
            if (u, v) in penalized:
                w *= 2.4
            nc = cost + w
            if nc < dist_cost.get(v, 1e12):
                dist_cost[v] = nc
                prev[v] = (u, edge)
                heapq.heappush(heap, (nc, v))

    if goal not in dist_cost:
        return None

    path_nodes = [goal]
    path_edges: list[dict[str, Any]] = []
    cur = goal
    while cur != start:
        p, e = prev[cur]
        path_edges.append(e)
        path_nodes.append(p)
        cur = p
    path_nodes.reverse()
    path_edges.reverse()

    total_dist = sum(e["distance_km"] for e in path_edges)
    total_time = sum(_edge_travel_min(e) for e in path_edges)
    avg_tf = (
        sum(e["traffic_factor"] for e in path_edges) / len(path_edges)
        if path_edges
        else 1.0
    )
    congestion = "LOW" if avg_tf < 1.25 else "MODERATE" if avg_tf < 1.65 else "HEAVY"

    coords = [[nodes[n]["lat"], nodes[n]["lng"]] for n in path_nodes]
    segments = [
        {
            "road_name": e["road_name"],
            "from": e["from_node"],
            "to": e["to_node"],
            "distance_km": round(e["distance_km"], 2),
            "traffic_factor": round(e["traffic_factor"], 2),
            "eta_min": round(_edge_travel_min(e), 2),
        }
        for e in path_edges
    ]

    return {
        "node_ids": path_nodes,
        "coords": coords,
        "distance_km": round(total_dist, 2),
        "eta_min": round(total_time, 1),
        "avg_traffic_factor": round(avg_tf, 2),
        "congestion": congestion,
        "segments": segments,
        "provider": "osrm_configured_fallback_graph" if config.OSRM_BASE_URL else "rapid_rescue_weighted_graph (simulated traffic)",
        "signal_preemption_note": "Traffic signal preemption & dedicated lanes require authorized municipal infrastructure integration.",
    }


def compute_route(
    conn: sqlite3.Connection,
    from_lat: float,
    from_lng: float,
    to_lat: float,
    to_lng: float,
    stage: str = "stage1",
) -> dict[str, Any]:
    nodes, adj = _load_graph(conn)
    start_node = find_nearest_node(conn, from_lat, from_lng)
    goal_node = find_nearest_node(conn, to_lat, to_lng)

    fastest = _dijkstra(nodes, adj, start_node["id"], goal_node["id"], mode="fastest")
    if not fastest:
        return {
            "reachable": False,
            "stage": stage,
            "error": "No open road path found due to active road closures",
            "coords": [[from_lat, from_lng], [to_lat, to_lng]],
            "distance_km": round(haversine_km(from_lat, from_lng, to_lat, to_lng), 2),
            "eta_min": None,
            "alternatives": [],
        }

    # Include exact start/end points in polyline
    fastest["coords"] = [[from_lat, from_lng]] + fastest["coords"] + [[to_lat, to_lng]]
    # Add small off-graph connector time
    connector_km = start_node.get("offset_km", 0.0) + goal_node.get("offset_km", 0.0)
    connector_min = (connector_km / 28.0) * 60.0
    fastest["distance_km"] = round(fastest["distance_km"] + connector_km, 2)
    fastest["eta_min"] = round(fastest["eta_min"] + connector_min, 1)
    fastest["reachable"] = True
    fastest["stage"] = stage
    fastest["start_node"] = start_node["name"]
    fastest["goal_node"] = goal_node["name"]

    # Compare shortest-distance route to prove fastest != shortest
    shortest = _dijkstra(nodes, adj, start_node["id"], goal_node["id"], mode="shortest")
    alternatives: list[dict[str, Any]] = []
    if shortest and shortest["node_ids"] != fastest["node_ids"]:
        shortest["label"] = "Shortest distance (slower in current traffic)"
        shortest["coords"] = [[from_lat, from_lng]] + shortest["coords"] + [[to_lat, to_lng]]
        shortest["distance_km"] = round(shortest["distance_km"] + connector_km, 2)
        shortest["eta_min"] = round(shortest["eta_min"] + connector_min, 1)
        alternatives.append(shortest)

    # Penalty-based practical alternative avoiding middle segment
    if len(fastest["node_ids"]) >= 3:
        pen: set[tuple[str, str]] = set()
        mid = len(fastest["node_ids"]) // 2
        pen.add((fastest["node_ids"][mid - 1], fastest["node_ids"][mid]))
        alt = _dijkstra(nodes, adj, start_node["id"], goal_node["id"], penalized_edges=pen, mode="fastest")
        if alt and alt["node_ids"] != fastest["node_ids"] and all(a["node_ids"] != alt["node_ids"] for a in alternatives):
            alt["label"] = "Alternative bypass route"
            alt["coords"] = [[from_lat, from_lng]] + alt["coords"] + [[to_lat, to_lng]]
            alt["distance_km"] = round(alt["distance_km"] + connector_km, 2)
            alt["eta_min"] = round(alt["eta_min"] + connector_min, 1)
            alternatives.append(alt)

    # When no roads are closed/heavily congested along the corridor and online, snap polyline to real OSRM streets
    has_closure_or_heavy = conn.execute("SELECT COUNT(*) c FROM road_edges WHERE is_closed=1 OR traffic_factor>=1.65").fetchone()["c"] > 0
    if not has_closure_or_heavy:
        net_row = conn.execute("SELECT value FROM system_state WHERE key='network_mode'").fetchone()
        if not net_row or net_row["value"] == "online":
            osrm = _fetch_osrm_geometry(from_lat, from_lng, to_lat, to_lng)
            if osrm:
                o_coords, o_dist, o_eta = osrm
                fastest["coords"] = o_coords
                fastest["distance_km"] = o_dist
                fastest["eta_min"] = round(o_eta * fastest["avg_traffic_factor"], 1)
                fastest["provider"] = "OSRM real road geometry + simulated traffic multiplier"
    else:
        # Snap each graph segment to real streets if possible; otherwise keep exact graph detour
        snapped: list[list[float]] = []
        ok_snap = True
        for i in range(len(fastest["node_ids"]) - 1):
            a = nodes[fastest["node_ids"][i]]
            b = nodes[fastest["node_ids"][i + 1]]
            seg_osrm = _fetch_osrm_geometry(a["lat"], a["lng"], b["lat"], b["lng"])
            if seg_osrm:
                snapped.extend(seg_osrm[0] if i == 0 else seg_osrm[0][1:])
            else:
                ok_snap = False
                break
        if ok_snap and len(snapped) >= 2:
            fastest["coords"] = [[from_lat, from_lng]] + snapped + [[to_lat, to_lng]]
            fastest["provider"] = "Weighted Dijkstra detour (closed/congested roads avoided) + OSRM street geometry"

    fastest["alternatives"] = alternatives
    fastest["shortest_vs_fastest_note"] = (
        f"Selected fastest route ({fastest['eta_min']} min, {fastest['distance_km']} km) over shorter congested option."
        if shortest and shortest["node_ids"] != fastest["node_ids"] and shortest["eta_min"] > fastest["eta_min"]
        else "Fastest route currently aligns with shortest open path."
    )
    return fastest
