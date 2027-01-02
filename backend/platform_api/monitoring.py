"""Positions, alerts and re-evaluation of the route still ahead of an active voyage."""
import logging
import time
from datetime import datetime, timedelta
from typing import NamedTuple

from fastapi import APIRouter, Request
from pydantic import Field
from sqlalchemy import func, or_, select, update

from .auth import CurrentUser, client_ip
from .common import Body, UtcTime, invalid, invalid_state, iso, new_id, not_found, now, parse
from .db import Alert, Plan, Position, Snapshot, Vessel, Voyage
from .geometry import Route, distance_nm
from .voyages import owned_voyage, page_of

log = logging.getLogger("platform.monitoring")
router = APIRouter()
WAVE_RISE_M, WIND_RISE_MS, GALE_MS, RISK_RISE = 1.5, 5, 17.2, 10        # 17.2 m/s is Beaufort 8
ETA_WARNING_H, ETA_CRITICAL_H = 6, 24
OFF_ROUTE_NM, FAR_OFF_ROUTE_NM = 25, 100
ATTR = {"wave": "wave_m", "wind": "wind_ms"}
REPORT_FRESH = timedelta(hours=6)       # an older report is carried along the route and marked ESTIMATED
SAILED_NM = 10                          # a moving vessel this far along the route has left, whatever the plan says
MIN_USABLE_SPEED_KN = 3                 # slower reports (drifting) say nothing about the rest of the voyage
SEVERITY = ("INFO", "WARNING", "CRITICAL")
TYPES = ("WEATHER", "RISK", "SECURITY", "ETA", "OFF_ROUTE", "DATA")


class State(NamedTuple):
    """Conditions ahead. None means not known."""
    wave_m: float | None
    wind_ms: float | None
    risk: float | None
    risk_class: str | None
    security: int
    eta: datetime
    wave_cover: float = 1.0     # share of the route ahead with a wave forecast
    wind_cover: float = 1.0


class Finding(NamedTuple):
    """`clear` says when the alert may close: every value in it must be observed at or below the stated one, and every
    coverage at least as high. It is stored with the alert, because baselines move on between checks."""
    type: str
    severity: str
    title: str
    message: str
    magnitude: float            # distance past the baseline in alert steps; one more step raises a new alert
    clear: dict


