"""Backend for Waymark.

It keeps the AI key out of the browser and runs the chat. The browser sends the
message, the recent chat history and the current state of the trip. The model
answers in text and can call tools to change the plan. I check every tool call
here against the trip before passing it back, so the model can't add a place that
isn't in the list or edit a day that doesn't exist. The browser then applies the
checked changes and redraws the plan.

The search endpoints for the results tabs (flights and hotels, things to do, good to know)
are in search.py.

Run it from this folder with:
    uvicorn main:app --reload --port 8000
"""

import copy
import csv
import json
import logging
import os
import statistics
import time
from datetime import datetime, timezone
from pathlib import Path

import openai
from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

load_dotenv()

import search  # noqa: E402  (reads the .env values loaded above)

MODEL = os.getenv("MODEL", "gpt-6.3-astra")
EFFORT = os.getenv("REASONING_EFFORT", "")  # optional: none, low, medium, high
SEARCH_MODEL = os.getenv("SEARCH_MODEL") or MODEL
# the chat can look things up on the web; set CHAT_WEB_SEARCH=off to stop it
CHAT_WEB_SEARCH = os.getenv("CHAT_WEB_SEARCH", "on").lower() != "off"
MAX_TOOL_ROUNDS = 6

logging.basicConfig(level=logging.INFO)
# httpx logs full request addresses, and the SerpApi one has my key in it
logging.getLogger("httpx").setLevel(logging.WARNING)
log = logging.getLogger("waymark")

_client = None


def get_client() -> openai.OpenAI:
    """Created on first use, so the server still starts without a key."""
    global _client
    if _client is None:
        if not os.getenv("OPENAI_API_KEY"):
            raise HTTPException(status_code=500, detail="No AI key found. Add OPENAI_API_KEY to backend/.env and restart the server.")
        _client = openai.OpenAI()  # reads OPENAI_API_KEY
    return _client


app = FastAPI(title="Waymark API")

# Only my local front end can call this
app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://localhost:5500",
        "http://127.0.0.1:5500",
        "http://localhost:8123",
        "http://127.0.0.1:8123",
    ],
    allow_methods=["POST", "GET"],
    allow_headers=["Content-Type", "X-Study-Mode"],
    expose_headers=["X-Cache"],
)

# ---------- response times (study objective 2) ----------
# Every API call is timed and added to logs/timings.csv: when, which endpoint, the study
# version (survey or trip details only), whether the answer came from the cache, the status
# and how long it took. No trip details or messages are stored. Cached answers are logged
# but left out of the summary, because they'd make the searches look faster than they are.

TIMINGS = Path(__file__).parent / "logs" / "timings.csv"


@app.middleware("http")
async def time_requests(request: Request, call_next):
    if not request.url.path.startswith("/api/") or request.method != "POST":
        return await call_next(request)
    started = time.perf_counter()
    response = await call_next(request)
    ms = round((time.perf_counter() - started) * 1000)
    mode = request.headers.get("X-Study-Mode", "")
    mode = mode if mode in ("survey", "survey-skipped", "survey-pending", "trip-only") else "unknown"
    cached = {"hit": "yes", "reused": "reused"}.get(response.headers.get("X-Cache"), "no")
    try:
        TIMINGS.parent.mkdir(exist_ok=True)
        new = not TIMINGS.exists()
        with TIMINGS.open("a", newline="") as f:
            writer = csv.writer(f)
            if new:
                writer.writerow(["time_utc", "endpoint", "mode", "cached", "status", "ms"])
            writer.writerow([datetime.now(timezone.utc).isoformat(timespec="seconds"), request.url.path, mode, cached, response.status_code, ms])
    except OSError as err:
        log.warning("Couldn't write the timing log: %s", err)
    return response


@app.get("/api/timings")
def timings():
    """Median and slowest response time per endpoint and study version, from logs/timings.csv."""
    if not TIMINGS.exists():
        return {"rows": 0, "summary": []}
    groups: dict[tuple, list[int]] = {}
    with TIMINGS.open() as f:
        for row in csv.DictReader(f):
            if row["status"] == "200" and row.get("cached") == "no":
                groups.setdefault((row["endpoint"], row["mode"]), []).append(int(row["ms"]))
    summary = [
        {"endpoint": e, "mode": m, "count": len(v), "median_ms": round(statistics.median(v)), "slowest_ms": max(v)}
        for (e, m), v in sorted(groups.items())
    ]
    return {"rows": sum(len(v) for v in groups.values()), "summary": summary}


class ChatTurn(BaseModel):
    role: str
    text: str


