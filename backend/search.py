"""Search for the three results tabs on the workspace.

Flights and hotels come from SerpApi, which returns Google Flights and Google Hotels
results as JSON. I picked it because Skyscanner and Booking.com don't give students API
access, and scraping them breaks their terms. Google already compares most of the big
sites (Booking.com, Expedia, Trip.com and the airlines), so the prices are close to what
the traveller would find themselves. Each result also gets prefilled links to Skyscanner,
Expedia and Booking.com so they can check and book there.

Things to do and the "good to know" tab use the OpenAI web search tool, limited to sites
where travellers review and recommend things (Tripadvisor, GetYourGuide, Reddit and so on).

Everything over budget is removed in code, not left to the model.
Results are cached for a few hours so reloading the page doesn't use up searches.
"""

from __future__ import annotations

import json
import logging
import os
import re
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import date
from urllib.parse import quote, urlencode

import httpx
import openai
from pydantic import BaseModel, Field

log = logging.getLogger("waymark.search")

SERPAPI_URL = "https://serpapi.com/search.json"
CACHE_SECONDS = 6 * 60 * 60
# Without a limit the model can keep searching for minutes, which is slow and costs more
MAX_WEB_SEARCHES = {"things": 5, "guide": 4}
WEB_TIMEOUT_SECONDS = 90
_cache: dict[str, tuple[float, dict]] = {}


class SearchRequest(BaseModel):
    destination: str = Field(min_length=1, max_length=120)
    country: str | None = Field(default=None, max_length=80)
    origin: str = Field(default="London", min_length=1, max_length=120)
    start: str = Field(pattern=r"^\d{4}-\d{2}-\d{2}$")
    end: str = Field(pattern=r"^\d{4}-\d{2}-\d{2}$")
    travellers: int = Field(ge=1, le=20)
    budget: int = Field(ge=1, le=1_000_000)
    preferences: dict | None = None
    notes: list[str] = Field(default=[], max_length=12)
    refresh: bool = False


class SearchError(Exception):
    """A problem I can explain to the traveller."""


# ---------- small helpers ----------


_locks: dict[str, threading.Lock] = {}
# whether the last cached() call in this thread was answered from the cache (for the timing log)
_last = threading.local()
_locks_guard = threading.Lock()


def cached(key: str, refresh: bool, make):
    """Keeps results for a few hours. If the same search is already running (the home page
    starts some searches early), the second caller waits for it instead of paying twice."""
    with _locks_guard:
        lock = _locks.setdefault(key, threading.Lock())
    with lock:
        now = time.time()
        if not refresh and key in _cache and now - _cache[key][0] < CACHE_SECONDS:
            _last.hit = True
            return _cache[key][1]
        _last.reused = False
        value = make()
        _cache[key] = (time.time(), value)
        _last.hit = False
        return value


def last_was_cached() -> bool:
    return getattr(_last, "hit", False)


def cache_state() -> str:
    """hit: the whole answer was saved. reused: only re-ranked from saved Google results
    (e.g. after changing the survey). miss: a real search."""
    if last_was_cached():
        return "hit"
    return "reused" if getattr(_last, "reused", False) else "miss"


def _run_noting_cache(fn, *args):
    # runs in a worker thread, so the cache flag has to be read there
    value = fn(*args)
    return value, last_was_cached()


def cache_key(kind: str, req: SearchRequest) -> str:
    data = req.model_dump(exclude={"refresh"})
    if kind == "guide":
        # the tips are the same for everyone going there, so they can be shared and started early
        data = {k: data[k] for k in ("destination", "country", "start", "end", "travellers", "budget")}
    return kind + ":" + json.dumps(data, sort_keys=True)


def pref(req: SearchRequest, name: str, default=None):
    """One survey answer, or the default when the survey is off."""
    if not req.preferences:
        return default
    value = req.preferences.get(name)
    return default if value in (None, "") else value


def nights(req: SearchRequest) -> int:
    return (date.fromisoformat(req.end) - date.fromisoformat(req.start)).days


def days(req: SearchRequest) -> int:
    return nights(req) + 1


def place_name(req: SearchRequest) -> str:
    return f"{req.destination}, {req.country}" if req.country else req.destination


