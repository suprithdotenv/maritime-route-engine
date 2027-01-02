import pytest

from platform_api.decision import Option, decide

P = {"safety": 50, "fuel": 20, "time": 15, "cost": 15}


def opt(i, **kw):
    return Option(**{"id": i, "label": i.upper(), "distance_nm": 1000, "hours": 100, "fuel_t": 100, "cost_usd": 1000,
                     "cost_basis": "fuel only", "risk": 20, "risk_low": 15, "risk_high": 25, "risk_class": "LOW",
                     "max_wave_m": 2, "coverage": 1.0, "wave_coverage": kw.get("coverage", 1.0), **kw})


def run(*options, p=P, limit=6, validated=False):
    return decide(list(options), p, limit, validated)


def test_shortest_route_does_not_win_by_default():
    ranked, rec = run(opt("short", distance_nm=900, hours=90, fuel_t=90, cost_usd=900, risk=70, risk_class="HIGH"),
                      opt("long", risk=10))
    assert rec["candidateId"] == "long" and ranked[0].rank == 1
    assert any("nm longer" in t for t in rec["tradeoffs"]) and any("lower predicted risk" in t for t in rec["reasons"])


def test_priorities_change_the_answer():
    options = opt("fast", hours=80, risk=60), opt("safe", hours=120, risk=5)
    assert run(*options, p={"safety": 100, "fuel": 0, "time": 0, "cost": 0})[1]["candidateId"] == "safe"
    assert run(*options, p={"safety": 0, "fuel": 0, "time": 100, "cost": 0})[1]["candidateId"] == "fast"


def test_missing_weather_never_ranks_better():
    blind = opt("blind", risk=15, risk_low=5, risk_high=60, coverage=0.0, max_wave_m=None)
    _, rec = run(blind, opt("seen", risk=20))
    assert rec["candidateId"] == "seen" and rec["confidence"] == "LOW"
    assert any("coverage differs" in c for c in rec["cautions"])
    no_bound = opt("blind", risk=15, risk_high=None, coverage=0.0)
    assert run(no_bound, opt("seen", risk=90, risk_high=95, risk_class="HIGH"))[1]["candidateId"] == "seen"


def test_small_coverage_difference_keeps_point_scores():
    ranked, rec = run(opt("a", coverage=0.95, risk=10, risk_high=90), opt("b"))
    assert rec["candidateId"] == "a" and "upper end" not in ranked[0].score["components"][0]["detail"]


def test_contributions_add_up_and_weights_are_normalised():
    for r in run(opt("a", fuel_t=133.3, hours=97), opt("b", cost_usd=777))[0]:
        parts = r.score["components"]
        assert sum(x["contribution"] for x in parts) == pytest.approx(r.score["total"])
        assert sum(x["weight"] for x in parts) == pytest.approx(1)


def test_small_difference_stays_small_and_is_called_close():
    ranked, rec = run(opt("a", fuel_t=101), opt("b", fuel_t=100))
    assert ranked[0].score["total"] - ranked[1].score["total"] < 1
    assert any("close decision" in c for c in rec["cautions"])


def test_worse_third_option_keeps_the_other_scores():
    def totals(*o):
        return {r.option.id: r.score["total"] for r in run(*o)[0]}
    two = totals(opt("a"), opt("b", hours=110))
    three = totals(opt("a"), opt("b", hours=110), opt("c", hours=300, fuel_t=300))
    assert two == {k: three[k] for k in two}


def test_single_option_is_scored_on_absolute_risk():
    ranked, rec = run(opt("a", risk=40))
    assert ranked[0].score["components"][0]["value"] == 0.6 and "only route found" in rec["reasons"][0]


def test_component_missing_for_one_option_is_dropped_for_all():
    ranked, rec = run(opt("a", fuel_t=None), opt("b"))
    assert all([x["key"] for x in r.score["components"]] == ["safety", "time", "cost"] for r in ranked)
    assert any("Not scored because data is missing: fuel" in c for c in rec["cautions"])


def test_equal_weights_when_no_priority_can_be_scored():
    ranked, rec = run(opt("a", fuel_t=None), p={"safety": 0, "fuel": 100, "time": 0, "cost": 0})
    assert {x["weight"] for x in ranked[0].score["components"]} == {round(1 / 3, 4)}
    assert any("count equally" in c for c in rec["cautions"])


@pytest.mark.parametrize("broken", [{"max_wave_m": 6.1}, {"security_level": 4}, {"risk": 80, "risk_class": "SEVERE"}])
def test_hard_limits_exclude_even_the_best_scoring_route(broken):
    ranked, rec = run(opt("bad", hours=10, fuel_t=10, cost_usd=10, **broken), opt("ok"))
    assert rec["candidateId"] == "ok" and not ranked[1].feasible and "only option within" in rec["reasons"][0]


def test_wave_at_the_limit_is_allowed_and_unknown_is_flagged():
    assert run(opt("a", max_wave_m=6))[1]["candidateId"] == "a"
    assert any("could not be checked" in c for c in run(opt("a", max_wave_m=None))[1]["cautions"])
    assert any("no wave height limit" in c for c in run(opt("a"), limit=None)[1]["cautions"])


def test_nothing_is_recommended_when_every_option_breaks_a_limit():
    _, rec = run(opt("a", max_wave_m=9), opt("b", security_level=4))
    assert rec["candidateId"] is None and len(rec["reasons"]) == 2


def test_confidence():
    far = opt("b", risk=80, risk_low=70, risk_high=90, risk_class="HIGH")
    assert run(opt("a"), far, validated=True)[1]["confidence"] == "HIGH"
    assert run(opt("a"), far)[1]["confidence"] == "MEDIUM"
    assert run(opt("a"), opt("b"), validated=True)[1]["confidence"] == "MEDIUM"
    assert run(opt("a", risk=None), far, validated=True)[1]["confidence"] == "LOW"
    assert run(opt("a", coverage=0.3), opt("b", coverage=0.3))[1]["confidence"] == "LOW"


def test_high_risk_areas_are_named():
    ranked, rec = run(opt("a", security_level=3, high_risk_areas=("Red Sea (security level 3)",)))
    assert any("Red Sea" in c for c in rec["cautions"]) and any("Red Sea" in e for e in ranked[0].explanation)


def test_gaps_in_the_wave_forecast_are_never_silent():
    ranked, rec = run(opt("gap", risk=20, hours=90, wave_coverage=0.91), opt("seen"))
    assert rec["candidateId"] == "gap" and any("unknown for 9% of this route" in c for c in rec["cautions"])
    _, rec = run(opt("a", max_wave_m=None, coverage=0.5, wave_coverage=0.0))
    assert rec["confidence"] == "LOW" and any("no wave forecast" in c for c in rec["cautions"])
    # A large gap in waves alone also switches to the worst-case comparison.
    assert run(opt("blind", risk=15, risk_high=60, wave_coverage=0.5), opt("seen"))[1]["candidateId"] == "seen"
    _, rec = run(opt("a", wave_coverage=0.0, max_wave_m=None), opt("b", max_wave_m=9))
    assert "not known to break" in rec["reasons"][0]
