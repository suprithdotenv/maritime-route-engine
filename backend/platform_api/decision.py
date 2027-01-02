"""Ranks route options. Pure: the same options and priorities always give the same answer.

1. Hard limits. An option is infeasible when the forecast sea exceeds the vessel's limit, it crosses a level 4
   security area, or its predicted risk is SEVERE. Infeasible options rank last and are never recommended.
2. Score, 0-100. Each component has a value from 0 to 1: safety = 1 - risk/100 (absolute, so a lone risky route does
   not look perfect); fuel, time and cost = best option / this option. Ratios, unlike min-max scaling, do not blow a 1%
   difference up to the full range, and they are defined for a single option. The total is the sum of
   weight x value x 100, with the user's priorities normalised to 1 as weights.
3. A component that is unknown for any option is left out for all of them and the other weights are renormalised.
4. A missing forecast hides danger. When coverage differs by more than 10 points between options, safety is scored on
   the upper end of each risk interval, which is wide where weather is unknown, and confidence drops one level.

Distance is not scored; it matters only through time, fuel and cost, so the shortest route does not win by default.
"""
import math
from dataclasses import dataclass, field

AVOID_LEVEL = 4
CLOSE_SCORE = 5.0
COVERAGE_GAP = 0.10
LEVELS = ("LOW", "MEDIUM", "HIGH")


@dataclass(frozen=True)
class Option:
    id: str
    label: str
    distance_nm: float
    hours: float
    fuel_t: float | None = None
    cost_usd: float | None = None
    cost_basis: str | None = None
    risk: float | None = None
    risk_low: float | None = None
    risk_high: float | None = None
    risk_class: str | None = None
    max_wave_m: float | None = None
    coverage: float = 0.0
    wave_coverage: float = 0.0
    security_level: int = 0
    high_risk_areas: tuple[str, ...] = field(default_factory=tuple)


@dataclass(frozen=True)
class Ranked:
    option: Option
    rank: int
    violations: list[str]
    score: dict
    explanation: list[str]

    @property
    def feasible(self) -> bool:
        return not self.violations


def decide(options: list[Option], priorities: dict, vessel_max_wave_m: float | None, validated: bool):
    """(ranked options, recommendation)"""
    if not options:
        raise ValueError("No options to rank")
    warnings: list[str] = []
    broken = {o.id: _violations(o, vessel_max_wave_m) for o in options}
    feasible = [o for o in options if not broken[o.id]]
    uneven = any(max(x) - min(x) > COVERAGE_GAP for x in
                 ([o.coverage for o in options], [o.wave_coverage for o in options]))
    if uneven:
        warnings.append("Forecast coverage differs between the routes, so safety is compared on the upper end of each "
                        "risk range.")
    weights = _weights(options, priorities, warnings)
    scores = {o.id: _score(o, feasible or options, weights, uneven) for o in options}
    order = sorted(options, key=lambda o: (bool(broken[o.id]), -scores[o.id]["total"],
                                           math.inf if o.risk is None else _risk(o, uneven), o.distance_nm, o.id))
    ranked = [Ranked(o, i + 1, broken[o.id], scores[o.id], _explain(o, options)) for i, o in enumerate(order)]
    return ranked, _recommend(ranked, vessel_max_wave_m, validated, warnings, uneven)


def _risk(o: Option, uneven: bool) -> float | None:
    """The risk an option is compared on. An interval without an upper end counts as the worst case."""
    if o.risk is None or not uneven:
        return o.risk
    return 100.0 if o.risk_high is None else max(o.risk_high, o.risk)


def _violations(o: Option, limit: float | None) -> list[str]:
    out = []
    if limit is not None and o.max_wave_m is not None and o.max_wave_m > limit:
        out.append(f"Forecast waves reach {o.max_wave_m:.1f} m, above the vessel limit of {limit:.1f} m.")
    if o.security_level >= AVOID_LEVEL:
        out.append("Crosses a security area at level 4 (avoid unless specifically assessed).")
    if o.risk_class == "SEVERE":
        out.append(f"Predicted operational risk is SEVERE ({o.risk:.0f} of 100).")
    return out