def safe_url(url) -> str | None:
    return url if isinstance(url, str) and url.startswith("https://") else None


def check_dates(req: SearchRequest):
    start = date.fromisoformat(req.start)
    if start < date.today():
        raise SearchError("The trip starts in the past, so there's nothing to book.")
    if (start - date.today()).days > 330:
        raise SearchError("Flights and hotels can only be searched up to about 11 months ahead.")
    if req.end < req.start:
        raise SearchError("The last day is before the first day.")


def serpapi(params: dict, refresh: bool = False) -> dict:
    """SerpApi results are cached by the search itself, so changing the survey only re-ranks."""
    return cached("serpapi:" + json.dumps(params, sort_keys=True), refresh, lambda: _serpapi(params))


def _serpapi(params: dict) -> dict:
    key = os.getenv("SERPAPI_KEY")
    if not key:
        raise SearchError("No SerpApi key found. Add SERPAPI_KEY to backend/.env and restart the server.")
    try:
        res = httpx.get(SERPAPI_URL, params={**params, "api_key": key}, timeout=40)
    except httpx.HTTPError as err:
        log.warning("SerpApi request failed: %s", err)
        raise SearchError("Couldn't reach the flight and hotel search. Check your internet connection.")
    try:
        body = res.json()
    except ValueError:
        body = {}
    if res.status_code == 401:
        raise SearchError("The SerpApi key is wrong. Check SERPAPI_KEY in backend/.env.")
    if res.status_code == 429:
        raise SearchError("The SerpApi search limit has been reached for this month.")
    if res.status_code >= 400 or body.get("error"):
        message = str(body.get("error", ""))
        log.warning("SerpApi %s: %s", res.status_code, message)
        if "hasn't returned any results" in message:
            return {}
        raise SearchError("The flight and hotel search returned an error. Try again in a minute.")
    return body


# ---------- airports ----------

# Common UK departure points, so most searches don't need an extra AI call
KNOWN_AIRPORTS = {
    "london": ["LHR", "LGW", "STN", "LTN"],
    "manchester": ["MAN"],
    "birmingham": ["BHX"],
    "bristol": ["BRS"],
    "edinburgh": ["EDI"],
    "glasgow": ["GLA"],
    "liverpool": ["LPL"],
    "leeds": ["LBA"],
    "newcastle": ["NCL"],
    "belfast": ["BFS", "BHD"],
    "lisbon": ["LIS"],
    "barcelona": ["BCN"],
    "rome": ["FCO", "CIA"],
    "paris": ["CDG", "ORY"],
    "new york": ["JFK", "EWR", "LGA"],
    "tokyo": ["HND", "NRT"],
}


def airports_for(city: str, country: str | None, client_fn, model: str) -> list[str]:
    plain = city.split(",")[0].strip().lower()
    if plain in KNOWN_AIRPORTS:
        return KNOWN_AIRPORTS[plain]

    def ask():
        response = client_fn().chat.completions.create(
            model=model,
            messages=[
                {
                    "role": "system",
                    "content": "Give the IATA codes of the main passenger airports that serve a city, "
                    "nearest or busiest first, at most 3. If the city has no airport, give the nearest "
                    'useful ones. Answer only with JSON like {"airports": ["LIS"]}.',
                },
                {"role": "user", "content": f"{city}{', ' + country if country else ''}"},
            ],
            response_format={"type": "json_object"},
        )
        data = json.loads(response.choices[0].message.content or "{}")
        codes = [c.strip().upper() for c in data.get("airports", []) if isinstance(c, str)]
        return {"codes": [c for c in codes if re.fullmatch(r"[A-Z]{3}", c)][:3]}

    codes = cached(f"airports:{plain}:{country}", False, ask)["codes"]
    if not codes:
        raise SearchError(f"I couldn't find an airport for {city}.")
    return codes


# ---------- links to the booking sites ----------


