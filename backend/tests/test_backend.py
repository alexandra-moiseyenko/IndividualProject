"""Tests for the backend that don't call OpenAI or SerpApi, so they cost nothing to run.

Run from the backend folder with:
    python -m pytest tests
"""

import json
import os
import sys
import types
from datetime import date, timedelta
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
os.environ.setdefault("OPENAI_API_KEY", "test")
os.environ.setdefault("SERPAPI_KEY", "test")

import main  # noqa: E402
import search  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

client = TestClient(main.app)
START = (date.today() + timedelta(days=40)).isoformat()
END = (date.today() + timedelta(days=44)).isoformat()
TRIP = dict(destination="Lisbon", country="Portugal", origin="London", start=START, end=END, travellers=2, budget=800)


class FakeResponse:
    def __init__(self, body, status=200):
        self.status_code = status
        self._body = body

    def json(self):
        return self._body


def flight(price, minutes, legs, layovers=None):
    return {"price": price, "total_duration": minutes, "flights": legs, "layovers": layovers or []}


def leg(airline, dep, arr, dep_time="2027-01-01 07:00", arr_time="2027-01-01 09:40", **extra):
    return {"airline": airline, "departure_airport": {"id": dep, "time": dep_time}, "arrival_airport": {"id": arr, "time": arr_time}, **extra}


FLIGHTS = {
    "best_flights": [flight(180, 160, [leg("TAP", "LHR", "LIS")])],
    "other_flights": [
        flight(150, 300, [leg("Ryanair", "STN", "MAD", "x 06:00", "x 08:00"), leg("Ryanair", "MAD", "LIS", "x 08:40", "x 11:00")], [{"duration": 40, "name": "Madrid"}]),
        flight(900, 150, [leg("Posh", "LHR", "LIS", "x 10:00", "x 12:30", extensions=["Operated by Other Air"])]),
    ],
}
HOTELS = {
    "properties": [
        {"name": "Cheap Inn", "total_rate": {"extracted_lowest": 200}, "rate_per_night": {"extracted_lowest": 50}, "overall_rating": 3.9, "reviews": 50, "amenities": ["Breakfast ($)"]},
        {"name": "Nice Hotel", "total_rate": {"extracted_lowest": 350}, "rate_per_night": {"extracted_lowest": 88}, "overall_rating": 4.6, "reviews": 2300, "location_rating": 4.8, "amenities": ["Free breakfast"]},
        {"name": "Palace", "total_rate": {"extracted_lowest": 2000}, "overall_rating": 4.9, "reviews": 900},
        {"name": "No price"},
    ]
}


@pytest.fixture(autouse=True)
def no_real_log(tmp_path, monkeypatch):
    # keeps test requests out of the real timing log
    monkeypatch.setattr(main, "TIMINGS", tmp_path / "timings.csv")


@pytest.fixture(autouse=True)
def fake_serpapi(monkeypatch):
    calls = []

    def fake_get(url, params=None, timeout=None):
        calls.append(params)
        return FakeResponse(FLIGHTS if params["engine"] == "google_flights" else HOTELS)

    monkeypatch.setattr(search.httpx, "get", fake_get)
    search._cache.clear()
    yield calls


def test_nothing_over_budget(fake_serpapi):
    data = client.post("/api/search/stay", json=TRIP).json()
    cheapest_hotel = 200
    assert all(f["price"] + cheapest_hotel <= TRIP["budget"] for f in data["flights"]["options"])
    assert "Palace" not in [h["name"] for h in data["hotels"]["options"]]
    assert "No price" not in [h["name"] for h in data["hotels"]["options"]]
    assert data["removed_over_budget"] == 2


def test_best_fit_leaves_money_for_the_days():
    data = client.post("/api/search/stay", json=TRIP).json()
    pick = data["pick"]
    assert pick["cost"] + pick["left"] == TRIP["budget"]
    assert pick["left"] >= pick["daily_need"]


def test_searches_are_reused(fake_serpapi):
    client.post("/api/search/stay", json=TRIP)
    first = len(fake_serpapi)
    # different survey answers that don't change the SerpApi search only re-rank
    client.post("/api/search/stay", json={**TRIP, "preferences": {"budgetStyle": "save"}})
    assert len(fake_serpapi) == first
    client.post("/api/search/stay", json={**TRIP, "refresh": True})
    assert len(fake_serpapi) == first + 2


def test_survey_answers_change_the_search(fake_serpapi):
    prefs = {"flights": ["direct", "cabin bag"], "mustHaves": ["free cancellation", "breakfast"]}
    data = client.post("/api/search/stay", json={**TRIP, "preferences": prefs}).json()
    flights_call = next(c for c in fake_serpapi if c["engine"] == "google_flights")
    hotels_call = next(c for c in fake_serpapi if c["engine"] == "google_hotels")
    assert flights_call["bags"] == 2
    assert hotels_call["free_cancellation"] == "true"
    assert all(f["stops"] == 0 for f in data["flights"]["options"])
    nice = next(h for h in data["hotels"]["options"] if h["name"] == "Nice Hotel")
    cheap = next(h for h in data["hotels"]["options"] if h["name"] == "Cheap Inn")
    assert any("breakfast" in r for r in nice["reasons"])
    assert not any("breakfast" in r for r in cheap["reasons"])  # breakfast costs extra there


def test_flight_warnings():
    data = client.post("/api/search/stay", json={**TRIP, "budget": 5000}).json()
    warnings = {o["airlines"][0]: o["warnings"] for o in data["flights"]["options"]}
    assert "Only 40 min to change at Madrid" in warnings["Ryanair"]
    assert "Operated by Other Air" in warnings["Posh"]


