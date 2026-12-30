import asyncio
from datetime import datetime, timedelta, timezone

import httpx
import pytest
from fastapi.testclient import TestClient

from app import assist
from app.config import settings
from app.main import app
from app.optimizer import RouteError, RouteRequest, optimize
from app.tracking import GpsEvent, judge

NOW = datetime(2026, 1, 1, 9, tzinfo=timezone.utc)
KEY = {"x-service-key": settings.service_key}
client = TestClient(app)  # used without "with", so no database is needed


def stop(id, lat, lng, weight=5, end_hours=8):
    return {"id": id, "lat": lat, "lng": lng, "weight_kg": weight,
            "window_start": NOW, "window_end": NOW + timedelta(hours=end_hours)}  # fmt: skip


def request(stops, capacity=100):
    return RouteRequest(start={"lat": 12.97, "lng": 77.59}, start_at=NOW, capacity_kg=capacity, stops=stops)


def test_route_visits_stops_in_a_line():
    plan = optimize(request([stop("far", 13.03, 77.59), stop("near", 12.98, 77.59), stop("mid", 13.0, 77.59)]))
    assert [s.id for s in plan.stops] == ["near", "mid", "far"]
    assert not any(s.late for s in plan.stops)


def test_tight_window_goes_first():
    plan = optimize(request([stop("near", 12.98, 77.59), stop("urgent", 13.03, 77.59, end_hours=0.4)]))
    assert plan.stops[0].id == "urgent"


def test_impossible_window_is_reported_as_late():
    assert optimize(request([stop("x", 13.2, 77.59, end_hours=0.1)])).stops[0].late


def test_capacity_and_duplicates_are_refused():
    with pytest.raises(RouteError, match="more than the vehicle limit"):
        optimize(request([stop("a", 13, 77.5, 80), stop("b", 13, 77.6, 80)]))
    with pytest.raises(RouteError, match="twice"):
        optimize(request([stop("a", 13, 77.5), stop("a", 13, 77.6)]))


def gps(minutes, lat, source="device"):
    return GpsEvent(event_id="event-0001", trip_id="t", vehicle_id="v", lat=lat, lng=77.59,
                    recorded_at=NOW + timedelta(minutes=minutes), source=source)  # fmt: skip


def test_gps_rules():
    last = {"lat": 12.97, "lng": 77.59, "recorded_at": NOW}
    assert judge(None, gps(0, 12.97)).result == "accepted"
    assert judge(last, gps(5, 12.98)).result == "accepted"
    assert judge(last, gps(-5, 12.98)).result == "out_of_order"
    assert judge(last, gps(1, 14.0)).result == "suspect"


def test_impossible_coordinates_and_missing_key():
    event = gps(0, 12.9).model_dump(mode="json")
    assert client.post("/gps", json=event).status_code == 401
    assert client.post("/route/optimize", json={}, headers=KEY).status_code == 422
    with pytest.raises(ValueError):
        gps(0, 123)


def test_eta_grows_along_the_route():
    body = {"position": {"lat": 12.97, "lng": 77.59}, "from_time": NOW.isoformat(),
            "stops": [{"lat": 12.98, "lng": 77.59}, {"lat": 13.0, "lng": 77.59}]}  # fmt: skip
    first, second = client.post("/eta", json=body, headers=KEY).json()
    assert first < second


FACTS = [{"source": "SHP-1001", "text": "SHP-1001 is delivered."}]


def run_answer(monkeypatch, handler):
    monkeypatch.setattr(settings, "assist_base_url", "http://model.test")
    monkeypatch.setattr(settings, "assist_model", "test-model")

    async def go():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http:
            return await assist.answer(assist.AnswerRequest(question="Where is it?", facts=FACTS), http)

    return asyncio.run(go())


def reply(content):
    return httpx.Response(200, json={"choices": [{"message": {"content": content}}], "usage": {"total_tokens": 42}})


def test_model_answer_is_used_when_valid(monkeypatch):
    out = run_answer(monkeypatch, lambda _: reply('{"answer": "Delivered [1]", "citations": [1]}'))
    assert (out.provider, out.tokens, out.citations) == ("test-model", 42, [1])


@pytest.mark.parametrize(
    "content", ["not json", '{"answer": "x", "citations": [9]}', '{"answer": "x", "citations": []}']
)
def test_bad_model_output_falls_back(monkeypatch, content):
    assert run_answer(monkeypatch, lambda _: reply(content)).provider == "builtin-fallback"


def test_model_outage_retries_then_falls_back(monkeypatch):
    calls = []

    def down(req):
        calls.append(req)
        return httpx.Response(503)

    assert run_answer(monkeypatch, down).provider == "builtin-fallback"
    assert len(calls) == 3


def test_no_facts_means_no_guess(monkeypatch):
    monkeypatch.setattr(app.state, "http", None, raising=False)
    out = client.post("/assist/answer", json={"question": "Who won the match?", "facts": []}, headers=KEY).json()
    assert out["evidence"] == "none" and out["citations"] == []


def test_embedding_is_repeatable_and_matches_words():
    a, b, c = (assist.embed(t) for t in ("delivery proof photo", "proof of delivery", "vehicle oil change"))
    dot = lambda x, y: sum(i * j for i, j in zip(x, y, strict=True))  # noqa: E731
    assert a == assist.embed("delivery proof photo")
    assert dot(a, b) > dot(a, c)