def flight_links(origin: list[str], dest: list[str], req: SearchRequest) -> list[dict]:
    o, d = origin[0], dest[0]
    s, e = date.fromisoformat(req.start), date.fromisoformat(req.end)
    # Skyscanner has a code for all London airports together
    sky_from = "lond" if o in KNOWN_AIRPORTS["london"] else o.lower()
    sky = f"https://www.skyscanner.net/transport/flights/{sky_from}/{d.lower()}/{s:%y%m%d}/{e:%y%m%d}/?adultsv2={req.travellers}&currency=GBP"
    expedia = (
        "https://www.expedia.co.uk/Flights-Search?trip=roundtrip"
        f"&leg1=from:{o},to:{d},departure:{s:%d/%m/%Y}TANYT"
        f"&leg2=from:{d},to:{o},departure:{e:%d/%m/%Y}TANYT"
        f"&passengers=adults:{req.travellers}&mode=search"
    )
    return [{"site": "Skyscanner", "url": sky}, {"site": "Expedia", "url": expedia}]


def hotel_links(req: SearchRequest) -> list[dict]:
    where = place_name(req)
    booking = "https://www.booking.com/searchresults.en-gb.html?" + urlencode(
        {"ss": where, "checkin": req.start, "checkout": req.end, "group_adults": req.travellers, "no_rooms": 1, "selected_currency": "GBP"}
    )
    expedia = "https://www.expedia.co.uk/Hotel-Search?" + urlencode(
        {"destination": where, "startDate": req.start, "endDate": req.end, "adults": req.travellers}
    )
    return [{"site": "Booking.com", "url": booking}, {"site": "Expedia", "url": expedia}]


def hotel_booking_link(name: str, req: SearchRequest) -> str:
    return "https://www.booking.com/searchresults.en-gb.html?" + urlencode(
        {"ss": f"{name}, {req.destination}", "checkin": req.start, "checkout": req.end, "group_adults": req.travellers, "selected_currency": "GBP"}
    )


# ---------- flights ----------


def clock(text: str | None) -> str:
    # SerpApi gives "2027-04-03 07:25"
    return text[-5:] if text else ""


def search_flights(req: SearchRequest, client_fn, model: str) -> dict:
    origin = airports_for(req.origin, None, client_fn, model)
    dest = airports_for(req.destination, req.country, client_fn, model)
    links = flight_links(origin, dest, req)
    if set(origin) & set(dest):
        return {"options": [], "links": [], "note": "You're starting in the same place, so there are no flights to search."}

    body = serpapi(
        {
            "engine": "google_flights",
            "departure_id": ",".join(origin),
            "arrival_id": ",".join(dest),
            "outbound_date": req.start,
            "return_date": req.end,
            "type": 1,
            "adults": req.travellers,
            "currency": "GBP",
            "gl": "uk",
            "hl": "en-GB",
            # a cabin bag each, so the price shown is what they'll actually pay
            **({"bags": min(req.travellers, 4)} if "cabin bag" in pref(req, "flights", []) else {}),
        },
        req.refresh,
    )

    options = []
    for item in (body.get("best_flights") or []) + (body.get("other_flights") or []):
        legs = item.get("flights") or []
        price = item.get("price")
        if not legs or not isinstance(price, (int, float)):
            continue
        first, last = legs[0], legs[-1]
        airlines = sorted({leg.get("airline", "") for leg in legs if leg.get("airline")})
        options.append(
            {
                "price": price,
                "airlines": airlines,
                "logo": safe_url(item.get("airline_logo") or first.get("airline_logo")),
                "from_airport": first.get("departure_airport", {}).get("id"),
                "to_airport": last.get("arrival_airport", {}).get("id"),
                "departs": clock(first.get("departure_airport", {}).get("time")),
                "arrives": clock(last.get("arrival_airport", {}).get("time")),
                "minutes": item.get("total_duration"),
                "stops": len(legs) - 1,
                "flight_numbers": [leg.get("flight_number") for leg in legs if leg.get("flight_number")],
                "warnings": flight_warnings(item, legs),
            }
        )

    wanted = pref(req, "flights", [])
    notes = []
    if "direct" in wanted:
        direct = [o for o in options if o["stops"] == 0]
        if direct:
            options = direct
        else:
            notes.append("There are no direct flights on these dates, so these have changes.")
    if "daytime" in wanted:
        daytime = [o for o in options if "07:00" <= (o["departs"] or "12:00") <= "21:00"]
        if daytime:
            options = daytime
    if "cabin bag" in wanted:
        notes.append("Cabin bag fees are added where the airline publishes them. Check the bag price on the booking site before paying.")

    insights = body.get("price_insights") or {}
    return {
        "note": " ".join(notes) or None,
        "options": options,
        "links": links,
        "google_url": safe_url((body.get("search_metadata") or {}).get("google_flights_url")),
        "typical_range": insights.get("typical_price_range"),
        "price_level": insights.get("price_level"),
        "airports": {"from": origin, "to": dest},
    }


