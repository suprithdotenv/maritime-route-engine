"""Request builders shared by the tests."""
VESSEL = {"vessel_type": "bulk_carrier", "dwt_t": 82000, "length_m": 229, "beam_m": 32.3, "design_draft_m": 14.4,
          "service_speed_kn": 14, "ref_speed_kn": 14, "ref_consumption_tpd": 33, "load_factor": 0.95}
CALM = {"wave_height_m": 0.5, "wave_period_s": 6, "wave_direction_deg": 250, "wind_speed_ms": 3, "wind_gust_ms": 4,
        "wind_direction_deg": 250, "current_speed_ms": 0.1, "current_direction_deg": 90, "visibility_m": 20000,
        "security_level": 0, "in_restricted_passage": False}
MONSOON = {**CALM, "wave_height_m": 4.8, "wave_period_s": 9.5, "wave_direction_deg": 240, "wind_speed_ms": 16,
           "wind_gust_ms": 22, "wind_direction_deg": 235, "current_speed_ms": 0.8, "current_direction_deg": 60,
           "visibility_m": 6000}


def segment(index=0, **values):
    return {"index": index, "lon": 62.0, "lat": 14.0, "heading_deg": 250, "distance_nm": 60, "speed_kn": 14, "month": 7,
            **values}


def request(*routes, vessel=VESSEL):
    return {"vessel": vessel, "routes": [{"candidate_id": f"r{i}", "segments": s} for i, s in enumerate(routes)]}
