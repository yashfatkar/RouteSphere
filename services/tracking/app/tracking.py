"""GPS events: check them, store them, and keep one latest position per vehicle."""

from datetime import datetime, timedelta, timezone
from typing import Literal

from psycopg import AsyncConnection
from pydantic import AwareDatetime, BaseModel, Field

from .geo import SERVICE_MIN, drive_min, road_km, straight_km
from .optimizer import Point

MAX_KMH = 160
CLOCK_SKEW = timedelta(minutes=2)
STALE_AFTER = timedelta(minutes=10)


class GpsEvent(Point):
    event_id: str = Field(min_length=8, max_length=100)
    trip_id: str
    vehicle_id: str
    recorded_at: AwareDatetime
    source: Literal["device", "simulator"] = "device"


class GpsResult(BaseModel):
    result: Literal["accepted", "duplicate", "out_of_order", "suspect"]
    reason: str | None = None


class EtaRequest(BaseModel):
    position: Point
    from_time: AwareDatetime
    stops: list[Point] = Field(max_length=40)


def judge(last: dict | None, event: GpsEvent) -> GpsResult:
    if last is None:
        return GpsResult(result="accepted")
    if event.recorded_at <= last["recorded_at"]:
        return GpsResult(result="out_of_order", reason="Older than the latest known position")
    if event.source == "device":
        km = straight_km((last["lat"], last["lng"]), event.xy)
        hours = (event.recorded_at - last["recorded_at"]).total_seconds() / 3600
        # A few metres of GPS drift is normal, so very short hops are never suspect.
        if km > 0.2 and km / hours > MAX_KMH:
            return GpsResult(result="suspect", reason=f"Jump of {km:.1f} km is too fast to be real")
    return GpsResult(result="accepted")


async def ingest(conn: AsyncConnection, event: GpsEvent) -> GpsResult:
    if event.recorded_at > datetime.now(timezone.utc) + CLOCK_SKEW:
        raise ValueError("Event time is in the future")
    async with conn.transaction():
        # One vehicle's events are handled one at a time.
        await conn.execute("SELECT pg_advisory_xact_lock(hashtext(%s))", (event.vehicle_id,))
        cur = await conn.execute("SELECT 1 FROM gps_events WHERE event_id = %s", (event.event_id,))
        if await cur.fetchone():
            return GpsResult(result="duplicate", reason="This event was already received")
        cur = await conn.execute(
            "SELECT lat, lng, recorded_at FROM latest_positions WHERE vehicle_id = %s AND trip_id = %s",
            (event.vehicle_id, event.trip_id),
        )
        verdict = judge(await cur.fetchone(), event)
        cur = await conn.execute(
            """INSERT INTO gps_events (event_id, trip_id, vehicle_id, lat, lng, source, result, recorded_at)
               VALUES (%s,%s,%s,%s,%s,%s,%s,%s) ON CONFLICT (event_id) DO NOTHING""",
            (
                event.event_id, event.trip_id, event.vehicle_id, event.lat, event.lng,
                event.source, verdict.result, event.recorded_at,
            ),
        )  # fmt: skip
        if cur.rowcount == 0:
            return GpsResult(result="duplicate", reason="This event was already received")
        if verdict.result == "accepted":
            await conn.execute(
                """INSERT INTO latest_positions (vehicle_id, trip_id, lat, lng, recorded_at)
                   VALUES (%s,%s,%s,%s,%s)
                   ON CONFLICT (vehicle_id) DO UPDATE SET trip_id = excluded.trip_id, lat = excluded.lat,
                     lng = excluded.lng, recorded_at = excluded.recorded_at""",
                (event.vehicle_id, event.trip_id, event.lat, event.lng, event.recorded_at),
            )
    return verdict


def etas(req: EtaRequest) -> list[datetime]:
    here, clock, out = req.position.xy, req.from_time, []
    for stop in req.stops:
        clock += timedelta(minutes=drive_min(road_km(here, stop.xy)))
        out.append(clock)
        clock += timedelta(minutes=SERVICE_MIN)
        here = stop.xy
    return out


async def fleet_report(conn: AsyncConnection) -> list[dict]:
    cur = await conn.execute("SELECT id::text, plate FROM vehicles WHERE status <> 'retired' ORDER BY plate")
    report = {r["id"]: {"plate": r["plate"], "km": 0.0, "events": 0, "last_seen": None} for r in await cur.fetchall()}
    cur = await conn.execute(
        """SELECT vehicle_id::text AS v, trip_id, lat, lng, recorded_at FROM gps_events
           WHERE result = 'accepted' AND recorded_at > now() - interval '30 days'
           ORDER BY vehicle_id, trip_id, recorded_at"""
    )
    prev = None
    async for row in cur:
        entry = report.get(row["v"])
        if entry is None:
            continue
        if prev and prev["v"] == row["v"] and prev["trip_id"] == row["trip_id"]:
            entry["km"] += straight_km((prev["lat"], prev["lng"]), (row["lat"], row["lng"]))
        entry["events"] += 1
        entry["last_seen"] = max(entry["last_seen"] or row["recorded_at"], row["recorded_at"])
        prev = row
    now = datetime.now(timezone.utc)
    for entry in report.values():
        entry["km"] = round(entry["km"], 2)
        entry["stale"] = entry["last_seen"] is None or now - entry["last_seen"] > STALE_AFTER
    return list(report.values())