def flight_warnings(item: dict, legs: list[dict]) -> list[str]:
    """Things people say comparison sites hide: tight or overnight changes, a different
    airline flying the plane, and flights that are often late."""
    out = []
    for stop in item.get("layovers") or []:
        mins = stop.get("duration") or 0
        where = stop.get("name") or stop.get("id") or "the change"
        if stop.get("overnight"):
            out.append(f"Overnight change at {where}")
        elif mins and mins < 60:
            out.append(f"Only {mins} min to change at {where}")
        elif mins >= 300:
            out.append(f"{mins // 60}h wait at {where}")
    for leg in legs:
        for ext in leg.get("extensions") or []:
            if isinstance(ext, str) and ext.lower().startswith("operated by") and ext not in out:
                out.append(ext)
        if leg.get("often_delayed_by_over_30_min"):
            out.append(f"{leg.get('flight_number') or 'One flight'} is often over 30 min late")
    return out[:3]


def rank_flights(options: list[dict], limit: int) -> list[dict]:
    """Sorts by a mix of price, time and changes, and labels the cheapest and quickest."""
    if not options:
        return []
    cheapest = min(o["price"] for o in options)
    quickest = min(o["minutes"] or 10_000 for o in options)
    for o in options:
        minutes = o["minutes"] or quickest * 2
        o["score"] = (o["price"] / cheapest) + 0.5 * (minutes / quickest) + 0.25 * o["stops"] + 0.15 * len(o.get("warnings") or [])
        o["labels"] = []
        if o["price"] == cheapest:
            o["labels"].append("Cheapest")
        if o["minutes"] == quickest:
            o["labels"].append("Quickest")
        if o["stops"] == 0:
            o["labels"].append("Direct")
    ranked = sorted(options, key=lambda o: o["score"])
    ranked[0]["labels"].insert(0, "Best overall")
    for o in ranked:
        o.pop("score", None)
    return ranked[:limit]


# ---------- hotels ----------


def search_hotels(req: SearchRequest) -> dict:
    n = nights(req)
    links = hotel_links(req)
    if n < 1:
        return {"options": [], "links": links, "note": "It's a day trip, so I didn't look for somewhere to stay."}

    types = pref(req, "stayTypes", [])
    params = {
        "engine": "google_hotels",
        "q": f"{'hostels' if types == ['hostel'] else 'hotels'} in {place_name(req)}",
        "check_in_date": req.start,
        "check_out_date": req.end,
        "adults": req.travellers,
        "currency": "GBP",
        "gl": "uk",
        "hl": "en",
    }
    if types == ["apartment"]:
        params["vacation_rentals"] = "true"
    if "free cancellation" in pref(req, "mustHaves", []):
        params["free_cancellation"] = "true"
    if "rated 8+" in pref(req, "mustHaves", []):
        params["rating"] = 8  # 4.0 and up
    body = serpapi(params, req.refresh)

    options = []
    for p in body.get("properties") or []:
        per_night = (p.get("rate_per_night") or {}).get("extracted_lowest")
        total = (p.get("total_rate") or {}).get("extracted_lowest")
        if total is None and per_night is not None:
            total = per_night * n
        if total is None:
            continue
        sites = [s.get("source") for s in p.get("prices") or [] if s.get("source")]
        images = p.get("images") or []
        options.append(
            {
                "name": p.get("name", "Unnamed"),
                "kind": p.get("type"),
                "total": round(total),
                "per_night": round(per_night) if per_night is not None else round(total / n),
                "rating": p.get("overall_rating"),
                "reviews": p.get("reviews"),
                "location_rating": p.get("location_rating"),
                "stars": p.get("extracted_hotel_class"),
                "amenities": (p.get("amenities") or [])[:20],
                "image": safe_url(images[0].get("thumbnail")) if images else None,
                "website": safe_url(p.get("link")),
                "booking_url": hotel_booking_link(p.get("name", ""), req),
                "compared_sites": sites[:4],
                "lat": (p.get("gps_coordinates") or {}).get("latitude"),
                "lng": (p.get("gps_coordinates") or {}).get("longitude"),
            }
        )
    return {"options": options, "links": links}