# ------------------------------------------------------------------- alert rules
def evaluate(current: State, plan: State, previous: State | None, limit: float | None) -> list[Finding]:
    """The baseline is the plan for the route still ahead, so a slow deterioration is noticed; values the plan lacked
    fall back to `previous`: the baseline of an open alert, or else the last check."""
    def base(attr):
        v = getattr(plan, attr)
        return v if v is not None else getattr(previous, attr, None)

    out = []
    weather = []        # (severity, title, message, steps, clear)
    wave, wind = base("wave_m"), base("wind_ms")
    if current.wave_m is not None:
        cover = {"wave_cover": current.wave_cover}
        if limit is not None and current.wave_m > limit:
            weather.append(("CRITICAL", "Waves above the vessel limit",
                            f"Forecast waves ahead reach {current.wave_m:.1f} m. The vessel limit is {limit:.1f} m.",
                            (current.wave_m - limit) / WAVE_RISE_M, {"wave_m": limit - 0.3, **cover}))
        elif wave is not None and current.wave_m - wave >= WAVE_RISE_M:
            weather.append(("WARNING", "Sea state has worsened",
                            f"Forecast waves ahead reach {current.wave_m:.1f} m. The earlier forecast had {wave:.1f} m.",
                            (current.wave_m - wave) / WAVE_RISE_M, {"wave_m": wave + WAVE_RISE_M - 0.3, **cover}))
    if current.wind_ms is not None and current.wind_ms >= GALE_MS and wind is not None \
            and current.wind_ms - wind >= WIND_RISE_MS:
        weather.append(("WARNING", "Gale force wind ahead",
                        f"Forecast wind ahead reaches {current.wind_ms:.0f} m/s. The earlier forecast had {wind:.0f} m/s.",
                        (current.wind_ms - wind) / WIND_RISE_MS,
                        {"wind_ms": max(GALE_MS, wind + WIND_RISE_MS) - 1, "wind_cover": current.wind_cover}))
    if weather:     # the wave finding, the more severe one, comes first
        out.append(Finding("WEATHER", *weather[0][:2], " ".join(w[2] for w in weather), sum(w[3] for w in weather),
                           {k: v for w in weather for k, v in w[4].items()}))

    lost = [name for name in ("wave", "wind") if getattr(current, ATTR[name]) is None
            and base(ATTR[name]) is not None]
    if lost:        # closes once the lost forecast is back, whatever its value
        out.append(Finding("DATA", "WARNING", "Forecast no longer available",
                           f"The {' and '.join(lost)} forecast used earlier could not be obtained for the remaining route. "
                           "Open weather alerts stay open.", len(lost), {ATTR[name]: 1e9 for name in lost}))
    if current.risk is not None:
        risk = base("risk")
        cover = {"wave_cover": current.wave_cover, "wind_cover": current.wind_cover}   # unknown weather hides risk
        if current.risk_class == "SEVERE":
            out.append(Finding("RISK", "CRITICAL", "Severe risk ahead",
                               f"Predicted risk on the remaining route is {current.risk:.0f} of 100 (SEVERE).",
                               current.risk / RISK_RISE, {"severe": 0, **cover}))
        elif risk is not None and current.risk - risk >= RISK_RISE:
            out.append(Finding("RISK", "WARNING", "Risk has increased",
                               f"Predicted risk on the remaining route is {current.risk:.0f} of 100, up from {risk:.0f}.",
                               (current.risk - risk) / RISK_RISE, {"risk": risk + RISK_RISE - 3, **cover}))
    if current.security > plan.security:
        out.append(Finding("SECURITY", "CRITICAL" if current.security >= 4 else "WARNING", "Security level has increased",
                           f"The highest security level on the remaining route is now {current.security}, planned with "
                           f"{plan.security}.", current.security, {"security": plan.security}))
    late = (current.eta - plan.eta).total_seconds() / 3600
    if late >= ETA_WARNING_H:
        out.append(Finding("ETA", "CRITICAL" if late >= ETA_CRITICAL_H else "WARNING", "Arrival is delayed",
                           f"Estimated arrival is {int(late)} hours later than planned.", late / ETA_CRITICAL_H,
                           {"eta": (plan.eta + timedelta(hours=ETA_WARNING_H - 1)).timestamp()}))
    return out


def observed(state: State, reported: bool, speed_known: bool) -> dict:
    """What this check can vouch for. Levels ahead need a fresh report; arrival also needs a usable reported speed,
    since a stopped or silent vessel is only assumed to sail on as planned."""
    return {"wave_m": state.wave_m, "wind_ms": state.wind_ms, "risk": state.risk,
            "severe": None if state.risk is None else int(state.risk_class == "SEVERE"),
            "wave_cover": state.wave_cover, "wind_cover": state.wind_cover,
            "security": state.security if reported else None,
            "eta": state.eta.timestamp() if reported and speed_known else None}


def is_clear(clear: dict | None, seen: dict) -> bool:
    return bool(clear) and all(
        seen.get(k) is not None and (seen[k] >= v - 0.02 if k.endswith("_cover") else seen[k] <= v)
        for k, v in clear.items())


def held_baseline(alerts: list[Alert], before: State | None, eta: datetime) -> State | None:
    """The last check, with the baselines that open alerts were raised against: those must not drift upwards."""
    held = {}
    for a in alerts:
        for key, back in (("wave_m", WAVE_RISE_M - 0.3), ("wind_ms", WIND_RISE_MS - 1), ("risk", RISK_RISE - 3)):
            if a.type in ("WEATHER", "RISK") and key in (a.clear or {}):
                held[key] = a.clear[key] - back
    return (before or State(None, None, None, None, 0, eta))._replace(**held) if held else before


