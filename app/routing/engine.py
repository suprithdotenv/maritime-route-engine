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

from app.geo.geometry import (
    geodesic_distance_km, route_total_distance_km, crosses_antimeridian, densify_geodesic_polyline,
)
from app.geo.spatial_index import spatial_index as default_spatial_index
from app.routing.chokepoints import CHOKEPOINTS, check_for_chokepoint_limitation
from app.routing.constraints import ConstraintSet
from app.routing.global_graph import global_graph as default_global_graph, GRAPH_ALGORITHM_VERSION
from app.routing.local_routing import connect_point_to_graph, disconnect_point_from_graph
from app.routing.regional_refinement import regional_refiner as default_refiner
from app.routing.route_validation import route_validator as default_validator, VALIDATOR_VERSION
from app.routing.shortest_path import find_shortest_path

logger = logging.getLogger(__name__)

LonLat = Tuple[float, float]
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


class RouteEngine:
    def __init__(self, spatial=None, graph=None, refiner=None, validator=None):
        self.spatial = spatial or default_spatial_index
        self.graph = graph or default_global_graph
        self.refiner = refiner or default_refiner
        self.validator = validator or default_validator
        self._water_cache: Dict[frozenset, bool] = {}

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
            if len(self._water_cache) < 500_000:
                self._water_cache[key] = hit
        return hit

    def _segment_exactly_ok(self, u: LonLat, v: LonLat, constraints) -> bool:
        if not self._exact_water(u, v):
            return False
        return constraints is None or constraints.is_empty or constraints.segment_ok(u, v)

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
            pa = pb = None
            try:
                pa, ca = connect_point_to_graph(G, a, spatial=self.spatial, already_snapped=True, edge_ok=seg_ok)
                pb, cb = connect_point_to_graph(G, b, spatial=self.spatial, already_snapped=True, edge_ok=seg_ok)
                # Drop connectors that fail the exact check before searching
                for p, conns in ((pa, ca), (pb, cb)):
                    for n in list(conns):
                        if not self._segment_exactly_ok(p, n, constraints):
                            G.remove_edge(p, n)
                            conns.remove(n)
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
            refined, stats = self._refine_leg(leg, constraints, level)
            refine_nodes += stats["nodes"]
            refine_edges += stats["edges"]
            report = self.validator.validate_route(refined, constraints=constraints, spatial=self.spatial)
            source = "refined" if len(leg) > 2 else "direct"
            chosen = refined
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

        if max_alternatives > 1:
            # (a) passage avoidance: for each passage on the shortest route, the best route that avoids it
            for key in shortest.passages:
                name = CHOKEPOINTS.get(key, {}).get("name", key)
                try:
                    Gb = self.graph.request_graph(constraints, blocked_passages={key})
                    pool.append(self._coarse_route(Gb, points, constraints, strategy=f"avoid:{key}",
                                                   label=f"Avoids {name}", method="astar_passage_avoidance"))
                except RoutingFailure as f:
                    base["rejected"].append({"strategy": f"avoid:{key}", "label": f"Avoids {name}",
                                             "reason_code": f.code,
                                             "reason": f"No feasible route avoids {name}: {f.message}"})
            # (b) edge-penalty iterations for corridor diversity
            penalized: Dict[frozenset, float] = {}
            for it in range(2):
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
            label = "Shortest distance" if rank == 0 else cand.label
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
        return self.validator.validate_route([tuple(c) for c in coords], constraints=constraints, spatial=self.spatial)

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
