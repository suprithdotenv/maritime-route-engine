"""Panama Canal channel: geometry, corridor containment and failure behaviour (no dataset needed)."""
from shapely.geometry import LineString, Point, box

from app.geo import inland_waterways as iw
from app.geo.spatial_index import SpatialIndex
from app.routing.chokepoints import CHOKEPOINTS, check_for_chokepoint_limitation

CARIBBEAN, PACIFIC = (-75.0, 15.0), (-110.0, 20.0)


def test_corridor_lies_inside_the_channel():
    (channel,) = iw.channel_polygons()
    assert channel.is_valid
    # The last corridor point is the open-sea approach waypoint, outside the channel by design.
    line = LineString(iw.corridor("panama_canal")[:-1])
    assert channel.contains(line)


def test_all_three_lock_flights_are_in_the_channel():
    (channel,) = iw.channel_polygons()
    locks = iw.locks("panama_canal")
    assert len(locks) >= 3
    assert all(channel.contains(Point(p)) for p in locks.values())


def test_index_contains_the_canal_only_when_asked():
    far_sea = [box(0, 0, 1, 1)]
    corridor = iw.corridor("panama_canal")
    lon, lat = corridor[len(corridor) // 2]
    assert not SpatialIndex.from_geometries(far_sea).points_in_water([lon], [lat])[0]
    assert SpatialIndex.from_geometries(far_sea, include_inland_waterways=True).points_in_water([lon], [lat])[0]


def test_missing_file_disables_the_canal_instead_of_crashing(tmp_path):
    missing = tmp_path / "absent.json"
    assert iw.channel_polygons(missing) == []
    assert iw.corridor("panama_canal", missing) == []
    assert iw.content_hash(missing) == "absent"


def test_limitation_warning_only_when_unsupported(monkeypatch):
    assert check_for_chokepoint_limitation(CARIBBEAN, PACIFIC) == []
    monkeypatch.setitem(CHOKEPOINTS["panama_canal"], "supported", False)
    assert any("Panama Canal" in w for w in check_for_chokepoint_limitation(CARIBBEAN, PACIFIC))