def _weights(options, p, warnings) -> dict[str, float]:
    known = {"safety": all(o.risk is not None for o in options), "fuel": all(o.fuel_t is not None for o in options),
             "time": True, "cost": all(o.cost_usd is not None for o in options)}
    missing = [k for k, ok in known.items() if not ok and p[k] > 0]
    raw = {k: float(p[k]) for k, ok in known.items() if ok}
    if missing:
        warnings.append(f"Not scored because data is missing: {', '.join(missing)}. The remaining priorities were "
                        "reweighted.")
    total = sum(raw.values())
    if total == 0:      # everything the user cares about is unknown
        warnings.append("None of your priorities could be scored, so the available components count equally.")
        return {k: 1 / len(raw) for k in raw}
    return {k: v / total for k, v in raw.items()}


def _score(o, reference, weights, uneven) -> dict:
    parts = []
    for key, w in weights.items():
        if key == "safety":
            value = 1 - _risk(o, uneven) / 100
            detail = f"Predicted risk {o.risk:.0f} of 100 ({o.risk_class})"
            if uneven:
                detail += f", compared on its upper end of {_risk(o, True):.0f}"
        elif key == "fuel":
            value, detail = _ratio(o, reference, "fuel_t"), f"{o.fuel_t:,.0f} t of fuel"
        elif key == "time":
            value, detail = _ratio(o, reference, "hours"), _duration(o.hours)
        else:
            value, detail = _ratio(o, reference, "cost_usd"), f"USD {o.cost_usd:,.0f} ({o.cost_basis})"
        parts.append({"key": key, "weight": round(w, 4), "value": round(value, 4),
                      "contribution": round(100 * w * value, 1), "detail": detail})
    # Summing the rounded parts keeps the published breakdown exactly consistent with the total.
    return {"total": round(sum(x["contribution"] for x in parts), 1), "components": parts}


def _ratio(o, reference, attr) -> float:
    """Best / this. Capped at 1 because an infeasible option may beat the best feasible one."""
    best, mine = min(getattr(r, attr) for r in reference), getattr(o, attr)
    return 1.0 if mine <= 0 else min(1.0, best / mine)


def _explain(o, options) -> list[str]:
    shortest = min(options, key=lambda x: x.distance_nm)
    if len(options) == 1:
        out = [f"{o.distance_nm:,.0f} nm, {_duration(o.hours)}. It is the only route found."]
    elif o is shortest:
        nxt = min((x for x in options if x is not o), key=lambda x: x.distance_nm)
        out = [f"{o.distance_nm:,.0f} nm, {nxt.distance_nm - o.distance_nm:,.0f} nm shorter than '{nxt.label}'."]
    else:
        out = [f"{o.distance_nm:,.0f} nm, {o.distance_nm - shortest.distance_nm:,.0f} nm longer than "
               f"'{shortest.label}'."]
    if o.risk is not None:
        out.append(f"Predicted risk {o.risk:.0f} of 100 ({o.risk_class}).")
    if o.high_risk_areas:
        out.append(f"Passes through {', '.join(o.high_risk_areas)}.")
    return out


