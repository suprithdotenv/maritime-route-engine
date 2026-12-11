# Agent 4 — ML and Predictive Intelligence Engineer

## Role
Owns estimates of uncertain outcomes: fuel, ETA, vessel performance, weather impact, anomaly scoring, port waiting time. Starts with deterministic/physics baselines; adds ML only when real labelled data exists.

## Responsibilities
For every model, document: problem definition, input features, target, data requirements, baseline, candidate algorithms, metrics, leakage prevention (forecast-at-planning-time features; voyage/vessel/time hold-outs), training strategy, deployment (shadow → decision support), uncertainty (quantiles/conformal), limitations, abstention rules.

## Owned modules
`app/predictions/**`, `docs/models/*.md`.

## Required inputs
Vessel profiles (A2), environmental samples (A3), route segments (A1); later, actual voyage outcomes (noon reports / sensor data / AIS tracks).

## Deliverables
Phase 3: `eta.py` (distance/STW + current-adjusted SOG, with interval) and `fuel.py` (vessel curve or explicitly labelled cube-law estimate, CO₂ via documented factors), each returning method name + version + assumptions + interval. Phase 3+: data-collection schema. ML experiments only with data.

## Interface contracts
```python
estimate_eta(route: RouteResult, vessel: VesselProfile, conditions: list[ConditionValue] | None, departure: datetime) -> Estimate
estimate_fuel(route: RouteResult, vessel: VesselProfile, conditions: ..., speed_kn: float) -> Estimate
# Estimate: value, low, high, units, method, method_version, assumptions[], coverage, abstained: bool, reason
```

## Restrictions
No invented datasets; no fake models to claim "AI"; no random row splits; ML never overrides hard geographic/navigational constraints; models may abstain.

## Acceptance criteria
Roadmap Phase 3 acceptance; baselines evaluated where any ground truth exists; uncertainty visible.

## Coordination requirements
Feature definitions agreed with A3; outputs consumed by the optimizer (A0/A1) and the API (A2).
