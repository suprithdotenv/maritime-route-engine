"""VoyageIQ route engine (Phase 1).

Responsibilities: snapping, per-request (copy-on-request) graphs with hard constraints applied,
multi-leg routes through mandatory waypoints, antimeridian-safe regional refinement, a strict
segment-level validation gate, diverse alternative generation and rerouting comparisons.

Guarantee: every candidate returned with status "ok" has passed `RouteValidator.validate_route`
(exact water coverage + exclusion zones) for every segment. Otherwise the engine reports
`no_feasible_route` with a machine-readable reason code; it never returns an unvalidated route.
"""
from __future__ import annotations

import hashlib
import json
import logging
import time
import uuid
from dataclasses import dataclass, field
from typing import Any, Callable, Dict, List, Optional, Sequence, Tuple

import networkx as nx
import numpy as np
from pyproj import Geod

from app.core.lru import LRUCache
from app.core.concurrency import SubBudgetExceeded, BudgetExceeded, ComputeBudget, ComputeGate
from app.core.config import settings
from app.geo.geometry import (
    geodesic_distance_km, route_total_distance_km, crosses_antimeridian, densify_geodesic_polyline,
)
from app.geo.spatial_index import spatial_index as default_spatial_index
from app.routing.chokepoints import CHOKEPOINTS, check_for_chokepoint_limitation
from app.routing.constraints import ConstraintSet
from app.routing.corridor_repair import SegmentPolicy, repair_edge
from app.routing.global_graph import global_graph as default_global_graph, GRAPH_ALGORITHM_VERSION
from app.routing.local_routing import connect_point_to_graph, disconnect_point_from_graph
from app.routing.regional_refinement import regional_refiner as default_refiner
from app.routing.route_validation import route_validator as default_validator, VALIDATOR_VERSION
from app.routing.shortest_path import find_shortest_path

logger = logging.getLogger(__name__)

LonLat = Tuple[float, float]
_GEOD = Geod(ellps="WGS84")
ENGINE_VERSION = "route-engine/2.0.0"
KM_PER_NM = 1.852

DATA_LIMITATIONS = [
    "Routes are computed on OpenStreetMap-derived coastline water polygons (ODbL). They are a geographic "
    "foundation, not an authoritative nautical chart: depths, under-keel clearance, traffic separation "
    "schemes, wrecks, aids to navigation, notices to mariners and legal restrictions are NOT considered.",
    "Not for navigation. Routes are decision-support candidates that require review by a qualified "
    "maritime professional against official charts and publications.",
]

# Alternative-generation tuning
DIRECT_LOS_MAX_KM = 400.0
PENALTY_STRETCH_LIMIT = 1.5      # penalty-based alternatives must be <= 1.5x the shortest distance
MAX_SHARED_FRACTION = 0.6        # candidates sharing > 60% of their coarse length are "the same route"
MAX_REPAIR_ITERATIONS = 12       # coarse search repeats after removing edges that fail the exact check
CONNECTOR_SEARCH_NODES = 6       # nearest graph nodes tried by the raster water-path connector
CONNECTOR_SEARCH_KM = 900.0
WATER_CACHE_SIZE = 200_000       # exact segment results (~0.5 KB each)
CONNECTOR_CACHE_SIZE = 2_000     # harbour water paths for arbitrary points
REFINED_REPAIR_MAX_SEGMENTS = 8  # more failing refined segments than this: use the coarse fallback
REFINED_REPAIR_BUDGET_S = 10.0
CONNECTOR_RESOLUTIONS = ((0.03, 0.3), (0.01, 0.15), (0.004, 0.06))
OUTPUT_DENSIFY_KM = 20.0         # published geometry: straight (planar) pieces <= 20 km follow the geodesic


class RoutingFailure(Exception):
    def __init__(self, code: str, message: str, details: Optional[dict] = None):
        super().__init__(message)
        self.code = code
        self.message = message
        self.details = details or {}

    def to_dict(self) -> Dict[str, Any]:
        return {"code": self.code, "message": self.message, "details": self.details}


@dataclass
class CoarseRoute:
    legs: List[List[LonLat]]
    passages: List[str]
    distance_km: float
    strategy: str
    label: str
    method: str
    edges: Dict[frozenset, float] = field(default_factory=dict)