# survey "must have" answers and the words Google Hotels uses for them
AMENITY_WORDS = {
    # "Breakfast ($)" means you pay extra, so only count the free ones
    "breakfast": ["free breakfast", "breakfast included"],
    "wifi": ["free wi-fi", "free wifi"],
    "air conditioning": ["air conditioning"],
    "pool": ["pool"],
    "kitchen": ["kitchen"],
    "parking": ["parking"],
    "family rooms": ["kid-friendly", "child", "family"],
}

# how much each thing counts: rating, location, price
STYLE_WEIGHTS = {"save": (0.25, 0.2, 0.55), "balanced": (0.35, 0.25, 0.4), "treat": (0.5, 0.3, 0.2)}


def rank_hotels(options: list[dict], prefs: dict | None, limit: int) -> list[dict]:
    """Prefers well reviewed places in a good spot that don't eat the whole budget.
    With the survey on, the balance follows how they like to spend, and places with
    their must-haves move up."""
    if not options:
        return []
    prefs = prefs or {}
    priciest = max(o["total"] for o in options) or 1
    cheapest = min(o["total"] for o in options)
    w_rating, w_location, w_value = STYLE_WEIGHTS.get(prefs.get("budgetStyle") or "balanced", STYLE_WEIGHTS["balanced"])
    if prefs.get("area") == "central":
        w_location += 0.15
    must = [m for m in prefs.get("mustHaves") or [] if m in AMENITY_WORDS]
    if "family" in (prefs.get("who") or []) and "family rooms" not in must:
        must.append("family rooms")
    wants_step_free = bool(prefs.get("stepFree") or prefs.get("shortWalks"))

    for o in options:
        rating = (o["rating"] or 3.5) / 5
        trust = min(1, (o["reviews"] or 0) / 300)  # a 5.0 from 4 reviews counts for less
        location = (o["location_rating"] or 3.5) / 5
        value = 1 - o["total"] / priciest
        o["score"] = w_rating * rating * (0.6 + 0.4 * trust) + w_location * location + w_value * value
        o["reasons"] = []
        if o["rating"] and o["rating"] >= 4.3 and (o["reviews"] or 0) >= 100:
            o["reasons"].append(f"rated {o['rating']} by {o['reviews']:,} guests")
        if o["location_rating"] and o["location_rating"] >= 4.5:
            o["reasons"].append("great location")
        if o["total"] == cheapest:
            o["reasons"].append("cheapest that fits")
        text = " ".join(o["amenities"]).lower()
        has = [m for m in must if any(word in text for word in AMENITY_WORDS[m])]
        o["score"] += 0.08 * len(has)
        if has:
            o["reasons"].append("has " + ", ".join(has))
        if wants_step_free and "accessible" in text:
            o["score"] += 0.1
            o["reasons"].append("lists accessible rooms")
    ranked = sorted(options, key=lambda o: -o["score"])
    for o in ranked:
        o.pop("score", None)
    return ranked[:limit]


# ---------- flights and hotels together ----------