class ChatRequest(BaseModel):
    stage: str = Field(pattern="^(intake|workspace)$")
    message: str = Field(min_length=1, max_length=2000)
    history: list[ChatTurn] = []
    context: dict = {}


# ---------- prompts ----------

INTAKE_PROMPT = """You are the trip planning assistant on Waymark, a travel planning website.
On this page you help the traveller describe their trip so the website can fill in the trip form.
You can also answer any travel question they have, like where to go in May or how long to spend
somewhere. Use web search for anything that changes (prices, rules, events) and say which site
it came from in a few words.

The form needs: where they are flying from (default London), destination (a city or town anywhere
in the world), first day, last day, number of travellers and a total budget in pounds.

Whenever the traveller gives you any of these, call set_trip_details with what you know,
using ISO dates (YYYY-MM-DD). Work out dates from what they say, using today's date from the
context. If they give a length but no start date, don't guess a start date: ask for it.
Then reply in one to three short sentences: confirm what you set and ask for anything that is
still missing. Once everything is there, tell them to check the form and press the button
to continue. Don't plan the itinerary here; that happens on the next page.

Keep a friendly, plain tone. No lists, no emoji."""

WORKSPACE_PROMPT = """You are the trip planning assistant on Waymark, a travel planning website.
The traveller is looking at their itinerary and you can change it with tools.

The context gives you the trip, the day they have open, each day's stops with place ids,
times and costs, the candidate places that are not in the plan yet, and (if the search has run)
the flights, hotels and things to do shown on the results tabs.

You can also answer any travel question about the trip or the place: getting around, food,
what to pack, whether a hotel is in a good area, and so on. Use web search for facts that change
(prices, opening times, entry rules, strikes, events) and say which site it came from in a few words.
Prefer sites like Tripadvisor, Booking.com, Skyscanner, Expedia, Reddit, Wikivoyage and gov.uk.
Never suggest anything over their budget.

If they have a problem with a booking (a refund, a cancellation, a price that changed at checkout),
say plainly that Waymark doesn't sell anything so it can't sort it out, tell them who to contact
(the site they booked on, or the airline or hotel), and offer a short message they can copy and send.

Rules:
- Only use place ids from the context when changing the plan. Never invent a place id. If they
  want something added that isn't in the candidate list, say you can't add it to the plan yet,
  but you can still tell them about it.
- Unless they name a day, changes apply to the day they have open.
- Days are numbered from 1, as the traveller sees them.
- Keep within their budget where you can and mention it if a change pushes them over.
- If preferences are given, use them when choosing places. If no preferences are given,
  base suggestions on the trip details only and don't ask about their interests.
- Prices of null mean the price is unknown. Say so rather than guessing.
- Don't make claims about accessibility, safety or opening times that aren't in the context.

After any tool calls, reply in one to three short sentences saying what you changed and why.
If you only answer a question, keep it short. Plain tone, no lists, no emoji."""

# ---------- tools ----------

INTAKE_TOOLS = [
    {
        "name": "set_trip_details",
        "description": "Fill in the trip form. Only include the fields you know.",
        "input_schema": {
            "type": "object",
            "properties": {
                "origin": {"type": "string", "description": "Where they are flying from, a city or town"},
                "destination": {"type": "string", "description": "City or town, with country if known"},
                "start": {"type": "string", "description": "First day, YYYY-MM-DD"},
                "end": {"type": "string", "description": "Last day, YYYY-MM-DD"},
                "travellers": {"type": "integer", "minimum": 1},
                "budget": {"type": "integer", "minimum": 1, "description": "Total budget in pounds"},
            },
            "additionalProperties": False,
        },
    }
]

WORKSPACE_TOOLS = [
    {
        "name": "remove_stop",
        "description": "Remove a place from a day.",
        "input_schema": {
            "type": "object",
            "properties": {"day": {"type": "integer"}, "place_id": {"type": "string"}},
            "required": ["day", "place_id"],
            "additionalProperties": False,
        },
    },
    {
        "name": "add_stop",
        "description": "Add a candidate place to the end of a day.",
        "input_schema": {
            "type": "object",
            "properties": {"day": {"type": "integer"}, "place_id": {"type": "string"}},
            "required": ["day", "place_id"],
            "additionalProperties": False,
        },
    },
    {
        "name": "swap_stop",
        "description": "Replace a place in a day with a candidate place, keeping its position.",
        "input_schema": {
            "type": "object",
            "properties": {
                "day": {"type": "integer"},
                "old_place_id": {"type": "string"},
                "new_place_id": {"type": "string"},
            },
            "required": ["day", "old_place_id", "new_place_id"],
            "additionalProperties": False,
        },
    },
    {
        "name": "move_stop",
        "description": "Move a place from one day to the end of another day.",
        "input_schema": {
            "type": "object",
            "properties": {
                "from_day": {"type": "integer"},
                "to_day": {"type": "integer"},
                "place_id": {"type": "string"},
            },
            "required": ["from_day", "to_day", "place_id"],
            "additionalProperties": False,
        },
    },
]