def remaining_route(route: List[LonLat], position: LonLat) -> Tuple[List[LonLat], float, int]:
    """The part of `route` still ahead of `position`: starts at the point of `route` nearest `position`
    (projection onto the nearest segment, local equirectangular approximation, antimeridian-aware).
    Returns (remaining_coords, geodesic distance position→projection km, segment index)."""
    import math
    best = (float("inf"), 0, route[0])
    for i, (a, b) in enumerate(zip(route, route[1:])):
        k = math.cos(math.radians(position[1]))
        def loc(p):
            dx = ((p[0] - position[0] + 180.0) % 360.0) - 180.0
            return dx * k, p[1] - position[1]
        ax, ay = loc(a)
        bx, by = loc(b)
        vx, vy = bx - ax, by - ay
        L = vx * vx + vy * vy
        t = 0.0 if L == 0 else max(0.0, min(1.0, -(ax * vx + ay * vy) / L))
        px, py = ax + t * vx, ay + t * vy
        d = px * px + py * py
        if d < best[0]:
            lon = position[0] + (px / k if k > 1e-9 else 0.0)
            lon = ((lon + 180.0) % 360.0) - 180.0
            proj = a if t == 0.0 else (b if t == 1.0 else (lon, position[1] + py))
            best = (d, i, proj)
    _, i, proj = best
    rem = [proj] + [p for p in route[i + 1:] if p != proj]
    if len(rem) < 2:
        rem = [proj, route[-1]] if proj != route[-1] else [route[-2], route[-1]]
    return rem, geodesic_distance_km(position, proj), i


# One gate per process: all engines share the process-wide GEOS state (see app/core/concurrency.py).
compute_gate = ComputeGate(max_waiting=settings.route_queue_max, wait_timeout_s=settings.route_queue_timeout_s)