def off_route(nm: float) -> list[Finding]:
    return [] if nm < OFF_ROUTE_NM else [Finding(
        "OFF_ROUTE", "CRITICAL" if nm >= FAR_OFF_ROUTE_NM else "WARNING", "Vessel is off the planned route",
        f"The reported position is {nm:.0f} nm from the selected route.", nm / FAR_OFF_ROUTE_NM,
        {"off_route_nm": OFF_ROUTE_NM - 5})]


def changes(current: State, before: State, since: str) -> list[str]:
    """Plain sentences on what moved since the last check, or since the plan for the first one."""
    out = []
    for what, a, b, threshold, unit in (("Highest waves ahead", current.wave_m, before.wave_m, 0.5, "{:.1f} m"),
                                        ("Strongest wind ahead", current.wind_ms, before.wind_ms, 2, "{:.0f} m/s"),
                                        ("Predicted risk", current.risk, before.risk, 3, "{:.0f}")):
        if a is None and b is not None:
            out.append(f"{what}: no longer available.")
        elif a is not None and b is None:
            out.append(f"{what}: {unit.format(a)}, not known in {since}.")
        elif a is not None and abs(a - b) >= threshold:
            out.append(f"{what}: {unit.format(a)}, {unit.format(b)} in {since}.")
    hours = round((current.eta - before.eta).total_seconds() / 3600)
    if hours:
        out.append(f"Estimated arrival is {abs(hours)} h {'later' if hours > 0 else 'earlier'} than {since}.")
    return out


def apply_findings(s, voyage_id: str, findings: list[Finding], seen: dict, at: datetime):
    """One unresolved alert per type. It closes only when this check observes its own `clear` condition; a more severe
    condition, or one worse by a full step, replaces it with a new unacknowledged alert."""
    found = {f.type: f for f in findings}
    alerts = {a.type: a for a in s.scalars(select(Alert).where(Alert.voyage_id == voyage_id,
                                                               Alert.resolved_at.is_(None)))}
    for kind in TYPES:
        f, current = found.get(kind), alerts.get(kind)
        if current:
            cleared = is_clear(current.clear, seen)
            rise = f and SEVERITY.index(f.severity) - SEVERITY.index(current.severity)
            worse = f and (rise > 0 or (rise == 0 and f.magnitude >= (current.magnitude or 0) + 1))
            if not cleared and not worse:
                continue
            if f and not cleared:       # what the old alert still waits for, and this check could not see
                waiting = {k: v for k, v in (current.clear or {}).items()
                           if k not in f.clear and not is_clear({k: v}, seen)}
                if waiting:
                    f = f._replace(clear={**f.clear, **waiting},
                                   message=f"{f.message} Not yet resolved: {current.title[0].lower()}{current.title[1:]}.")
            current.resolved_at = at
            s.flush()
        if f:
            s.add(Alert(voyage_id=voyage_id, type=kind, severity=f.severity, title=f.title, message=f.message,
                        magnitude=f.magnitude, clear=f.clear, created_at=at))
            s.flush()