def as_functions(tools: list[dict]) -> list[dict]:
    """Tool definitions in the shape the Responses API wants."""
    return [
        {"type": "function", "name": t["name"], "description": t["description"], "parameters": t["input_schema"], "strict": False}
        for t in tools
    ]


WEB_SEARCH_TOOL = {"type": "web_search", "search_context_size": "low", "user_location": {"type": "approximate", "country": "GB"}}


# ---------- checking tool calls ----------


class PlanChecker:
    """Applies tool calls to a copy of the plan and rejects anything invalid."""

    def __init__(self, context: dict):
        self.days = copy.deepcopy([d.get("stops", []) for d in context.get("days", [])])
        self.days = [[s["id"] for s in day if "id" in s] for day in self.days]
        self.known = {c["id"] for c in context.get("candidates", []) if "id" in c}
        for day in self.days:
            self.known.update(day)
        self.actions = []

    def _day(self, number) -> int:
        if not isinstance(number, int) or not 1 <= number <= len(self.days):
            raise ValueError(f"Day {number} doesn't exist. The trip has {len(self.days)} days.")
        return number - 1

    def _in_plan(self, place_id) -> bool:
        return any(place_id in day for day in self.days)

    def apply(self, name: str, args: dict) -> str:
        if name == "remove_stop":
            d = self._day(args.get("day"))
            pid = args.get("place_id")
            if pid not in self.days[d]:
                raise ValueError(f"{pid} is not on day {d + 1}.")
            self.days[d].remove(pid)
            self.actions.append({"type": "remove", "day": d, "placeId": pid})
            return f"Removed {pid} from day {d + 1}."

        if name == "add_stop":
            d = self._day(args.get("day"))
            pid = args.get("place_id")
            if pid not in self.known:
                raise ValueError(f"{pid} is not a known place id.")
            if self._in_plan(pid):
                raise ValueError(f"{pid} is already in the plan.")
            self.days[d].append(pid)
            self.actions.append({"type": "add", "day": d, "placeId": pid})
            return f"Added {pid} to day {d + 1}."

        if name == "swap_stop":
            d = self._day(args.get("day"))
            old, new = args.get("old_place_id"), args.get("new_place_id")
            if old not in self.days[d]:
                raise ValueError(f"{old} is not on day {d + 1}.")
            if new not in self.known:
                raise ValueError(f"{new} is not a known place id.")
            if self._in_plan(new):
                raise ValueError(f"{new} is already in the plan.")
            self.days[d][self.days[d].index(old)] = new
            self.actions.append({"type": "swap", "day": d, "placeId": old, "newPlaceId": new})
            return f"Swapped {old} for {new} on day {d + 1}."

        if name == "move_stop":
            f = self._day(args.get("from_day"))
            t = self._day(args.get("to_day"))
            pid = args.get("place_id")
            if pid not in self.days[f]:
                raise ValueError(f"{pid} is not on day {f + 1}.")
            self.days[f].remove(pid)
            self.days[t].append(pid)
            self.actions.append({"type": "move", "day": f, "toDay": t, "placeId": pid})
            return f"Moved {pid} from day {f + 1} to day {t + 1}."

        raise ValueError(f"Unknown tool {name}.")


TRIP_FIELDS = {"origin", "destination", "start", "end", "travellers", "budget"}


def check_trip_details(args: dict) -> dict:
    out = {k: v for k, v in args.items() if k in TRIP_FIELDS and v not in (None, "")}
    for key in ("start", "end"):
        if key in out and not (isinstance(out[key], str) and len(out[key]) == 10 and out[key][4] == "-"):
            raise ValueError(f"{key} must be a date like 2027-04-03.")
    if "start" in out and "end" in out and out["end"] < out["start"]:
        raise ValueError("The last day is before the first day.")
    return out


# ---------- the chat endpoint ----------


def build_input(req: ChatRequest) -> list[dict]:
    items: list[dict] = []
    for turn in req.history[-12:]:
        if turn.text.strip():
            items.append({"role": "assistant" if turn.role == "bot" else "user", "content": turn.text})
    items.append({"role": "user", "content": "Current trip state:\n" + json.dumps(req.context, ensure_ascii=False)})
    items.append({"role": "user", "content": req.message})
    return items