def search_stay(req: SearchRequest, client_fn, model: str) -> dict:
    check_dates(req)
    with ThreadPoolExecutor(max_workers=2) as pool:
        flights_job = pool.submit(_run_noting_cache, search_flights, req, client_fn, model)
        hotels_job = pool.submit(_run_noting_cache, search_hotels, req)
        (flights, flights_saved), flights_error = _result(flights_job)
        (hotels, hotels_saved), hotels_error = _result(hotels_job)
    _last.reused = bool(flights_saved and hotels_saved)

    if flights_error and hotels_error and flights_error == hotels_error:
        raise SearchError(flights_error)

    flight_options = flights["options"] if flights else []
    hotel_options = hotels["options"] if hotels else []

    # Keep only what fits next to the cheapest of the other half
    cheapest_flight = min((f["price"] for f in flight_options), default=0)
    cheapest_hotel = min((h["total"] for h in hotel_options), default=0)
    flights_fit = [f for f in flight_options if f["price"] + cheapest_hotel <= req.budget]
    hotels_fit = [h for h in hotel_options if h["total"] + cheapest_flight <= req.budget]
    removed = (len(flight_options) - len(flights_fit)) + (len(hotel_options) - len(hotels_fit))

    flights_ranked = rank_flights(flights_fit, 6)
    hotels_ranked = rank_hotels(hotels_fit, req.preferences, 8)

    # Rough money for food, transport and tickets, so the pick doesn't leave nothing for the days
    daily_need = 30 * req.travellers * days(req)
    pick = None
    if flights_ranked or hotels_ranked:
        pairs = [(f, h) for f in (flights_ranked[:3] or [None]) for h in (hotels_ranked[:4] or [None])]
        cost_of = lambda pair: (pair[0]["price"] if pair[0] else 0) + (pair[1]["total"] if pair[1] else 0)
        # the highest ranked pair that still leaves enough for the days, otherwise the cheapest
        roomy = [p for p in pairs if req.budget - cost_of(p) >= daily_need]
        best_flight, best_hotel = roomy[0] if roomy else min(pairs, key=cost_of)
        cost = cost_of((best_flight, best_hotel))
        left = req.budget - cost
        pick = {
            "flight": best_flight,
            "hotel": best_hotel,
            "cost": cost,
            "left": left,
            "tight": left < daily_need,
            "daily_need": daily_need,
        }

    nothing_fits = (flight_options and not flights_fit) or (hotel_options and not hotels_fit)
    return {
        "flights": {
            **(flights or {}),
            "options": flights_ranked,
            "error": flights_error,
        },
        "hotels": {
            **(hotels or {}),
            "options": hotels_ranked,
            "error": hotels_error,
        },
        "pick": pick,
        "removed_over_budget": removed,
        "nothing_fits": bool(nothing_fits),
        "cheapest_seen": {"flight": cheapest_flight or None, "hotel": cheapest_hotel or None},
        "searched_at": int(time.time()),
    }


def _result(job):
    try:
        return job.result(), None
    except SearchError as err:
        return (None, False), str(err)
    except Exception:  # anything unexpected shouldn't take down the other half
        log.exception("Search failed")
        return (None, False), "Something went wrong with this search. Try again."


# ---------- things to do and good to know (web search) ----------

ATTRACTION_SITES = [
    "tripadvisor.co.uk",
    "tripadvisor.com",
    "getyourguide.co.uk",
    "getyourguide.com",
    "viator.com",
    "klook.com",
    "reddit.com",
    "en.wikivoyage.org",
    "lonelyplanet.com",
    "timeout.com",
    "atlasobscura.com",
]

GUIDE_SITES = [
    "gov.uk",
    "en.wikivoyage.org",
    "reddit.com",
    "rome2rio.com",
    "seat61.com",
    "lonelyplanet.com",
    "tripadvisor.co.uk",
    "numbeo.com",
    "timeout.com",
]

