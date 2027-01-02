import hashlib
import json
import logging
import os
import pickle
import threading
import time
from pathlib import Path
from typing import Tuple, List, Optional, Dict, Any, Iterable

import networkx as nx
import numpy as np
from shapely.geometry import Point, MultiLineString
from shapely.strtree import STRtree

from app.core.config import settings
from app.geo import inland_waterways
from app.geo.artifacts import ArtifactError, load_manifest, verify_file
from app.geo.spatial_index import spatial_index as default_spatial_index
from app.geo.geometry import geodesic_distance_km, geodesic_lines
from app.routing.chokepoints import get_supported_chokepoints
from app.routing.corridor_repair import repair_edge

logger = logging.getLogger(__name__)

GRAPH_ALGORITHM_VERSION = "global-graph/2.2.0"  # 2.0: antimeridian, passage tags, manifest; 2.1: exact corridor repair;
#                                                 2.2: inland waterway channels (Panama Canal) in the water geometry


def _registry_hash(registry: Dict[str, Any]) -> str:
    return hashlib.sha256(json.dumps(registry, sort_keys=True, default=str).encode()).hexdigest()[:16]


class GlobalRoutingGraph:
    """Sparse global ocean graph: 3.5° water lattice + curated passage corridors.

    The shared graph is read-only after load. Per-request work uses `request_graph()`, which returns
    a copy with constrained edges removed and onto which query ports may be attached safely.
    """

    def __init__(
        self,
        cache_path: Path = settings.global_graph_cache_path,
        grid_step_deg: float = settings.global_grid_step_deg,
        spatial=None,
        lat_range: Tuple[float, float] = (-70.0, 75.0),
        dataset_fingerprint: Optional[str] = None,
        passages: Optional[Dict[str, Any]] = None,
    ):
        self.passages = passages if passages is not None else get_supported_chokepoints()
        self.cache_path = Path(cache_path) if cache_path else None
        self.grid_step_deg = grid_step_deg
        self.spatial = spatial or default_spatial_index
        self.lat_range = lat_range
        self._dataset_fingerprint = dataset_fingerprint
        self._graph: Optional[nx.Graph] = None
        self._node_tree: Optional[STRtree] = None
        self._nodes_list: Optional[List[Tuple[float, float]]] = None
        self._edge_keys: Optional[List[Tuple[Any, Any]]] = None
        self._edge_lines: Optional[np.ndarray] = None
        self._lock = threading.Lock()
        self.manifest: Dict[str, Any] = {}

    # ----------------------------------------------------------------- props
    @property
    def manifest_path(self) -> Optional[Path]:
        return self.cache_path.with_suffix(".manifest.json") if self.cache_path else None

    @property
    def is_loaded(self) -> bool:
        return self._graph is not None

    @property
    def graph(self) -> nx.Graph:
        if self._graph is None:
            self.load_or_build()
        return self._graph

    @property
    def nodes_list(self) -> List[Tuple[float, float]]:
        if self._nodes_list is None:
            self._nodes_list = list(self.graph.nodes)
        return self._nodes_list

    @property
    def node_tree(self) -> STRtree:
        if self._node_tree is None:
            self._node_tree = STRtree([Point(n) for n in self.nodes_list])
        return self._node_tree

    def dataset_fingerprint(self) -> str:
        if self._dataset_fingerprint:
            return self._dataset_fingerprint
        geoms = self.spatial.geometries
        b = np.round(np.array([g.bounds for g in geoms[:: max(1, len(geoms) // 500)]]), 4)
        self._dataset_fingerprint = f"n={len(geoms)};h={hashlib.sha256(b.tobytes()).hexdigest()[:16]}"
        return self._dataset_fingerprint

    def expected_manifest(self) -> Dict[str, Any]:
        return {
            "algorithm_version": GRAPH_ALGORITHM_VERSION,
            "grid_step_deg": self.grid_step_deg,
            "lat_range": list(self.lat_range),
            "passage_registry_hash": _registry_hash(self.passages),
            "dataset_fingerprint": self.dataset_fingerprint(),
            # Channel polygons added to the water geometry (only when the index includes them).
            "inland_waterways": inland_waterways.content_hash()
            if getattr(self.spatial, "include_inland_waterways", False) else "none",
        }

    # ----------------------------------------------------------- load/build
    def load_or_build(self, allow_build: Optional[bool] = None) -> nx.Graph:
        """Load the graph from cache if its manifest matches the current inputs; otherwise rebuild it when
        allowed (VOYAGEIQ_GRAPH_BUILD_ON_START), else raise `ArtifactError`.

        When artifact verification is on, the pickle's SHA-256 is checked against artifacts.manifest.json
        before it is unpickled (unpickling untrusted bytes can execute code).
        """
        allow_build = settings.graph_build_on_start if allow_build is None else allow_build
        if self.cache_path is None:      # in-memory graph (tests, tooling): nothing to load, always build
            allow_build = True
        with self._lock:
            if self._graph is not None:
                return self._graph
            expected = self.expected_manifest()
            problem: Optional[ArtifactError] = None
            if self.cache_path and self.cache_path.exists() and self.manifest_path.exists():
                try:
                    stored = json.loads(self.manifest_path.read_text())
                    if all(stored.get(k) == v for k, v in expected.items()):
                        self._verify_pickle()
                        t0 = time.time()
                        with open(self.cache_path, "rb") as f:
                            graph = pickle.load(f)  # verified or trusted internal artefact (ADR-07)
                        self._check_graph(graph)
                        self._graph = graph
                        self.manifest = stored
                        logger.info(
                            f"Loaded global graph ({self._graph.number_of_nodes()} nodes, "
                            f"{self._graph.number_of_edges()} edges) in {time.time()-t0:.2f}s"
                        )
                        return self._graph
                    stale = sorted(k for k, v in expected.items() if stored.get(k) != v)
                    problem = ArtifactError("GRAPH_CACHE_STALE",
                                            f"Global graph cache was built from different inputs ({', '.join(stale)}).")
                except ArtifactError as e:
                    problem = e
                except Exception as e:  # corrupted manifest/cache
                    problem = ArtifactError("GRAPH_CACHE_CORRUPT", f"Could not load graph cache: {type(e).__name__}: {e}")
            elif self.cache_path and self.cache_path.exists():
                problem = ArtifactError("GRAPH_CACHE_STALE", "Global graph cache has no manifest (pre-v2 cache).")
            else:
                problem = ArtifactError("GRAPH_CACHE_MISSING", f"Global graph cache {self.cache_path} not found.")

            if not allow_build:
                raise ArtifactError(problem.code, f"{problem} Graph building at startup is disabled "
                                    f"(VOYAGEIQ_GRAPH_BUILD_ON_START=false); run: python -m scripts.data_pipeline build")
            logger.warning(f"{problem} Rebuilding (this takes several minutes).")

            G, stats = self._build()
            self._graph = G
            self.manifest = {
                **expected,
                "nodes": G.number_of_nodes(),
                "edges": G.number_of_edges(),
                "built_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
                "build_stats": stats,
            }
            if self.cache_path:
                try:
                    self.save()
                except OSError as e:     # read-only data volume: keep serving from memory
                    logger.warning(f"Could not write graph cache ({e}); the graph will be rebuilt on next start.")
            return self._graph

    def save(self) -> None:
        """Write pickle + manifest atomically (temp file + rename), so a crash never leaves a torn cache."""
        self.cache_path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.cache_path.with_suffix(".pickle.tmp")
        with open(tmp, "wb") as f:
            pickle.dump(self._graph, f, protocol=pickle.HIGHEST_PROTOCOL)
        os.replace(tmp, self.cache_path)
        tmpm = self.manifest_path.with_suffix(".json.tmp")
        tmpm.write_text(json.dumps(self.manifest, indent=2))
        os.replace(tmpm, self.manifest_path)
        logger.info(f"Saved global graph cache + manifest to {self.cache_path}")

    def _verify_pickle(self) -> None:
        if settings.verify_artifacts == "off" or self.cache_path != settings.global_graph_cache_path:
            return
        manifest = load_manifest(settings.artifact_manifest_path)
        if manifest is None:
            raise ArtifactError("ARTIFACT_MANIFEST_MISSING",
                                f"Artifact verification is on but {settings.artifact_manifest_path} does not exist; "
                                f"refusing to unpickle an unverified graph.")
        verify_file(self.cache_path.parent, manifest, self.cache_path.name)
        verify_file(self.cache_path.parent, manifest, self.manifest_path.name)

    @staticmethod
    def _check_graph(graph) -> None:
        if not isinstance(graph, nx.Graph) or graph.number_of_nodes() == 0 or graph.number_of_edges() == 0:
            raise ArtifactError("GRAPH_CACHE_CORRUPT", "Global graph cache does not contain a usable graph.")

    def _build(self) -> Tuple[nx.Graph, Dict[str, Any]]:
        logger.info(f"Building global sparse maritime graph (grid {self.grid_step_deg}°)...")
        t0 = time.time()
        G = nx.Graph()
        step = self.grid_step_deg
        stats: Dict[str, Any] = {}

        # 1. Coarse water lattice (vectorised water test)
        lats = np.arange(self.lat_range[0], self.lat_range[1], step)
        lons = np.arange(-180.0, 180.0, step)
        LON, LAT = np.meshgrid(lons, lats)
        flat_lon, flat_lat = LON.ravel(), LAT.ravel()
        in_water = self.spatial.points_in_water(flat_lon, flat_lat)
        for lon, lat in zip(flat_lon[in_water], flat_lat[in_water]):
            G.add_node((round(float(lon), 4), round(float(lat), 4)), node_type="ocean_grid")
        stats["grid_nodes"] = int(in_water.sum())

        # 2. Curated passage corridors (edges validated; invalid edges logged and kept out)
        chokepoint_endpoints = []
        invalid_corridor_edges = []
        repaired_corridor_edges = []
        for chk_key, chk_data in self.passages.items():
            corridor = chk_data["corridor"]
            prev = None
            for pt in corridor:
                coord = (round(float(pt[0]), 4), round(float(pt[1]), 4))
                if coord not in G:
                    G.add_node(coord, node_type="chokepoint", chokepoint=chk_key)
                if prev is not None:
                    if self.spatial.segment_in_water_exact(prev, coord):
                        G.add_edge(prev, coord, weight=geodesic_distance_km(prev, coord),
                                   edge_type="chokepoint_corridor", chokepoint=chk_key)
                    else:
                        # Curated waypoints clip a bank: replace the edge by an exact-validated water path.
                        path = repair_edge(self.spatial, prev, coord)
                        if path is None:
                            invalid_corridor_edges.append({"passage": chk_key, "from": prev, "to": coord})
                            logger.error(f"Passage '{chk_key}' edge {prev}->{coord} crosses land and no water "
                                         f"path was found; edge omitted (passage may be unusable).")
                        else:
                            for u, v in zip(path, path[1:]):
                                for n in (u, v):
                                    if n not in G:
                                        G.add_node(n, node_type="chokepoint", chokepoint=chk_key)
                                G.add_edge(u, v, weight=geodesic_distance_km(u, v),
                                           edge_type="chokepoint_corridor", chokepoint=chk_key)
                            repaired_corridor_edges.append({"passage": chk_key, "from": prev, "to": coord,
                                                            "replacement_points": len(path)})
                prev = coord
            chokepoint_endpoints.append((round(float(corridor[0][0]), 4), round(float(corridor[0][1]), 4)))
            chokepoint_endpoints.append((round(float(corridor[-1][0]), 4), round(float(corridor[-1][1]), 4)))
        stats["invalid_corridor_edges"] = invalid_corridor_edges
        stats["repaired_corridor_edges"] = repaired_corridor_edges

        # 3. Lattice edges (incl. across the antimeridian)
        all_nodes = list(G.nodes)
        tree = STRtree([Point(n) for n in all_nodes])
        max_search_deg = step * 1.8
        ocean = {n for n in all_nodes if G.nodes[n].get("node_type") == "ocean_grid"}

        def try_edge(n1, n2, max_km, step_km, edge_type):
            if n1 == n2 or G.has_edge(n1, n2):
                return
            d_km = geodesic_distance_km(n1, n2)
            if d_km < max_km and self.spatial.is_edge_valid(n1, n2, max_step_km=step_km):
                G.add_edge(n1, n2, weight=d_km, edge_type=edge_type)

        dateline_edges_before = 0
        for i, n1 in enumerate(all_nodes):
            if n1 not in ocean:
                continue
            for c in tree.query(Point(n1).buffer(max_search_deg)):
                n2 = all_nodes[c]
                if c > i and n2 in ocean:
                    try_edge(n1, n2, 700.0, 15.0, "ocean_edge")
            # Wrap-around neighbours across ±180°
            if n1[0] >= 180.0 - max_search_deg:
                shifted = Point(n1[0] - 360.0, n1[1]).buffer(max_search_deg)
                for c in tree.query(shifted):
                    n2 = all_nodes[c]
                    if n2 in ocean and n2[0] <= -180.0 + max_search_deg:
                        before = G.number_of_edges()
                        try_edge(n1, n2, 700.0, 15.0, "ocean_edge")
                        dateline_edges_before += G.number_of_edges() - before
        stats["antimeridian_edges"] = dateline_edges_before

        # 4. Connect passage endpoints to visible lattice nodes
        for ep in chokepoint_endpoints:
            for c in tree.query(Point(ep).buffer(max_search_deg * 2.0)):
                n2 = all_nodes[c]
                if n2 in ocean:
                    try_edge(ep, n2, 900.0, 10.0, "portal_connection")

        comps = sorted((len(c) for c in nx.connected_components(G)), reverse=True)
        stats["components"] = len(comps)
        stats["largest_component"] = comps[0] if comps else 0
        stats["build_seconds"] = round(time.time() - t0, 1)
        logger.info(
            f"Global graph built in {stats['build_seconds']}s: {G.number_of_nodes()} nodes, "
            f"{G.number_of_edges()} edges, {stats['antimeridian_edges']} antimeridian edges, "
            f"{len(comps)} components (largest {stats['largest_component']})."
        )
        return G, stats

    # --------------------------------------------------- per-request graphs
    def _edge_geometries(self):
        if self._edge_lines is None:
            keys, lines = [], []
            for u, v in self.graph.edges():
                keys.append((u, v))
                parts = geodesic_lines([u, v], max_step_km=25.0)
                lines.append(parts[0] if len(parts) == 1 else MultiLineString(parts))
            self._edge_keys = keys
            self._edge_lines = np.asarray(lines, dtype=object)
        return self._edge_keys, self._edge_lines

    def request_graph(self, constraints=None, blocked_passages: Iterable[str] = ()) -> nx.Graph:
        """Copy of the global graph with blocked passages and constraint-violating nodes/edges removed."""
        G = self.graph.copy()
        blocked = set(blocked_passages)
        if blocked:
            G.remove_edges_from([(u, v) for u, v, d in G.edges(data=True) if d.get("chokepoint") in blocked])
        if constraints is not None and not constraints.is_empty:
            keys, lines = self._edge_geometries()
            mask = constraints.lines_blocked(lines)
            G.remove_edges_from([keys[i] for i in np.flatnonzero(mask) if G.has_edge(*keys[i])])
            nodes = list(G.nodes)
            nmask = constraints.points_blocked([n[0] for n in nodes], [n[1] for n in nodes])
            G.remove_nodes_from([nodes[i] for i in np.flatnonzero(nmask)])
        return G

    def passages_on_path(self, G: nx.Graph, path: List[Tuple[float, float]]) -> List[str]:
        """Passage keys whose corridor edges are used by `path` (in traversal order)."""
        seen: List[str] = []
        for a, b in zip(path, path[1:]):
            d = G.get_edge_data(a, b) or {}
            key = d.get("chokepoint")
            if key and key not in seen:
                seen.append(key)
        return seen


# Singleton instance
global_graph = GlobalRoutingGraph()