# ------------------------------------------------------------------- monitoring
class Monitor:
    def __init__(self, db, evaluator, interval_min: int):
        self.db, self.evaluator, self.interval = db, evaluator, timedelta(minutes=interval_min)

    def run_due(self) -> int:
        """Checks every due voyage, one after the other. A failure is logged and does not stop the rest."""
        done = 0
        while claimed := self._claim():
            try:
                self.check(*claimed, client_ip=None)
                done += 1
            except Exception:
                log.exception("Scheduled check of voyage %s failed", claimed[1])
        return done

    def _claim(self) -> tuple[str, str] | None:
        t = now()
        due = or_(Voyage.monitor_claimed_at.is_(None), Voyage.monitor_claimed_at <= t - self.interval)
        with self.db.tx() as s:
            for vid, owner in s.execute(select(Voyage.id, Voyage.owner_id).where(Voyage.status == "ACTIVE", due).limit(20)):
                # The conditional update lets one process win when several run.
                if s.execute(update(Voyage).where(Voyage.id == vid, due).values(monitor_claimed_at=t)).rowcount:
                    return owner, vid
        return None

    def check(self, owner: str, voyage_id: str, client_ip: str | None) -> dict:
        at = now()
        with self.db.tx() as s:
            v = _active(s, owner, voyage_id)
            plan = s.get(Plan, v.selected_plan_id)
            candidate = next(c for c in plan.document["candidates"] if c["id"] == v.selected_candidate_id)
            inputs = plan.inputs
            last, *older = [*s.scalars(select(Position).where(Position.voyage_id == v.id).order_by(
                Position.reported_at.desc(), Position.created_at.desc()).limit(2)), None][:2]
            open_alerts = s.scalars(select(Alert).where(Alert.voyage_id == v.id, Alert.resolved_at.is_(None))).all()
            prev = s.scalar(select(Snapshot).where(Snapshot.voyage_id == v.id).order_by(Snapshot.at.desc()).limit(1))
            departed = max(v.started_at, parse(v.input["departureTime"]))
        route, speed = Route(candidate["coordinates"]), inputs["speedKn"]
        made_good = _speed(route, last, older[0] if older else None)
        last_speed = made_good if (made_good or 0) >= MIN_USABLE_SPEED_KN else None
        stopped = made_good is not None and last_speed is None
        if last and not stopped and route.project([last.lon, last.lat])[0] > SAILED_NM:
            departed = min(departed, last.reported_at)      # seen under way: it left earlier than recorded
        point, along, reported = _fix(route, last_speed or speed, last, departed, at)
        ahead = [point] if reported else []
        ahead += route.slice(along, route.length_nm) if route.length_nm - along > 0.1 else [route.points[-1]]
        doc = {"id": new_id(), "at": iso(at), "position": {"lon": round(point[0], 6), "lat": round(point[1], 6),
                                                           "source": "REPORTED" if reported else "ESTIMATED"}}
        if all(distance_nm(p, ahead[-1]) < 1 for p in ahead):
            doc |= {"remainingNm": 0, "riskScore": None, "maxWaveHeightM": None, "maxWindSpeedMs": None,
                    "fuelRemainingT": 0.0, "eta": iso(at), "sources": [], "changes": [
                        "The vessel is at the end of the route. Complete the voyage." if reported else
                        "The vessel is at the end of the route by dead reckoning. Report a position or complete the voyage."]}
            findings, seen = [], {}
        else:
            # Time runs from the report, whose position is used, unless the vessel was stopped; never from before the
            # departure.
            under_way = max(last.reported_at if reported and not stopped else at, departed)
            ev = self.evaluator.evaluate([("remaining", ahead)], inputs["vessel"], inputs["loadFactor"], speed, under_way,
                                         client_ip, time.monotonic())
            r = ev["routes"][0]
            risk = r["risk"] or {}
            state = State(r["weather"]["maxWaveHeightM"], r["weather"]["maxWindSpeedMs"], risk.get("score"),
                          risk.get("classification"), r["security"]["maxLevel"],
                          under_way + timedelta(hours=r["distanceNm"] / (last_speed or speed)),
                          *_cover(r["weather"]["coverage"], r["weather"]["waveCoverage"]))
            planned = _planned(candidate, along)
            p = prev.document if prev else None
            before = State(p["maxWaveHeightM"], p["maxWindSpeedMs"], p["riskScore"], None, 0, parse(p["eta"])) \
                if p and p["sources"] else None
            findings = evaluate(state, planned, held_baseline(open_alerts, before, planned.eta),
                                inputs["vessel"]["maxWaveHeightM"])
            seen = observed(state, reported, last_speed is not None)
            doc |= {"remainingNm": r["distanceNm"], "riskScore": state.risk, "maxWaveHeightM": state.wave_m,
                    "maxWindSpeedMs": state.wind_ms, "fuelRemainingT": r["fuel"] and r["fuel"]["valueT"],
                    "eta": iso(state.eta), "sources": ev["sources"],
                    "changes": changes(state, before or planned, "the last check" if before else "the plan")}
        with self.db.tx() as s:
            v = _active(s, owner, voyage_id, lock=True)     # it may have been completed meanwhile
            s.add(Snapshot(id=doc["id"], voyage_id=v.id, at=at, document=doc))
            # A check that started later may have finished first: its alerts are the current ones.
            if not s.scalar(select(Snapshot.id).where(Snapshot.voyage_id == v.id, Snapshot.at > at).limit(1)):
                apply_findings(s, v.id, findings, seen, at)
            v.monitor_claimed_at = at
        return doc