def explain_ai_error(err: Exception) -> HTTPException:
    if isinstance(err, openai.AuthenticationError):
        return HTTPException(status_code=500, detail="The OpenAI key is wrong or has been revoked. Check backend/.env.")
    if isinstance(err, openai.RateLimitError):
        return HTTPException(status_code=503, detail="The AI service is busy or your OpenAI credit has run out. Try again later.")
    if isinstance(err, openai.APIStatusError):
        log.error("AI error %s: %s", err.status_code, err.message)
        return HTTPException(status_code=502, detail="The AI service returned an error. Try again.")
    return HTTPException(status_code=503, detail="Couldn't reach the AI service. Check your internet connection.")


@app.get("/api/health")
def health():
    return {"ok": True, "model": MODEL, "search_key": bool(os.getenv("SERPAPI_KEY"))}


def run_chat(req: ChatRequest, web: bool) -> dict:
    intake = req.stage == "intake"
    tools = as_functions(INTAKE_TOOLS if intake else WORKSPACE_TOOLS)
    if web:
        tools.append(WEB_SEARCH_TOOL)
    checker = None if intake else PlanChecker(req.context)
    trip_details: dict = {}
    extra = {"reasoning": {"effort": EFFORT}} if EFFORT else {}
    client = get_client()

    response = client.responses.create(
        model=MODEL,
        instructions=INTAKE_PROMPT if intake else WORKSPACE_PROMPT,
        input=build_input(req),
        tools=tools,
        **extra,
    )
    for _ in range(MAX_TOOL_ROUNDS):
        calls = [item for item in response.output if item.type == "function_call"]
        if not calls:
            return {
                "reply": (response.output_text or "").strip() or "Done.",
                "actions": checker.actions if checker else [],
                "trip": trip_details or None,
            }

        outputs = []
        for call in calls:
            try:
                args = json.loads(call.arguments or "{}")
                if intake:
                    trip_details.update(check_trip_details(args))
                    result = "Form updated: " + json.dumps(trip_details)
                else:
                    result = checker.apply(call.name, args)
            except (ValueError, json.JSONDecodeError) as err:
                log.info("Rejected %s %s: %s", call.name, call.arguments, err)
                result = f"Not done: {err}"
            outputs.append({"type": "function_call_output", "call_id": call.call_id, "output": result})

        response = client.responses.create(
            model=MODEL,
            instructions=INTAKE_PROMPT if intake else WORKSPACE_PROMPT,
            previous_response_id=response.id,
            input=outputs,
            tools=tools,
            **extra,
        )

    return {
        "reply": "I made some changes but ran out of steps. Check the plan and ask again if something is missing.",
        "actions": checker.actions if checker else [],
        "trip": trip_details or None,
    }


@app.post("/api/chat")
def chat(req: ChatRequest):
    try:
        try:
            return run_chat(req, web=CHAT_WEB_SEARCH)
        except openai.BadRequestError as err:
            if not CHAT_WEB_SEARCH:
                raise
            # some smaller models don't take web search with tools, so try once without it
            log.warning("Chat with web search failed (%s), trying without it", err.message)
            return run_chat(req, web=False)
    except openai.OpenAIError as err:
        raise explain_ai_error(err)


# ---------- the results tabs ----------


def _search(make):
    try:
        data = make()
        return JSONResponse(data, headers={"X-Cache": search.cache_state()})
    except search.SearchError as err:
        raise HTTPException(status_code=422, detail=str(err))
    except openai.OpenAIError as err:
        raise explain_ai_error(err)


@app.post("/api/search/stay")
def search_stay(req: search.SearchRequest):
    """Flights and hotels, within budget."""
    return _search(lambda: search.cached(search.cache_key("stay", req), req.refresh, lambda: search.search_stay(req, get_client, SEARCH_MODEL)))


@app.post("/api/search/things")
def search_things(req: search.SearchRequest):
    """Attractions, tours and day trips."""
    return _search(lambda: search.cached(search.cache_key("things", req), req.refresh, lambda: search.web_guide("things", req, get_client, SEARCH_MODEL, EFFORT)))


@app.post("/api/search/guide")
def search_guide(req: search.SearchRequest):
    """Getting around, money, weather and tips."""
    return _search(lambda: search.cached(search.cache_key("guide", req), req.refresh, lambda: search.web_guide("guide", req, get_client, SEARCH_MODEL, EFFORT)))