def test_past_dates_and_missing_key(monkeypatch):
    r = client.post("/api/search/stay", json={**TRIP, "start": "2020-01-01", "end": "2020-01-03"})
    assert r.status_code == 422
    monkeypatch.delenv("SERPAPI_KEY")
    r = client.post("/api/search/stay", json={**TRIP, "travellers": 3})
    assert r.status_code == 422
    assert "SERPAPI_KEY" in r.json()["detail"]


@pytest.mark.parametrize(
    "value,text,expected",
    [
        (25, None, 25.0),
        (0, None, None),  # a bare 0 isn't trusted
        (0, "From €12,50", 10.75),
        (None, "€1,250", 1075.0),
        (None, "Free entry", 0.0),
        (None, "free cancellation, from $40", 31.6),
        (None, "varies", None),
    ],
)
def test_read_price(value, text, expected):
    assert search.read_price(value, text) == expected


def fake_openai(text, annotations=()):
    def create(**kwargs):
        part = types.SimpleNamespace(annotations=list(annotations))
        return types.SimpleNamespace(output_text=text, output=[types.SimpleNamespace(type="message", content=[part])])

    fake = types.SimpleNamespace(responses=types.SimpleNamespace(create=create))
    fake.with_options = lambda **kw: fake
    return fake


def test_things_to_do_drops_unpriced_and_over_budget(monkeypatch):
    items = [
        {"name": "Tram 28", "kind": "experience", "price_gbp": 3, "book_url": "https://www.tripadvisor.co.uk/x"},
        {"name": "Food tour", "kind": "food", "price_gbp": 0, "book_url": "https://x.example"},
        {"name": "Yacht", "kind": "tour", "price_gbp": 900, "book_url": "https://x.example"},
        {"name": "Fado night", "kind": "experience", "price_text": "From €30", "book_url": "https://www.getyourguide.com/f"},
        {"name": "Viewpoint", "kind": "free", "price_gbp": 0, "book_url": "javascript:alert(1)"},
    ]
    monkeypatch.setattr(main, "_client", fake_openai("```json\n" + json.dumps({"items": items, "summary": "ok"}) + "\n```"))
    data = client.post("/api/search/things", json=TRIP).json()
    names = [i["name"] for i in data["items"]]
    assert names == ["Tram 28", "Fado night", "Viewpoint"]
    assert data["items"][2]["url"] is None  # only https links get through
    assert data["sources"][0]["url"] == "https://www.tripadvisor.co.uk/x"


def test_guide_cache_ignores_preferences():
    plain = search.SearchRequest(**TRIP)
    with_prefs = search.SearchRequest(**TRIP, preferences={"who": ["student"]}, notes=["no museums"])
    assert search.cache_key("guide", plain) == search.cache_key("guide", with_prefs)
    assert search.cache_key("things", plain) != search.cache_key("things", with_prefs)


def test_chat_checks_every_change(monkeypatch):
    rounds = []

    def create(**kwargs):
        rounds.append(kwargs)
        if len(rounds) == 1:
            calls = [
                types.SimpleNamespace(type="function_call", name="swap_stop", arguments=json.dumps({"day": 1, "old_place_id": "a", "new_place_id": "c"}), call_id="1"),
                types.SimpleNamespace(type="function_call", name="add_stop", arguments=json.dumps({"day": 9, "place_id": "c"}), call_id="2"),
                types.SimpleNamespace(type="function_call", name="add_stop", arguments=json.dumps({"day": 1, "place_id": "made-up"}), call_id="3"),
            ]
            return types.SimpleNamespace(id="r1", output=calls, output_text="")
        return types.SimpleNamespace(id="r2", output=[], output_text="Swapped it.")

    monkeypatch.setattr(main, "_client", types.SimpleNamespace(responses=types.SimpleNamespace(create=create)))
    context = {"days": [{"stops": [{"id": "a"}, {"id": "b"}]}], "candidates": [{"id": "c"}]}
    data = client.post("/api/chat", json={"stage": "workspace", "message": "swap a", "context": context}).json()
    assert data["actions"] == [{"type": "swap", "day": 0, "placeId": "a", "newPlaceId": "c"}]
    outputs = rounds[1]["input"]
    assert outputs[1]["output"].startswith("Not done")
    assert outputs[2]["output"].startswith("Not done")


def test_requests_are_timed(tmp_path, monkeypatch):
    monkeypatch.setattr(main, "TIMINGS", tmp_path / "timings.csv")
    client.post("/api/search/stay", json=TRIP, headers={"X-Study-Mode": "survey"})
    client.post("/api/search/stay", json=TRIP, headers={"X-Study-Mode": "nonsense"})
    lines = (tmp_path / "timings.csv").read_text().splitlines()
    assert lines[0] == "time_utc,endpoint,mode,cached,status,ms"
    assert ",/api/search/stay,survey,no,200," in lines[1]
    assert ",unknown,yes,200," in lines[2]  # the same search again comes from the cache
    # new survey answers only re-rank the saved Google results, so that isn't counted as a real search
    changed = {**TRIP, "preferences": {"budgetStyle": "treat"}}
    client.post("/api/search/stay", json=changed, headers={"X-Study-Mode": "survey"})
    assert ",/api/search/stay,survey,reused,200," in (tmp_path / "timings.csv").read_text().splitlines()[3]
    summary = client.get("/api/timings").json()["summary"]
    assert [(s["mode"], s["count"]) for s in summary] == [("survey", 1)]  # cached answers left out