THINGS_PROMPT = """You find things to do for a traveller using web search.
Search the allowed sites for the best rated attractions, tours, day trips and experiences
for the place and dates given. Prefer things real travellers rate highly on Tripadvisor,
GetYourGuide, Viator and Reddit.

Rules:
- Stay inside the money they have for activities (given per person). Leave out anything
  that would take more than about a third of it on its own.
- If preferences are given, pick things that match them and say how. "who" can include
  students (mention student discounts), over 60s (senior discounts, not too much walking) and
  family (things children enjoy and family tickets). budgetStyle "save" means cheaper and free
  things first, "treat" means the best rated even if they cost more.
- If preferences are null, pick a sensible mix for a first visit: a couple of big sights,
  something free, one food or local experience and one day trip if the trip is long enough.
- Take their chat notes into account (things they said they want or don't want).
- Every item needs a price. Search GetYourGuide and Viator listings, which show "From £..."
  or "From €..." on the results page, and the official site for museums and sights.
  Put the price you saw in price_text exactly as shown (for example "From €45") and in
  price_gbp converted to pounds per adult. Free things are 0. If you can't find a price,
  leave that thing out and pick another one. Never make a price up.
- book_url must be a page you actually found where it can be booked or read about.

Answer only with JSON, no other text:
{"items": [{"name": "", "kind": "attraction|tour|day trip|food|experience|free",
 "why": "one short sentence on why it suits them", "price_gbp": 0, "price_text": "", "duration": "",
 "area": "", "book_url": "", "rated": "e.g. 4.8 on Tripadvisor from 12,000 reviews, or empty"}],
 "summary": "one sentence"}
Give 10 to 12 items."""

GUIDE_PROMPT = """You write the "good to know" page for a traveller using web search.
Base it on what travellers say on Reddit, Wikivoyage and Tripadvisor, transport info from
rome2rio and Seat61, and the UK government's foreign travel advice on gov.uk for entry rules.

Cover:
- getting_around: the best ways to get around the city and the country (cards, passes,
  apps, taxis, trains between cities), with rough prices in pounds where you find them.
- good_to_know: practical things people wish they'd known (tipping, scams, opening days,
  booking ahead, dress codes, tap water, plugs, customs). Specific to this place.
- money: currency, whether cards are taken, a rough daily cost for a mid-range traveller in pounds.
- typical_weather: what the weather is usually like there in the month of the trip.
- entry: a short summary for British passport holders from gov.uk, and say to check gov.uk before going.
- discounts: specific discounts for students, over 60s and children at this place: name the
  card or pass, the sights that give money off and the ages or prices where you find them
  (for example "Under 12s go free at X; the Y card gives 20% off museums"). Don't write
  general advice like "ask for discounts".

Answer only with JSON, no other text:
{"getting_around": [{"title": "", "text": ""}], "good_to_know": [{"title": "", "text": ""}],
 "money": {"currency": "", "cards": "", "daily_cost": ""}, "typical_weather": "", "entry": "",
 "discounts": {"students": "", "over_60s": "", "children": ""}}
Keep each text to one short sentence. 4 or 5 items in each list."""


def _parse_json(text: str) -> dict:
    text = text.strip()
    if text.startswith("```"):
        text = re.sub(r"^```(json)?|```$", "", text, flags=re.M).strip()
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        match = re.search(r"\{.*\}", text, flags=re.S)
        if match:
            return json.loads(match.group(0))
        raise


def _sources(response) -> list[dict]:
    """Pages the answer is based on. Citations come first; when the answer is plain JSON the
    model doesn't add any, so the pages it opened and the search results it read are used instead."""
    seen, out = set(), []

    def add(url, title=""):
        if isinstance(url, str) and url.startswith("https://") and url not in seen:
            seen.add(url)
            out.append({"title": title or "", "url": url})

    for item in response.output or []:
        for part in getattr(item, "content", None) or []:
            for note in getattr(part, "annotations", None) or []:
                if getattr(note, "type", "") == "url_citation":
                    add(getattr(note, "url", None), getattr(note, "title", ""))
    for item in response.output or []:
        action = getattr(item, "action", None) if getattr(item, "type", "") == "web_search_call" else None
        if action is None:
            continue
        add(getattr(action, "url", None))  # a page it opened
        for source in getattr(action, "sources", None) or []:
            add(getattr(source, "url", None))
    return out[:10]


PRICE_RATES = {"£": 1.0, "€": 0.86, "$": 0.79, "eur": 0.86, "usd": 0.79, "gbp": 1.0}