def _recommend(ranked, limit, validated, warnings, uneven) -> dict:
    top, cautions = ranked[0], list(warnings)
    confidence = _confidence(ranked, validated, uneven)
    if not top.feasible:
        cautions.append("Consider another departure time, other waypoints or a specific assessment by the company.")
        return {"candidateId": None, "headline": "No route is recommended: every option breaks a safety limit.",
                "reasons": [f"'{r.option.label}': {' '.join(r.violations)}" for r in ranked], "tradeoffs": [],
                "cautions": cautions, "confidence": confidence}
    best, others = top.option, [r for r in ranked[1:] if r.feasible]
    reasons, tradeoffs = [], []
    if len(ranked) == 1:
        reasons.append("It is the only route found, so there was nothing to compare it with.")
    elif not others:
        unchecked = _waves_unchecked(best, limit)
        reasons.append("It is the only option not known to break a safety limit." if unchecked
                       else "It is the only option within the safety limits.")
    else:
        reasons.append(f"Highest score for your priorities: {top.score['total']:.1f} against "
                       f"{others[0].score['total']:.1f} for '{others[0].option.label}'.")
    reasons += [f"'{r.option.label}' is excluded. {' '.join(r.violations)}" for r in ranked if not r.feasible]
    for r in others:
        better, worse = _compare(best, r.option, uneven)
        if better:
            reasons.append(f"Compared with '{r.option.label}': {', '.join(better)}.")
        if worse:
            tradeoffs.append(f"Compared with '{r.option.label}': {', '.join(worse)}.")
    if best.risk is None:
        cautions.append("Operational risk was not predicted, so safety is not part of this ranking. Assess it separately "
                        "before choosing a route.")
    if best.high_risk_areas:
        cautions.append(f"The recommended route passes through {', '.join(best.high_risk_areas)}. Check current "
                        "advisories before committing.")
    if best.coverage == 0:
        cautions.append("No weather or sea forecast was available for this route.")
    elif best.coverage < 0.8:
        cautions.append(f"Weather and sea forecasts cover only {best.coverage * 100:.0f}% of this route.")
    if limit is None:
        cautions.append("The vessel has no wave height limit on record, so sea state was not checked against one.")
    elif best.max_wave_m is None:
        cautions.append("The vessel's wave height limit could not be checked: no wave forecast is available.")
    elif _waves_unchecked(best, limit):
        cautions.append(f"Wave height is unknown for {max(1, (1 - best.wave_coverage) * 100):.0f}% of this route, so the "
                        "vessel's limit was not checked there.")
    if others and top.score["total"] - others[0].score["total"] < CLOSE_SCORE:
        cautions.append(f"This is a close decision: '{others[0].option.label}' scores within {CLOSE_SCORE:.0f} points.")
    if best.risk is not None and not validated:
        cautions.append("The prediction models are not validated against observed voyages.")
    return {"candidateId": best.id, "headline": f"Recommended: {best.label}", "reasons": reasons,
            "tradeoffs": tradeoffs, "cautions": cautions, "confidence": confidence}


def _waves_unchecked(o: Option, limit: float | None) -> bool:
    return limit is not None and o.wave_coverage < 0.995


def _compare(best, other, uneven) -> tuple[list[str], list[str]]:
    better, worse = [], []
    kind = "worst-case" if uneven else "predicted"
    for mine, theirs, threshold, low, high in (
            (best.distance_nm, other.distance_nm, 1, "{:,.0f} nm shorter", "{:,.0f} nm longer"),
            (best.hours / 24, other.hours / 24, 0.1, "{:.1f} days faster", "{:.1f} days slower"),
            (best.fuel_t, other.fuel_t, 1, "{:,.0f} t less fuel", "{:,.0f} t more fuel"),
            (best.cost_usd, other.cost_usd, 100, "USD {:,.0f} cheaper", "USD {:,.0f} dearer"),
            (_risk(best, uneven), _risk(other, uneven), 1,
             "{:.0f} points lower " + kind + " risk", "{:.0f} points higher " + kind + " risk")):
        if mine is None or theirs is None or abs(mine - theirs) < threshold:
            continue
        if mine < theirs:
            better.append(low.format(theirs - mine))
        else:
            worse.append(high.format(mine - theirs))
    return better, worse


def _confidence(ranked, validated, uneven) -> str:
    """LOW without risk predictions or with forecasts (waves alone included) for under half a route. HIGH only with validated models, at least
    80% coverage and a runner-up clearly behind with a separate risk interval. Uneven coverage lowers it one level."""
    coverage = min(min(r.option.coverage, r.option.wave_coverage) for r in ranked)
    if coverage < 0.5 or any(r.option.risk is None for r in ranked):
        return "LOW"
    level = 1
    if validated and coverage >= 0.8:
        f = [r for r in ranked if r.feasible]
        if len(f) < 2 or (f[0].score["total"] - f[1].score["total"] >= CLOSE_SCORE
                          and not _overlap(f[0].option, f[1].option)):
            level = 2
    return LEVELS[level - 1 if uneven else level]


def _overlap(a, b) -> bool:
    if None in (a.risk_low, a.risk_high, b.risk_low, b.risk_high):
        return True
    return a.risk_low <= b.risk_high and b.risk_low <= a.risk_high


def _duration(hours: float) -> str:
    return f"{hours:.0f} hours" if hours < 48 else f"{hours / 24:.1f} days"
