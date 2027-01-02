import numpy as np
import pytest

from voyageiq_ml import features as f


def raw(n=1, **values):
    base = dict(vessel_type=1, dwt_t=80000, length_m=229, beam_m=32, load_factor=1, ref_speed_kn=14, ref_consumption_tpd=33,
                speed_kn=14, heading_deg=90, distance_nm=140, wave_height_m=3, wave_period_s=8, wave_direction_deg=90,
                wind_speed_ms=10, wind_gust_ms=14, wind_direction_deg=90, current_speed_ms=1, current_direction_deg=90,
                visibility_m=10000, security_level=0, in_restricted_passage=0)
    base.update(values)
    return {k: np.full(n, np.nan if v is None else float(v)) for k, v in base.items()}


def column(matrix, spec, name):
    return matrix[0, f.names(spec).index(name)]


@pytest.mark.parametrize("coming_from,heading,angle", [(90, 90, 0), (270, 90, 180), (10, 350, 20), (350, 10, 20), (180, 90, 90)])
def test_encounter_angle(coming_from, heading, angle):
    assert f.encounter_deg(coming_from, heading) == pytest.approx(angle)


def test_wind_is_from_and_current_is_to():
    r = raw()                                      # wind from dead ahead, current flowing forward
    assert column(f.fuel_matrix(r), f.FUEL_FEATURES, "headwind_ms") == pytest.approx(10)
    assert f.along_track_current_ms(r)[0] == pytest.approx(1)
    assert f.along_track_current_ms(raw(current_direction_deg=270))[0] == pytest.approx(-1)


def test_current_changes_time_and_missing_current_is_not_a_measured_zero():
    still = f.segment_hours(raw(current_speed_ms=0))[0]
    assert still == pytest.approx(10)
    assert f.segment_hours(raw())[0] < still < f.segment_hours(raw(current_direction_deg=270))[0]
    assert np.isnan(f.along_track_current_ms(raw(current_speed_ms=None)))[0]


def test_missing_values_stay_missing_and_are_counted():
    r = raw(wave_height_m=None, wind_speed_ms=None)
    m = f.risk_matrix(r)
    for name in ("wave_height_m", "wave_height_over_length", "wave_steepness", "wind_speed_ms"):
        assert np.isnan(column(m, f.RISK_FEATURES, name))
    assert column(m, f.RISK_FEATURES, "missing_inputs") == 2
    assert column(f.risk_matrix(raw()), f.RISK_FEATURES, "missing_inputs") == 0


def test_strata():
    assert f.missing_stratum(raw(), f.RISK_CORE)[0] == 0
    assert f.missing_stratum(raw(visibility_m=None), f.RISK_CORE)[0] == 1
    assert f.missing_stratum(raw(**dict.fromkeys(f.RISK_CORE)), f.RISK_CORE)[0] == 2


def test_gust_is_never_below_wind():
    assert f.effective_gust(raw(wind_gust_ms=5))[0] == 10
    assert np.isnan(f.effective_gust(raw(wind_gust_ms=None))[0])


def test_ship_size_and_cube_law():
    small, large = f.risk_matrix(raw(length_m=100)), f.risk_matrix(raw(length_m=300))
    assert column(small, f.RISK_FEATURES, "wave_height_over_length") == pytest.approx(
        3 * column(large, f.RISK_FEATURES, "wave_height_over_length"))
    assert f.cube_law_tpd(raw(speed_kn=7))[0] == pytest.approx(33 / 8)


def test_features_are_clamped_but_time_is_not():
    _, clamped = f.clamp_to_training_range(raw(wave_height_m=20, speed_kn=4))
    assert clamped == {"wave_height_m": 1, "speed_kn": 1}
    assert column(f.risk_matrix(raw(wave_height_m=20)), f.RISK_FEATURES, "wave_height_m") == 14
    assert f.segment_hours(raw(speed_kn=4, current_speed_ms=0))[0] == pytest.approx(35)