def read_price(value, text) -> float | None:
    """The model's number if it gave one, otherwise the number in the price text it copied."""
    if isinstance(value, (int, float)) and value > 0:
        return float(value)
    for raw in (text, value):
        if not isinstance(raw, str):
            continue
        lower = raw.lower().strip()
        # "Free" or "Free entry", but not "free cancellation"
        if re.match(r"^(free|no charge)\b(?!\s+cancel)", lower):
            return 0.0
        number = re.search(r"\d[\d,.]*", raw)
        if not number:
            continue
        digits = number.group(0).rstrip(".,")
        if re.fullmatch(r"\d+,\d{2}", digits):  # "12,50" is a decimal comma
            digits = digits.replace(",", ".")
        else:
            digits = digits.replace(",", "")  # "1,250" is a thousands comma
        rate = next((r for sign, r in PRICE_RATES.items() if sign in lower), None)
        if rate is not None:
            try:
                return round(float(digits) * rate, 2)
            except ValueError:
                continue
    # the model said 0 but gave nothing to back it up, so treat it as no price
    return None


def trip_brief(req: SearchRequest, kind: str = "things") -> str:
    per_person_day = req.budget / req.travellers / days(req)
    if kind == "guide":
        return json.dumps({"place": place_name(req), "dates": f"{req.start} to {req.end} ({days(req)} days)", "travellers": req.travellers}, ensure_ascii=False)
    return json.dumps(
        {
            "place": place_name(req),
            "dates": f"{req.start} to {req.end} ({days(req)} days)",
            "travellers": req.travellers,
            "total_budget_gbp": req.budget,
            "activities_money_per_person_gbp": round(req.budget * 0.3 / req.travellers),
            "budget_per_person_per_day_gbp": round(per_person_day),
            "preferences": req.preferences,
            "chat_notes": req.notes or None,
        },
        ensure_ascii=False,
    )


def web_guide(kind: str, req: SearchRequest, client_fn, model: str, effort: str) -> dict:
    prompt, sites = (THINGS_PROMPT, ATTRACTION_SITES) if kind == "things" else (GUIDE_PROMPT, GUIDE_SITES)
    extra = {"reasoning": {"effort": effort}} if effort else {}
    most = MAX_WEB_SEARCHES[kind]
    response = client_fn().with_options(timeout=WEB_TIMEOUT_SECONDS, max_retries=0).responses.create(
        model=model,
        instructions=f"{prompt}\n\nUse at most {most} searches, then write the answer from what you found.",
        input=trip_brief(req, kind),
        max_tool_calls=most,
        include=["web_search_call.action.sources"],
        tools=[
            {
                "type": "web_search",
                "filters": {"allowed_domains": sites},
                # things to do needs to read the listings to find prices
                "search_context_size": "medium" if kind == "things" else "low",
                "user_location": {"type": "approximate", "country": "GB"},
            }
        ],
        **extra,
    )
    try:
        data = _parse_json(response.output_text or "")
    except (json.JSONDecodeError, ValueError):
        log.warning("Couldn't read the %s answer: %s", kind, (response.output_text or "")[:300])
        raise SearchError("The search came back in a form I couldn't read. Try again.")

    if kind == "things":
        items = []
        limit = req.budget * 0.3 / req.travellers
        for it in data.get("items") or []:
            if not isinstance(it, dict) or not it.get("name"):
                continue
            price = read_price(it.get("price_gbp"), it.get("price_text"))
            if price is None and it.get("price_gbp") == 0 and str(it.get("kind", "")).lower() == "free":
                price = 0.0
            if price is None:
                continue  # no price found, so it isn't shown
            if price > limit:
                continue  # over budget, whatever the model thought
            items.append(
                {
                    "name": str(it["name"])[:120],
                    "kind": str(it.get("kind") or "")[:30],
                    "why": str(it.get("why") or "")[:300],
                    "price": price,
                    "duration": str(it.get("duration") or "")[:40],
                    "area": str(it.get("area") or "")[:60],
                    "rated": str(it.get("rated") or "")[:100],
                    "url": safe_url(it.get("book_url")),
                }
            )
        data = {"items": items[:10], "summary": str(data.get("summary") or "")[:300]}

    sources = _sources(response)
    if kind == "things":
        # each idea's own page first, so the list matches what's on screen
        own = [{"title": "", "url": it["url"]} for it in data["items"] if it.get("url")]
        known = {o["url"] for o in own}
        sources = (own + [x for x in sources if x["url"] not in known])[:12]
    data["sources"] = sources
    data["searched_at"] = int(time.time())
    return data
