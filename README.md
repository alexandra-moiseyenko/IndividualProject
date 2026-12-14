# Waymark

Front end for my final year project: a personalised travel planner with a preference survey and an editable itinerary workspace. Waymark is a working name.

## Running it

The JavaScript uses ES modules, so the pages need to be served rather than opened straight from the folder. From the project folder:

```
python -m http.server 5500
```

Then open http://localhost:5500/home.html. The Live Server extension in VS Code works too.

## Running the backend (AI chat)

The chat on both pages talks to a small FastAPI server in `backend/`, which holds the AI key so it never reaches the browser. Without it running, the chats fall back to simple rules.

1. Get a Claude API key from https://console.anthropic.com (Settings, API keys). Alternatively, if you have the `ant` CLI, `ant auth login` signs in without a key.
2. Copy `backend/.env.example` to `backend/.env` and paste the key after `ANTHROPIC_API_KEY=`. `.env` is in `.gitignore`, so it won't be committed.
3. In Anaconda Prompt (or any terminal with Python):

```
cd path\to\IndividualProject\backend
pip install -r requirements.txt
uvicorn main:app --reload --port 8000
```

4. Start the front end as above in a second terminal. http://localhost:8000/api/health should show `{"ok": true}`.

How it works: the browser sends the message, the last few chat turns and the current trip (days, stops, costs and the places not yet in the plan). The model replies and can call tools to fill in the trip form (home page) or to add, remove, swap and move stops (workspace). The server checks every tool call against the trip before anything changes, and the browser checks again before applying it, so the AI can't add places that aren't in the list or edit days that don't exist. Survey answers are only sent when the survey is switched on, so the two study versions use the same model with and without preferences.

The model is set in `backend/.env` (`MODEL`, default `claude-opus-5-5`) along with how much it thinks (`EFFORT`, default `low` to keep replies quick). Server-side fallbacks are switched on, so if the model declines a request it is retried on another model automatically.

## Pages

- `home.html` is where a traveller enters the trip details as one sentence (destination, dates, travellers, budget), or types them to the chat beside it. The destination box searches any city in the world, and trips can be any length. The "Use my preferences" switch decides whether they go through the survey or straight to the plan. This is the switch I need for comparing the two versions in objectives 3 and 4.
- `survey.html` is the preference survey. Every question is optional and has a short line explaining why I ask it. Access and faith questions are in the HTML but hidden by `showSensitiveQuestions` in `js/config.js` until I have approval to collect them.
- `workspace.html` has the day-by-day itinerary, map, weather, budget and side chat. Stops can be moved, swapped, removed or added, and the timings, route and costs are recalculated after every change.

## Files

```
css/style.css        all the styles, colours and fonts are set at the top
js/config.js         settings I expect to change (API address, planning rules, budget tolerance)
js/data/places.js    sample places for Lisbon, Barcelona and Rome, plus searched cities saved in localStorage
js/data/world.js     city search (Open-Meteo geocoding) and places from OpenStreetMap (Overpass)
js/intro-chat.js     the home page chat that fills in the trip sentence
js/planner.js        ranking, building a plan, timings, costs and the rule check
js/store.js          saves guest trips in localStorage
js/api.js            Open-Meteo forecast and the call to my FastAPI server
js/chat.js           side chat, with simple local commands when the server is offline
js/home.js           trip form and saved trips list
js/survey.js         survey form
js/workspace.js      draws the workspace and handles edits
backend/main.py      FastAPI server: AI chat, tools and the checks on tool calls
backend/.env.example copy to .env and add the API key
```

## What is real and what is a placeholder

- Lisbon, Barcelona and Rome use my sample data. The places are real but the prices, durations and opening hours are my estimates and haven't been checked.
- Any other city is found with the Open-Meteo geocoding API, and its places come from OpenStreetMap through the Overpass API. Neither needs a key. OpenStreetMap rarely has prices, so most of these show as "Price unknown", and opening hours aren't used yet. A price of `null` shows as "Price unknown" on purpose, so I can test how the page handles missing data.
- Travel times are straight-line estimates. Google Routes will replace `travelLeg()` in `planner.js`.
- Weather comes from Open-Meteo, which needs no key. It only covers about 16 days ahead, so later trips show "Forecast not out yet".
- The map uses Leaflet and OpenStreetMap tiles. If they fail to load the itinerary still works.
- Both chats post to `http://localhost:8000/api/chat`. When the server isn't running, the home page chat reads trip details out of a message with simple rules (place, dates, number of days, travellers, budget), and the workspace chat falls back to a few commands: "remove castle", "swap the market for something free", "add Trevi", "move Pantheon to day 2", "what's free".

## Next steps

1. Move the planner rules to the server so both study versions use exactly the same logic.
2. Log response times for each chat request (objective 2).
3. Check the place data and add the dates it was checked.
4. Tests for the planner and the backend tool checks (budget, opening hours, edits landing on the right day).