def _active(s, owner: str, voyage_id: str, lock: bool = False) -> Voyage:
    v = owned_voyage(s, owner, voyage_id, lock)
    if v.status != "ACTIVE":
        raise invalid_state(f"Only an active voyage can be monitored. This one is {v.status}.", status=v.status)
    return v


def _speed(route: Route, last: Position | None, older: Position | None) -> float | None:
    """The reported speed, or else the speed along the route between the last two reports."""
    if last is None or last.speed_kn is not None:
        return last and last.speed_kn
    hours = (last.reported_at - older.reported_at).total_seconds() / 3600 if older else 0
    if not 1 <= hours <= 48:
        return None
    a, b = (route.project([x.lon, x.lat])[0] for x in (older, last))
    return max(0.0, b - a) / hours


def _fix(route: Route, speed: float, last: Position | None, departed: datetime, at: datetime):
    """(point, distance along the route, whether it is a fresh report)"""
    along, since = 0.0, departed
    if last is not None:
        along, since = route.project([last.lon, last.lat])[0], max(last.reported_at, departed)
        if at - last.reported_at <= REPORT_FRESH:
            return [last.lon, last.lat], along, True
    along = min(route.length_nm, along + max(0.0, (at - since).total_seconds() / 3600) * speed)
    return route.point_at(along), along, False


def _planned(candidate: dict, along_nm: float) -> State:
    """What the plan expected for the segments still ahead. Risk is only known for the whole route."""
    ahead, end = [], 0.0
    for seg in candidate["segments"]:
        end += seg["distanceNm"]
        if end > along_nm:
            ahead.append(seg)

    def top(key):
        return max((x["conditions"][key] for x in ahead if x["conditions"][key] is not None), default=None)
    risk = candidate["risk"] or {}
    return State(top("waveHeightM"), top("windSpeedMs"), risk.get("score"), risk.get("classification"),
                 max((x["securityLevel"] for x in ahead), default=0), parse(candidate["eta"]))


def _cover(both: float, wave: float) -> tuple[float, float]:
    """Wave and wind coverage, from the average of the two and the wave one."""
    return wave, 2 * both - wave


# ------------------------------------------------------------------- endpoints
class PositionReport(Body):
    lon: float = Field(ge=-180, le=180)
    lat: float = Field(ge=-90, le=90)
    reported_at: UtcTime
    speed_kn: float | None = Field(None, ge=0, le=40)


def _position_json(p: Position) -> dict:
    return {"id": p.id, "lon": p.lon, "lat": p.lat, "reportedAt": iso(p.reported_at), "speedKn": p.speed_kn,
            "offRouteNm": p.off_route_nm}


def _alerts(s, where, limit: int = 200) -> list[dict]:
    rows = s.execute(select(Alert, Voyage.input).join(Voyage, Voyage.id == Alert.voyage_id).where(*where)
                     .order_by(Alert.created_at.desc(), Alert.id).limit(limit))
    return [_alert_json(a, trip["name"]) for a, trip in rows]


def _alert_json(a: Alert, voyage_name: str) -> dict:
    return {"id": a.id, "voyageId": a.voyage_id, "voyageName": voyage_name, "type": a.type, "severity": a.severity,
            "title": a.title, "message": a.message, "createdAt": iso(a.created_at),
            "acknowledgedAt": iso(a.acknowledged_at), "resolvedAt": iso(a.resolved_at)}