class RouteEngine:
    def __init__(self, spatial=None, graph=None, refiner=None, validator=None, gate: Optional[ComputeGate] = None,
                 budget_s: Optional[float] = None):
        self.gate = gate or compute_gate
        self.budget_s = settings.route_compute_budget_s if budget_s is None else budget_s
        self.spatial = spatial or default_spatial_index
        self.graph = graph or default_global_graph
        self.refiner = refiner or default_refiner
        self.validator = validator or default_validator
        # Bounded LRU caches: arbitrary user coordinates must not grow memory without limit (PRI-013).
        self._water_cache = LRUCache(WATER_CACHE_SIZE)
        self._connector_cache = LRUCache(CONNECTOR_CACHE_SIZE)   # precomputed port connectors are pinned

    # ------------------------------------------------------------ metadata
    def versions(self) -> Dict[str, Any]:
        manifest = getattr(self.graph, "manifest", {}) or {}
        return {
            "engine": ENGINE_VERSION,
            "graph_algorithm": GRAPH_ALGORITHM_VERSION,
            "validator": VALIDATOR_VERSION,
            "dataset_fingerprint": manifest.get("dataset_fingerprint"),
            "graph_built_at": manifest.get("built_at"),
            "graph_nodes": manifest.get("nodes"),
            "graph_edges": manifest.get("edges"),
        }

    @staticmethod
    def request_hash(payload: Dict[str, Any]) -> str:
        return hashlib.sha256(json.dumps(payload, sort_keys=True, default=str).encode()).hexdigest()[:16]

    # ------------------------------------------------------------ snapping
    def snap_point(self, pt: LonLat, role: str, constraints: Optional[ConstraintSet]) -> Dict[str, Any]:
        res = self.spatial.snap(float(pt[0]), float(pt[1]))
        if not res.ok:
            raise RoutingFailure(
                "PORT_NOT_SNAPPABLE",
                f"{role.capitalize()} coordinate is situated inland and could not be mapped to navigable water "
                f"within the port search radius.",
                {"role": role, "input": list(pt)},
            )
        info = {"role": role, "input": list(pt), "snapped": list(res.point),
                "distance_km": res.distance_km, "method": res.method}
        if constraints is not None and not constraints.is_empty:
            zones = constraints.point_violations(*res.point)
            if zones:
                raise RoutingFailure(
                    "CONSTRAINT_CONFLICT",
                    f"The {role} lies inside an active exclusion zone; no route can start, end or pass there.",
                    {"role": role, "zone_ids": zones, "point": list(res.point)},
                )
        return info

    # ------------------------------------------------------- coarse search
    def _segment_ok_fn(self, constraints: Optional[ConstraintSet]) -> Optional[Callable[[LonLat, LonLat], bool]]:
        if constraints is None or constraints.is_empty:
            return None
        return constraints.segment_ok

    def _exact_water(self, u: LonLat, v: LonLat) -> bool:
        """Exact water check, cached per undirected segment (water geometry is static per process)."""
        key = frozenset((u, v))
        hit = self._water_cache.get(key)
        if hit is None:
            hit = self.spatial.segment_in_water_exact(u, v)
            self._water_cache.put(key, hit)
        return hit

    def _segment_exactly_ok(self, u: LonLat, v: LonLat, constraints) -> bool:
        if not self._exact_water(u, v):
            return False
        return constraints is None or constraints.is_empty or constraints.segment_ok(u, v)

    def _connect_by_water_path(self, G: nx.Graph, p: LonLat, constraints) -> List[LonLat]:
        """Connect `p` to the nearest reachable graph nodes through an exact-validated raster water path.
        Intermediate points become temporary `connector` nodes of this per-request graph."""
        # No zones and an empty zone set give identical paths, so they share one cache entry.
        key = (round(p[0], 4), round(p[1], 4),
               constraints.fingerprint() if constraints is not None and not constraints.is_empty else "")
        cached = self._connector_cache.get(key)
        policy = None
        if constraints is not None and not constraints.is_empty:
            policy = SegmentPolicy(segment_ok=constraints.segment_ok, point_blocked=constraints.points_blocked)
        if cached is None:
            nodes = [n for n in G.nodes if n != p and G.nodes[n].get("node_type") in ("ocean_grid", "chokepoint")]
            arr = np.asarray(nodes, dtype=float)
            _, _, dm = _GEOD.inv(np.full(len(arr), p[0]), np.full(len(arr), p[1]), arr[:, 0], arr[:, 1])
            order = np.argsort(dm)
            cached = []
            # A cold search from a point deep in a fjord or archipelago can be very expensive. Give it its own
            # limit so one pathological point fails fast (PORT_NOT_CONNECTABLE) instead of holding the
            # serialised engine for the whole request budget. The (possibly empty) result is cached, so
            # repeating the same point is cheap.
            try:
                with ComputeBudget.limited(settings.connector_search_budget_s, "harbour connection search"):
                    for j in order[:CONNECTOR_SEARCH_NODES]:
                        ComputeBudget.check("harbour connection search")
                        if dm[j] > CONNECTOR_SEARCH_KM * 1000:
                            break
                        path = repair_edge(self.spatial, p, nodes[j], resolutions=CONNECTOR_RESOLUTIONS,
                                           ok=policy, max_cells=600_000)
                        if path:
                            cached.append(path)
                            if len(cached) >= 2:
                                break
            except SubBudgetExceeded:
                logger.info("Harbour connection search for %s gave up after %.0f s (found %d path(s)).",
                            p, settings.connector_search_budget_s, len(cached))
            self._connector_cache.put(key, cached)
        reached = []
        for path in cached:
            if path[-1] not in G:
                continue
            for u, v in zip(path, path[1:]):
                for n in (u, v):
                    if n not in G:
                        G.add_node(n, node_type="connector")
                G.add_edge(u, v, weight=geodesic_distance_km(u, v), edge_type="port_connector")
            reached.append(path[1])
        return reached

    # ------------------------------------------------- connector cache (persisted)
    CONNECTOR_CACHE_FORMAT = 1

    def warm_connectors(self, points: Sequence[LonLat]) -> Dict[str, Any]:
        """Precompute harbour water-path connectors (no constraints) for `points`, e.g. the port catalogue.

        Mirrors what `_coarse_leg` does for a leg endpoint: snap, try straight connectors, and only when none
        passes the exact water check search a raster water path. Returns per-point statistics."""
        stats = {"points": 0, "needed_water_path": 0, "connected": 0, "seconds": 0.0}
        t0 = time.time()
        with self.gate.slot():
            G = self.graph.request_graph(None)
            for pt in points:
                stats["points"] += 1
                res = self.spatial.snap(float(pt[0]), float(pt[1]))
                if not res.ok:
                    continue
                p, conns = connect_point_to_graph(G, res.point, spatial=self.spatial, already_snapped=True)
                try:
                    ok = [n for n in conns if self._segment_exactly_ok(p, n, None)]
                    if not ok:
                        stats["needed_water_path"] += 1
                        if self._connect_by_water_path(G, p, None):
                            stats["connected"] += 1
                    else:
                        stats["connected"] += 1
                finally:
                    disconnect_point_from_graph(G, p)
                    G.remove_nodes_from([n for n, d in list(G.nodes(data=True)) if d.get("node_type") == "connector"])
        stats["seconds"] = round(time.time() - t0, 1)
        return stats

    def export_connectors(self) -> Dict[str, Any]:
        """Unconstrained connector paths as JSON-serialisable data, tied to the graph they were built for."""
        entries = [{"point": [k[0], k[1]], "paths": [[list(q) for q in path] for path in v]}
                   for k, v in self._connector_cache.items() if k[2] == ""]
        m = getattr(self.graph, "manifest", {}) or {}
        return {"format": self.CONNECTOR_CACHE_FORMAT, "graph_algorithm": GRAPH_ALGORITHM_VERSION,
                "dataset_fingerprint": m.get("dataset_fingerprint"), "engine": ENGINE_VERSION, "entries": entries}

    def import_connectors(self, data: Dict[str, Any]) -> int:
        """Load connectors exported by `export_connectors`; ignored (returns 0) if built for another graph."""
        m = getattr(self.graph, "manifest", {}) or {}
        if (data.get("format") != self.CONNECTOR_CACHE_FORMAT or data.get("graph_algorithm") != GRAPH_ALGORITHM_VERSION
                or data.get("dataset_fingerprint") != m.get("dataset_fingerprint")):
            logger.warning("Port connector cache was built for a different graph or dataset; ignoring it.")
            return 0
        n = 0
        for e in data.get("entries", []):
            key = (round(float(e["point"][0]), 4), round(float(e["point"][1]), 4), "")
            self._connector_cache.pin(key, [[(float(q[0]), float(q[1])) for q in path] for path in e["paths"]])
            n += 1
        return n

    def _coarse_leg(self, G: nx.Graph, a: LonLat, b: LonLat, constraints, weight) -> Tuple[List[LonLat], float]:
        """Shortest coarse path a→b whose every segment passes the EXACT water/zone check.

        Graph edges are built with sampled checks; edges that fail the exact check are removed from this
        request's graph and the search is repeated (QA-003), so thin land never produces a false no-route.
        """
        seg_ok = self._segment_ok_fn(constraints)
        d = geodesic_distance_km(a, b)
        if d < DIRECT_LOS_MAX_KM and self._segment_exactly_ok(a, b, constraints):
            return [a, b], d
        removed = 0
        for _ in range(MAX_REPAIR_ITERATIONS):
            ComputeBudget.check("coarse search")
            pa = pb = None
            try:
                pa, ca = connect_point_to_graph(G, a, spatial=self.spatial, already_snapped=True, edge_ok=seg_ok)
                pb, cb = connect_point_to_graph(G, b, spatial=self.spatial, already_snapped=True, edge_ok=seg_ok)
                # Drop connectors that fail the exact check before searching; if none survive, search a real
                # water path out to the graph (sheltered harbours behind islands/headlands).
                for p, conns in ((pa, ca), (pb, cb)):
                    for n in list(conns):
                        if not self._segment_exactly_ok(p, n, constraints):
                            G.remove_edge(p, n)
                            conns.remove(n)
                    if not conns:
                        conns.extend(self._connect_by_water_path(G, p, constraints))
                if not ca or not cb:
                    which = "start" if not ca else "end"
                    raise RoutingFailure(
                        "PORT_NOT_CONNECTABLE",
                        f"The leg {which} point could not be connected to the ocean graph without crossing land "
                        f"or an exclusion zone.",
                        {"point": list(a if not ca else b)},
                    )
                path, dist = find_shortest_path(G, pa, pb, weight=weight)
            finally:
                for p in (pa, pb):
                    if p is not None:
                        disconnect_point_from_graph(G, p)
            if not path or len(path) < 2:
                raise RoutingFailure(
                    "NO_FEASIBLE_ROUTE",
                    "No navigable path exists between these points in the represented water geometry under the "
                    "active constraints (the water bodies may be disconnected, or every passage is blocked).",
                    {"from": list(a), "to": list(b), "edges_removed_by_exact_check": removed},
                )
            path = [tuple(p) for p in path]
            bad = [(u, v) for u, v in zip(path, path[1:]) if not self._segment_exactly_ok(u, v, constraints)]
            if not bad:
                return path, dist
            for u, v in bad:
                if G.has_edge(u, v):          # connector edges vanish on disconnect; graph edges are removed
                    G.remove_edge(u, v)
                    removed += 1
        raise RoutingFailure("NO_FEASIBLE_ROUTE",
                             "No path passing exact segment validation was found within the repair budget.",
                             {"from": list(a), "to": list(b), "edges_removed_by_exact_check": removed})

    def _coarse_route(self, G: nx.Graph, points: List[LonLat], constraints, weight="weight",
                      strategy="shortest", label="Shortest distance", method="astar_shortest") -> CoarseRoute:
        legs, passages, total, edges = [], [], 0.0, {}
        for a, b in zip(points, points[1:]):
            path, _ = self._coarse_leg(G, a, b, constraints, weight)
            legs.append(path)
            for key in self.graph.passages_on_path(G, path):
                if key not in passages:
                    passages.append(key)
            for u, v in zip(path, path[1:]):
                d = geodesic_distance_km(u, v)
                total += d
                edges[frozenset((u, v))] = d
        return CoarseRoute(legs, passages, total, strategy, label, method, edges)

    # ---------------------------------------------------------- refinement
    def _refine_leg(self, coarse: List[LonLat], constraints, level: int) -> Tuple[List[LonLat], Dict[str, int]]:
        if len(coarse) <= 2:
            return list(coarse), {"nodes": len(coarse), "edges": max(0, len(coarse) - 1)}
        seg_ok = self._segment_ok_fn(constraints)
        pt_ok = None
        if constraints is not None and not constraints.is_empty:
            pt_ok = lambda x, y: not constraints.point_violations(x, y)
        # Refine each antimeridian-free piece separately; crossing edges are kept as-is.
        pieces: List[List[LonLat]] = [[coarse[0]]]
        for a, b in zip(coarse, coarse[1:]):
            if crosses_antimeridian(a, b):
                pieces.append([b])
            else:
                pieces[-1].append(b)
        out: List[LonLat] = []
        stats = {"nodes": 0, "edges": 0}
        for piece in pieces:
            if len(piece) >= 2:
                res = self.refiner.refine_route(piece, refinement_level=level, segment_ok=seg_ok,
                                                point_ok=pt_ok, spatial=self.spatial)
                refined = [tuple(p) for p in res["refined_route"]]
                stats["nodes"] += res["node_count"]
                stats["edges"] += res["edge_count"]
            else:
                refined = list(piece)
            if out and out[-1] == refined[0]:
                refined = refined[1:]
            out.extend(refined)
        return out, stats

    def _finalize(self, coarse: CoarseRoute, constraints, level: int) -> Dict[str, Any]:
        """Refine each leg, then apply the validation gate (refined → coarse fallback → failure)."""
        coords: List[LonLat] = []
        legs_info, warnings = [], []
        refine_nodes = refine_edges = 0
        for li, leg in enumerate(coarse.legs):
            ComputeBudget.check("refinement")
            refined, stats = self._refine_leg(leg, constraints, level)
            refine_nodes += stats["nodes"]
            refine_edges += stats["edges"]
            report = self.validator.validate_route(refined, constraints=constraints, spatial=self.spatial)
            source = "refined" if len(leg) > 2 else "direct"
            chosen = refined
            if not report["is_valid"]:
                repaired = self._repair_refined(refined, report, constraints)
                if repaired is not None and route_total_distance_km(repaired) < route_total_distance_km(leg):
                    rep_report = self.validator.validate_route(repaired, constraints=constraints, spatial=self.spatial)
                    if rep_report["is_valid"]:
                        chosen, report, source = repaired, rep_report, "refined_repaired"
            if not report["is_valid"]:
                fallback = self.validator.validate_route(leg, constraints=constraints, spatial=self.spatial)
                if fallback["is_valid"]:
                    chosen, report, source = leg, fallback, "coarse_fallback"
                    warnings.append(f"Leg {li + 1}: refined geometry failed validation; the validated coarse "
                                    f"geometry is returned instead.")
                else:
                    raise RoutingFailure(
                        "VALIDATION_FAILED",
                        f"Leg {li + 1} failed segment-level validation (both refined and coarse geometry).",
                        {"leg": li + 1, "invalid_segments": report["invalid_segments"][:10]},
                    )
            if coords and coords[-1] == chosen[0]:
                coords.extend(chosen[1:])
            else:
                coords.extend(chosen)
            legs_info.append({"leg": li + 1, "from": list(leg[0]), "to": list(leg[-1]),
                              "distance_km": round(route_total_distance_km(chosen), 2),
                              "geometry_source": source, "points": len(chosen)})
        # Publish densified geometry so the polyline is safe under both geodesic and planar (GeoJSON /
        # screen) readings (QA-002); the gate below validates exactly what is returned.
        coords = densify_geodesic_polyline(coords, max_step_km=OUTPUT_DENSIFY_KM)
        # Whole-route gate (also catches issues at leg joints)
        final_report = self.validator.validate_route(coords, constraints=constraints, spatial=self.spatial)
        if not final_report["is_valid"]:
            raise RoutingFailure("VALIDATION_FAILED", "Assembled route failed segment-level validation.",
                                 {"invalid_segments": final_report["invalid_segments"][:10]})
        return {"coordinates": coords, "legs": legs_info, "validation": final_report, "warnings": warnings,
                "regional_nodes": refine_nodes, "regional_edges": refine_edges}

    def _repair_refined(self, refined: List[LonLat], report: Dict[str, Any], constraints) -> Optional[List[LonLat]]:
        """Replace only the refined segments that failed exact validation by searched water paths.

        Refinement links corridor nodes with sampled checks, so a few segments can clip a headland or an
        island. Discarding the whole refined leg for that (falling back to the coarse 3.5° lattice path) made
        short coastal routes much longer than necessary (Rotterdam→Hamburg 999 km instead of ~550 km, PRI-006).
        Returns None if any failing segment cannot be repaired within its time limit."""
        if report.get("checks", {}).get("sanity") != "passed":
            return None                     # invalid coordinates are not repairable geometry
        bad = {int(seg["segment_index"]) for seg in report.get("invalid_segments", [])}
        if not bad or len(bad) > REFINED_REPAIR_MAX_SEGMENTS:
            return None
        policy = None
        if constraints is not None and not constraints.is_empty:
            policy = SegmentPolicy(segment_ok=constraints.segment_ok, point_blocked=constraints.points_blocked)
        out: List[LonLat] = [refined[0]]
        try:
            with ComputeBudget.limited(REFINED_REPAIR_BUDGET_S, "refined segment repair"):
                for i in range(len(refined) - 1):
                    a, b = tuple(refined[i]), tuple(refined[i + 1])
                    if i in bad:
                        path = repair_edge(self.spatial, a, b, resolutions=CONNECTOR_RESOLUTIONS, ok=policy,
                                           max_cells=600_000)
                        if not path:
                            return None
                        out.extend(path[1:])
                    else:
                        out.append(b)
        except SubBudgetExceeded:
            return None
        return out

    # ----------------------------------------------------------- public API
    def compute_route(
        self,
        origin: LonLat,
        destination: LonLat,
        *,
        waypoints: Sequence[LonLat] = (),
        constraints: Optional[ConstraintSet] = None,
        refinement_level: int = 1,
    ) -> Dict[str, Any]:
        """Single shortest feasible route (used by the legacy /route endpoint)."""
        res = self.generate_candidates(origin, destination, waypoints=waypoints, constraints=constraints,
                                       refinement_level=refinement_level, max_alternatives=1)
        return res

    def generate_candidates(
        self,
        origin: LonLat,
        destination: LonLat,
        *,
        waypoints: Sequence[LonLat] = (),
        constraints: Optional[ConstraintSet] = None,
        refinement_level: int = 1,
        max_alternatives: int = 3,
    ) -> Dict[str, Any]:
        """Up to `max_alternatives` validated candidates. Serialised through the compute gate (raises
        `EngineBusy`) and bounded by the compute budget (raises `BudgetExceeded` if not even the shortest
        route could be finished in time; alternatives are dropped with a warning when time runs short)."""
        with self.gate.slot(), ComputeBudget(self.budget_s).active():
            return self._generate_candidates(origin, destination, waypoints=waypoints, constraints=constraints,
                                             refinement_level=refinement_level,
                                             max_alternatives=max_alternatives)

    def _generate_candidates(
        self,
        origin: LonLat,
        destination: LonLat,
        *,
        waypoints: Sequence[LonLat] = (),
        constraints: Optional[ConstraintSet] = None,
        refinement_level: int = 1,
        max_alternatives: int = 3,
    ) -> Dict[str, Any]:
        t0 = time.time()
        timings: Dict[str, float] = {}
        warnings = list(check_for_chokepoint_limitation(tuple(origin), tuple(destination)))
        constraint_summary = constraints.summary() if constraints is not None else None
        base = {
            "candidates": [], "rejected": [], "snapping": [], "warnings": warnings,
            "constraints": constraint_summary, "versions": self.versions(),
            "data_limitations": DATA_LIMITATIONS, "requested_alternatives": max_alternatives,
        }

        # 1. Snap and constraint-check all route points
        try:
            snaps = [self.snap_point(origin, "origin", constraints)]
            for i, wp in enumerate(waypoints):
                s = self.snap_point(wp, f"waypoint {i + 1}", constraints)
                snaps.append(s)
            snaps.append(self.snap_point(destination, "destination", constraints))
        except RoutingFailure as f:
            return self._failure(base, f, t0, timings)
        base["snapping"] = snaps
        points = [tuple(s["snapped"]) for s in snaps]
        timings["snap_ms"] = round((time.time() - t0) * 1000, 1)

        # 2. Candidate pool on per-request coarse graphs
        t1 = time.time()
        G = self.graph.request_graph(constraints)
        timings["graph_prepare_ms"] = round((time.time() - t1) * 1000, 1)
        t1 = time.time()
        try:
            shortest = self._coarse_route(G, points, constraints)
        except RoutingFailure as f:
            return self._failure(base, f, t0, timings)
        pool: List[CoarseRoute] = [shortest]

        if max_alternatives > 1 and self._alternatives_time_left():
            # (a) passage avoidance: for each passage on the shortest route, the best route that avoids it
            for key in shortest.passages:
                if not self._alternatives_time_left(base["warnings"]):
                    break
                name = CHOKEPOINTS.get(key, {}).get("name", key)
                try:
                    Gb = self.graph.request_graph(constraints, blocked_passages={key})
                    pool.append(self._coarse_route(Gb, points, constraints, strategy=f"avoid:{key}",
                                                   label=f"Avoids {name}", method="astar_passage_avoidance"))
                except BudgetExceeded:
                    self._note_budget(base["warnings"])
                    break
                except RoutingFailure as f:
                    base["rejected"].append({"strategy": f"avoid:{key}", "label": f"Avoids {name}",
                                             "reason_code": f.code,
                                             "reason": f"No feasible route avoids {name}: {f.message}"})
            # (b) edge-penalty iterations for corridor diversity
            penalized: Dict[frozenset, float] = {}
            for it in range(2):
                if not self._alternatives_time_left(base["warnings"]):
                    break
                for cand in pool:
                    for e in cand.edges:
                        penalized[e] = penalized.get(e, 1.0) * 2.0
                pen = dict(penalized)

                def weight(u, v, d, pen=pen):
                    return d["weight"] * pen.get(frozenset((u, v)), 1.0)

                try:
                    pool.append(self._coarse_route(G, points, constraints, weight=weight,
                                                   strategy=f"penalty:{it + 1}", label="Alternative corridor",
                                                   method="astar_edge_penalty"))
                except BudgetExceeded:
                    self._note_budget(base["warnings"])
                    break
                except RoutingFailure:
                    break
        timings["candidate_pool_ms"] = round((time.time() - t1) * 1000, 1)

        # 3. Diversity selection
        selected = self._select_diverse(pool, max_alternatives, base["rejected"])

        # 4. Refine + validation gate
        t1 = time.time()
        results = []
        for cand in selected:
            try:
                fin = self._finalize(cand, constraints, refinement_level)
            except BudgetExceeded:
                if not results:
                    raise                        # not even the shortest route could be finished in time
                self._note_budget(base["warnings"])
                break
            except RoutingFailure as f:
                base["rejected"].append({"strategy": cand.strategy, "label": cand.label,
                                         "reason_code": f.code, "reason": f.message, "details": f.details})
                continue
            results.append((cand, fin))
        timings["refine_validate_ms"] = round((time.time() - t1) * 1000, 1)

        if not results:
            f = RoutingFailure("VALIDATION_FAILED" if selected else "NO_FEASIBLE_ROUTE",
                               "No candidate route passed segment-level validation.",
                               {"rejected": base["rejected"]})
            return self._failure(base, f, t0, timings)

        # 5. Assemble + explain (relative to the shortest validated candidate)
        results.sort(key=lambda r: route_total_distance_km(r[1]["coordinates"]))
        ref_km = route_total_distance_km(results[0][1]["coordinates"])
        ref_passages = set(results[0][0].passages)
        out = []
        for rank, (cand, fin) in enumerate(results):
            dist = route_total_distance_km(fin["coordinates"])
            # Refinement can make another candidate shorter than the coarse "shortest" one; only the route that is
            # actually shortest after refinement carries that label (PRI-012).
            if rank == 0:
                label = "Shortest distance"
            elif cand.strategy == "shortest":
                label = "Primary corridor"
            else:
                label = cand.label
            expl = self._explain(cand, dist, ref_km, ref_passages, rank)
            out.append({
                "id": f"cand_{uuid.uuid4().hex[:10]}",
                "rank": rank + 1,
                "label": label,
                "strategy": cand.strategy,
                "method": cand.method,
                "coordinates": [list(p) for p in fin["coordinates"]],
                "distance_km": round(dist, 2),
                "distance_nm": round(dist / KM_PER_NM, 1),
                "coarse_distance_km": round(cand.distance_km, 2),
                "coarse_coordinates": [list(p) for p in self._join_legs(cand.legs)],
                "refinement_level": refinement_level,
                "traversed_passages": [{"id": k, "name": CHOKEPOINTS.get(k, {}).get("name", k)} for k in cand.passages],
                "legs": fin["legs"],
                "validation": fin["validation"],
                "warnings": fin["warnings"],
                "explanation": expl,
                "regional_nodes_count": fin["regional_nodes"],
                "regional_edges_count": fin["regional_edges"],
            })
        base["candidates"] = out
        base["status"] = "ok"
        base["reason_code"] = None
        base["returned_alternatives"] = len(out)
        if len(out) < max_alternatives:
            base["fewer_alternatives_reason"] = (
                f"Only {len(out)} operationally distinct feasible route(s) were found; near-duplicate or "
                f"infeasible candidates were not padded into the result (see 'rejected')."
            )
        timings["total_ms"] = round((time.time() - t0) * 1000, 1)
        base["timings_ms"] = timings
        return base

    BUDGET_WARNING = ("The search for alternative routes was cut short by the server's compute time limit; "
                      "fewer alternatives than requested may be shown.")

    def _note_budget(self, warnings: List[str]) -> None:
        if self.BUDGET_WARNING not in warnings:
            warnings.append(self.BUDGET_WARNING)

    def _alternatives_time_left(self, warnings: Optional[List[str]] = None) -> bool:
        """Alternatives are optional: start another one only while at least half the budget remains, so the
        shortest route can always be refined and validated in time."""
        left = ComputeBudget.remaining()
        if left is None or left > 0.5 * self.budget_s:
            return True
        if warnings is not None:
            self._note_budget(warnings)
        return False

    @staticmethod
    def _join_legs(legs: List[List[LonLat]]) -> List[LonLat]:
        out: List[LonLat] = []
        for leg in legs:
            out.extend(leg[1:] if out and out[-1] == leg[0] else leg)
        return out

    def _select_diverse(self, pool: List[CoarseRoute], k: int, rejected: List[dict]) -> List[CoarseRoute]:
        shortest = pool[0]
        selected = [shortest]
        for cand in sorted(pool[1:], key=lambda c: c.distance_km):
            if len(selected) >= k:
                break
            if cand.strategy.startswith("penalty") and cand.distance_km > PENALTY_STRETCH_LIMIT * shortest.distance_km:
                rejected.append({"strategy": cand.strategy, "label": cand.label, "reason_code": "TOO_LONG",
                                 "reason": f"Alternative corridor is more than {PENALTY_STRETCH_LIMIT}x the shortest distance."})
                continue
            dup_of = None
            for s in selected:
                shared = sum(d for e, d in cand.edges.items() if e in s.edges)
                frac = shared / max(1e-9, min(cand.distance_km, s.distance_km))
                if frac > MAX_SHARED_FRACTION and set(cand.passages) == set(s.passages):
                    dup_of = s
                    break
            if dup_of is not None:
                rejected.append({"strategy": cand.strategy, "label": cand.label, "reason_code": "NOT_DISTINCT",
                                 "reason": f"Shares more than {int(MAX_SHARED_FRACTION * 100)}% of its path with "
                                           f"'{dup_of.label}' and uses the same passages."})
                continue
            selected.append(cand)
        return selected

    @staticmethod
    def _explain(cand: CoarseRoute, dist: float, ref_km: float, ref_passages: set, rank: int) -> List[str]:
        lines = []
        if rank == 0:
            lines.append(f"Shortest validated route found: {dist:,.0f} km ({dist / KM_PER_NM:,.0f} nm).")
        else:
            delta = dist - ref_km
            lines.append(f"{delta:+,.0f} km ({delta / ref_km * 100:+.1f}%) compared with the shortest route.")
        names = [CHOKEPOINTS.get(k, {}).get("name", k) for k in cand.passages]
        lines.append("Passes through: " + (", ".join(names) if names else "no registered chokepoint passage") + ".")
        avoided = ref_passages - set(cand.passages)
        if rank > 0 and avoided:
            lines.append("Avoids: " + ", ".join(CHOKEPOINTS.get(k, {}).get("name", k) for k in sorted(avoided)) + ".")
        if cand.method == "astar_edge_penalty":
            lines.append("Generated by penalising the corridors used by other candidates to find a distinct path.")
        lines.append("Ranking uses geographic distance only; weather, vessel, fuel and risk factors are not yet evaluated.")
        return lines

    def _failure(self, base: Dict[str, Any], f: RoutingFailure, t0: float, timings: Dict[str, float]) -> Dict[str, Any]:
        timings["total_ms"] = round((time.time() - t0) * 1000, 1)
        base.update({"status": "no_feasible_route", "reason_code": f.code, "message": f.message,
                     "failure_details": f.details, "candidates": [], "returned_alternatives": 0,
                     "timings_ms": timings})
        return base

    # ------------------------------------------------------------ validate
    def validate(self, coords: Sequence[LonLat], constraints: Optional[ConstraintSet] = None) -> Dict[str, Any]:
        with self.gate.slot(), ComputeBudget(self.budget_s).active():
            return self.validator.validate_route([tuple(c) for c in coords], constraints=constraints,
                                                 spatial=self.spatial)

    # ------------------------------------------------------------- reroute
    def reroute(
        self,
        current_position: LonLat,
        destination: LonLat,
        *,
        waypoints: Sequence[LonLat] = (),
        constraints: Optional[ConstraintSet] = None,
        previous_route: Optional[Sequence[LonLat]] = None,
        refinement_level: int = 1,
        max_alternatives: int = 3,
        speed_kn: Optional[float] = None,
    ) -> Dict[str, Any]:
        """Recompute from the current position and compare with the previous (remaining) route."""
        with self.gate.slot(), ComputeBudget(self.budget_s).active():
            return self._reroute(current_position, destination, waypoints=waypoints, constraints=constraints,
                                 previous_route=previous_route, refinement_level=refinement_level,
                                 max_alternatives=max_alternatives, speed_kn=speed_kn)

    def _reroute(self, current_position, destination, *, waypoints, constraints, previous_route, refinement_level,
                 max_alternatives, speed_kn) -> Dict[str, Any]:
        res = self.generate_candidates(current_position, destination, waypoints=waypoints,
                                       constraints=constraints, refinement_level=refinement_level,
                                       max_alternatives=max_alternatives)
        comparison: Dict[str, Any] = {"previous_route_provided": previous_route is not None}
        if previous_route is not None and len(previous_route) >= 2:
            full_prev = [tuple(p) for p in previous_route]
            prev, off_route_km, seg_idx = remaining_route(full_prev, tuple(current_position))
            prev_report = self.validate(prev, constraints)
            prev_km = route_total_distance_km(prev)
            zone_hits = sorted({z for s in prev_report["invalid_segments"] for z in s.get("zone_ids", [])})
            comparison.update({
                "previous_distance_km": round(prev_km, 2),
                "previous_distance_basis": "remaining part of the previous route, from the point on it nearest "
                                           "the current position",
                "previous_full_distance_km": round(route_total_distance_km(full_prev), 2),
                "current_position_off_route_km": round(off_route_km, 2),
                "previous_route_resume_segment": seg_idx,
                "previous_route_still_valid": prev_report["is_valid"],
                "previous_route_violations": prev_report["invalid_segments"][:20],
                "affected_zone_ids": zone_hits,
            })
            deltas = []
            for c in res.get("candidates", []):
                d = c["distance_km"] - prev_km
                entry = {"candidate_id": c["id"], "label": c["label"], "added_distance_km": round(d, 2),
                         "added_distance_nm": round(d / KM_PER_NM, 1)}
                if speed_kn and speed_kn > 0:
                    entry["expected_delay_hours"] = round(d / (speed_kn * KM_PER_NM), 2)
                    entry["delay_assumption"] = f"constant {speed_kn} kn speed through water, no currents/weather"
                deltas.append(entry)
            comparison["candidates"] = deltas
            if zone_hits:
                comparison["reason"] = ("The previous route intersects newly applied exclusion zone(s): "
                                        + ", ".join(zone_hits) + ".")
        res["comparison"] = comparison
        return res


# Singleton
route_engine = RouteEngine()
