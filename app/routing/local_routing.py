import logging
from typing import Tuple, List, Optional

import networkx as nx
import numpy as np
from pyproj import Geod
from shapely.strtree import STRtree

from app.geo.spatial_index import spatial_index as default_spatial_index
from app.geo.geometry import geodesic_distance_km

logger = logging.getLogger(__name__)
_GEOD = Geod(ellps="WGS84")


def connect_point_to_graph(
    graph: nx.Graph,
    point: Tuple[float, float],
    node_tree: Optional[STRtree] = None,
    max_search_km: float = 600.0,
    k_nearest: int = 5,
    spatial=None,
    already_snapped: bool = False,
    edge_ok=None,
) -> Tuple[Tuple[float, float], List[Tuple[float, float]]]:
    """Connect an arbitrary point (e.g. origin or destination port) to a routing graph.

    Snaps the point to navigable water if necessary, validates candidate connector edges against
    water (and the optional `edge_ok` constraint callback), and adds them to `graph`.

    `graph` must be a per-request copy: this function mutates it.

    Returns:
        (snapped_point, connected_neighbors)
    """
    si = spatial or default_spatial_index
    ok_fn = edge_ok or (lambda a, b: True)

    if already_snapped:
        snapped = (float(point[0]), float(point[1]))
    else:
        snapped, in_water = si.snap_to_water(point[0], point[1])
        if not in_water:
            raise ValueError(
                f"Point ({point[0]:.4f}, {point[1]:.4f}) is located on land and could not be "
                f"snapped to navigable water within the configured port search radius."
            )
        candidate_round = (round(snapped[0], 4), round(snapped[1], 4))
        if si.is_point_in_water(candidate_round[0], candidate_round[1]):
            snapped = candidate_round

    if snapped in graph and graph.degree(snapped) > 0:
        return snapped, list(graph.neighbors(snapped))

    all_nodes = [n for n in graph.nodes if n != snapped]
    graph.add_node(snapped, node_type="query_port")
    if not all_nodes:
        return snapped, []

    arr = np.asarray(all_nodes, dtype=float)
    _, _, dists_m = _GEOD.inv(np.full(len(arr), snapped[0]), np.full(len(arr), snapped[1]),
                              arr[:, 0], arr[:, 1])
    order = np.argsort(dists_m)
    dists_km = np.asarray(dists_m) / 1000.0

    connected = []
    for j in order[:25]:
        n = all_nodes[j]
        dist_km = float(dists_km[j])
        if dist_km > max_search_km and len(connected) >= 1:
            break
        if si.is_edge_valid(snapped, n, max_step_km=15.0) and ok_fn(snapped, n):
            graph.add_edge(snapped, n, weight=dist_km, edge_type="port_connector")
            connected.append(n)
            if len(connected) >= k_nearest:
                break

    if not connected:
        for j in order[25:60]:
            n = all_nodes[j]
            dist_km = float(dists_km[j])
            if dist_km > 1200.0:
                break
            if si.is_edge_valid(snapped, n, max_step_km=20.0) and ok_fn(snapped, n):
                graph.add_edge(snapped, n, weight=dist_km, edge_type="port_connector")
                connected.append(n)
                if len(connected) >= 2:
                    break

    return snapped, connected


def disconnect_point_from_graph(graph: nx.Graph, point: Tuple[float, float]):
    """Remove a temporary query node and its connected edges from the graph."""
    if point in graph and graph.nodes[point].get("node_type") == "query_port":
        graph.remove_node(point)