def _open():
    return [Alert.acknowledged_at.is_(None), Alert.resolved_at.is_(None)]


@router.post("/voyages/{voyage_id}/positions", status_code=201)
def report_position(voyage_id: str, body: PositionReport, user: CurrentUser, request: Request):
    with request.app.state.db.tx() as s:
        v = _active(s, user.id, voyage_id, lock=True)
        if not v.started_at - timedelta(days=1) <= body.reported_at <= now() + timedelta(minutes=5):
            raise invalid("reportedAt", "must lie between the start of the voyage and now")
        plan = s.get(Plan, v.selected_plan_id).document
        line = next(c["coordinates"] for c in plan["candidates"] if c["id"] == v.selected_candidate_id)
        off = round(Route(line).project([body.lon, body.lat])[1], 1)
        newest = s.scalar(select(func.max(Position.reported_at)).where(Position.voyage_id == v.id))
        p = Position(voyage_id=v.id, lon=body.lon, lat=body.lat, reported_at=body.reported_at, speed_kn=body.speed_kn,
                     off_route_nm=off)
        s.add(p)
        s.flush()
        # A late report of an old position must not raise or clear the alert about the current one.
        if newest is None or body.reported_at >= newest:
            apply_findings(s, v.id, off_route(off), {"off_route_nm": off}, now())
        return _position_json(p)


@router.post("/voyages/{voyage_id}/monitor")
def monitor_now(voyage_id: str, user: CurrentUser, request: Request):
    app = request.app.state
    with app.db.tx() as s:
        _active(s, user.id, voyage_id)
    with app.guard.slot(user.id):
        return app.monitor.check(user.id, voyage_id, client_ip(request))


@router.get("/voyages/{voyage_id}/monitoring")
def monitoring(voyage_id: str, user: CurrentUser, request: Request):
    """Newest first."""
    with request.app.state.db.tx() as s:
        v = owned_voyage(s, user.id, voyage_id)
        return {"snapshots": [x.document for x in s.scalars(select(Snapshot).where(Snapshot.voyage_id == v.id)
                                                            .order_by(Snapshot.at.desc()).limit(200))],
                "positions": [_position_json(p) for p in s.scalars(
                    select(Position).where(Position.voyage_id == v.id).order_by(Position.reported_at.desc()).limit(500))],
                "alerts": _alerts(s, [Alert.voyage_id == v.id])}


@router.get("/alerts")
def alerts(user: CurrentUser, request: Request, unacknowledged: bool = False):
    with request.app.state.db.tx() as s:
        return {"items": _alerts(s, [Voyage.owner_id == user.id, *(_open() if unacknowledged else [])])}


@router.post("/alerts/{alert_id}/acknowledge")
def acknowledge(alert_id: str, user: CurrentUser, request: Request):
    with request.app.state.db.tx() as s:
        row = s.execute(select(Alert, Voyage.input).join(Voyage, Voyage.id == Alert.voyage_id)
                        .where(Alert.id == alert_id, Voyage.owner_id == user.id)).first()
        if row is None:
            raise not_found("Alert")
        row[0].acknowledged_at = row[0].acknowledged_at or now()
        return _alert_json(row[0], row[1]["name"])


@router.get("/dashboard")
def dashboard(user: CurrentUser, request: Request):
    with request.app.state.db.tx() as s:
        active, n_active = page_of(s, user.id, "ACTIVE", 0, 20)
        recent, n_all = page_of(s, user.id, None, 0, 10)
        mine = [Voyage.owner_id == user.id, *_open()]
        return {"activeVoyages": active, "recentVoyages": recent, "openAlerts": _alerts(s, mine, 20),
                "counts": {"vessels": s.scalar(select(func.count()).select_from(Vessel).where(Vessel.owner_id == user.id)),
                           "voyages": n_all, "active": n_active,
                           "alerts": s.scalar(select(func.count()).select_from(Alert)
                                              .join(Voyage, Voyage.id == Alert.voyage_id).where(*mine))}}
