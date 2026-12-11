from typing import List, Tuple, Optional, Callable, Union, Dict, Any

import networkx as nx

from app.geo.geometry import geodesic_distance_km

Weight = Union[str, Callable[[Any, Any, Dict[str, Any]], Optional[float]]]


def find_shortest_path(
    graph: nx.Graph,
    source: Tuple[float, float],
    target: Tuple[float, float],
    weight: Weight = "weight",
) -> Tuple[Optional[List[Tuple[float, float]]], float]:
    """A* on `graph` from source to target with the WGS84 geodesic distance heuristic.

    Edge weights are geodesic kilometres (or, when `weight` is a callable, geodesic km multiplied by
    penalty factors >= 1). The geodesic distance between two nodes is a lower bound on any path
    between them under such weights, so the heuristic is admissible and consistent and A* is optimal.

    Returns (path, total_geodesic_distance_km); (None, 0.0) when unreachable.
    """
    if source == target:
        return [source], 0.0
    if source not in graph or target not in graph:
        return None, 0.0

    def heuristic(u: Tuple[float, float], v: Tuple[float, float]) -> float:
        return geodesic_distance_km(u, v)

    try:
        path = nx.astar_path(graph, source=source, target=target, heuristic=heuristic, weight=weight)
    except (nx.NetworkXNoPath, nx.NodeNotFound):
        return None, 0.0
    # Always report physical distance, independent of penalty weights.
    total_dist = nx.path_weight(graph, path, weight="weight")
    return path, total_dist
