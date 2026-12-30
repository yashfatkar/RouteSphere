"""Puts delivery stops in a good order.

Method: start with "always go to the nearest stop", then keep reversing parts
of the route while that lowers the cost (2-opt). Cost = driving minutes plus a
heavy penalty for every minute after a delivery window closes.

Limits: distances are estimates (straight line x 1.3), speed is constant, there
is one vehicle per route, and the result is good but not proven to be the best.
"""

from datetime import datetime, timedelta

from pydantic import AwareDatetime, BaseModel, Field

from .geo import SERVICE_MIN, drive_min, road_km

LATE_PENALTY = 50


class Point(BaseModel):
    lat: float = Field(ge=-90, le=90)
    lng: float = Field(ge=-180, le=180)

    @property
    def xy(self) -> tuple[float, float]:
        return (self.lat, self.lng)


class Stop(Point):
    id: str
    weight_kg: float = Field(gt=0)
    window_start: AwareDatetime
    window_end: AwareDatetime


class RouteRequest(BaseModel):
    start: Point
    start_at: AwareDatetime
    capacity_kg: float = Field(gt=0)
    stops: list[Stop] = Field(min_length=1, max_length=40)


class PlannedStop(BaseModel):
    id: str
    seq: int
    leg_km: float
    eta_at: datetime
    late: bool


class RoutePlan(BaseModel):
    stops: list[PlannedStop]
    total_km: float
    total_min: float


class RouteError(ValueError):
    pass


def _walk(req: RouteRequest, order: list[Stop]) -> tuple[RoutePlan, float]:
    here, clock, km, late_min = req.start.xy, req.start_at, 0.0, 0.0
    planned = []
    for seq, stop in enumerate(order, 1):
        leg = road_km(here, stop.xy)
        arrive = clock + timedelta(minutes=drive_min(leg))
        arrive = max(arrive, stop.window_start)  # early drivers wait
        late = max(0.0, (arrive - stop.window_end).total_seconds() / 60)
        planned.append(PlannedStop(id=stop.id, seq=seq, leg_km=round(leg, 2), eta_at=arrive, late=late > 0))
        km, late_min = km + leg, late_min + late
        here, clock = stop.xy, arrive + timedelta(minutes=SERVICE_MIN)
    minutes = (clock - req.start_at).total_seconds() / 60
    plan = RoutePlan(stops=planned, total_km=round(km, 2), total_min=round(minutes, 1))
    # Distance is part of the cost so waiting for a window does not hide a detour.
    return plan, minutes + drive_min(km) + late_min * LATE_PENALTY


def optimize(req: RouteRequest) -> RoutePlan:
    if len({s.id for s in req.stops}) != len(req.stops):
        raise RouteError("The same shipment is listed twice")
    load = sum(s.weight_kg for s in req.stops)
    if load > req.capacity_kg:
        raise RouteError(f"Load of {load:g} kg is more than the vehicle limit of {req.capacity_kg:g} kg")

    left, order, here = list(req.stops), [], req.start.xy
    while left:
        nearest = min(left, key=lambda s: road_km(here, s.xy))
        left.remove(nearest)
        order.append(nearest)
        here = nearest.xy

    # Also try "earliest deadline first" and keep whichever start is better.
    by_deadline = sorted(req.stops, key=lambda s: s.window_end)
    order = min(order, by_deadline, key=lambda o: _walk(req, o)[1])
    plan, cost = _walk(req, order)

    for _ in range(20):  # bounded, so a request can never run forever
        improved = False
        for i in range(len(order) - 1):
            for j in range(i + 1, len(order)):
                trial = order[:i] + order[i : j + 1][::-1] + order[j + 1 :]
                trial_plan, trial_cost = _walk(req, trial)
                if trial_cost < cost - 1e-6:
                    order, plan, cost, improved = trial, trial_plan, trial_cost, True
        if not improved:
            break
    return plan
