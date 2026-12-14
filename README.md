# Waymark

Front end for my final year project: a personalised travel planner with a preference survey and an editable itinerary workspace. Waymark is a working name.

## Running it

The JavaScript uses ES modules, so the pages need to be served rather than opened straight from the folder. From the project folder:

```
python -m http.server 5500
```

Then open http://localhost:5500/home.html. The Live Server extension in VS Code works too.

## Running the backend (AI chat and search)

The chats and the results tabs talk to a small FastAPI server in `backend/`, which holds the API keys so they never reach the browser. Without it running, the chats fall back to simple rules and the results tabs say the server is needed.

1. Create an API key at https://platform.openai.com/api-keys (the account needs some credit).
2. Create a free SerpApi account at https://serpapi.com and copy the key from the dashboard. The free plan gives 250 searches a month, and each new trip uses 2 (one for flights, one for hotels).
3. Copy `backend/.env.example` to `backend/.env` and paste the keys after `OPENAI_API_KEY=` and `SERPAPI_KEY=`. `.env` is in `.gitignore`, so it won't be committed.
4. In a terminal with Python (on my PC that's Anaconda's `python.exe`):

```
cd backend
python -m pip install -r requirements.txt
python -m uvicorn main:app --reload --port 8000
```

5. Start the front end on port 5500 (Live Server or `python -m http.server 5500`) in a second terminal. The backend only accepts requests from that port. http://localhost:8000/api/health should show `{"ok": true}`.

How it works: the browser sends the message, the last few chat turns and the current trip (days, stops, costs and the places not yet in the plan). The model replies and can call functions to fill in the trip form (home page) or to add, remove, swap and move stops (workspace). The server checks every function call against the trip before anything changes, and the browser checks again before applying it, so the AI can't add places that aren't in the list or edit days that don't exist. Survey answers are only sent when the survey is switched on, so the two study versions use the same model with and without preferences.

The model is set in `backend/.env` (`MODEL`, default `gpt-6.3-astra`). `REASONING_EFFORT` is optional. The chat can also search the web, so it can answer general travel questions (getting around, what's on, entry rules). `CHAT_WEB_SEARCH=off` turns that off.

## Results tabs

When the workspace opens it starts three searches at the same time, and each tab fills in when its answer comes back:

- **Flights and hotels** uses SerpApi to get Google Flights and Google Hotels results in pounds. Google already compares Booking.com, Expedia, Trip.com and the airlines, which is the closest I can get to searching those sites, because Skyscanner and Booking.com don't give API access to students and scraping them is against their terms. Anything that can't fit in the budget next to the cheapest option for the other half is removed in code. The "best fit" pairs a flight and a hotel and checks there is still about £30 per person per day left for food, transport and tickets. Every result also links to Skyscanner, Expedia and Booking.com with the dates and travellers filled in. Airport codes for common cities are in `search.py`; for any other city a short AI call looks them up.
- **Things to do** and **Good to know** use the OpenAI web search tool, limited to sites where travellers review things (Tripadvisor, GetYourGuide, Viator, Reddit, Wikivoyage, gov.uk, Seat61 and a few others). Activities priced over about a third of the activities budget are removed in code. The weather on Good to know comes from the Open-Meteo forecast, with the usual weather for the month when the forecast isn't out yet.

Preferences are only sent when the survey is on, and the last few chat messages are sent as notes, so what the traveller says in chat is taken into account. Things to do only shows activities with a price; anything the search couldn't price is left out.

To make it quicker, flights, hotels and good to know start as soon as the trip form is sent, while the traveller is still on the survey (things to do starts then too if the survey is off). The server keeps SerpApi answers for 6 hours and re-ranks them when the survey answers change, so editing preferences doesn't use another search. If the workspace asks for a search that's still running, it waits for that one instead of starting a second. Results are also saved with the trip, so reopening it doesn't search again. "Search again" runs the open tab again with fresh prices.

## Response times

Every call to the backend is timed and added to `backend/logs/timings.csv` (gitignored): the time, the endpoint, the study version (`survey`, `survey-skipped` or `trip-only`, sent by the browser), whether the answer came from the cache, the status and the milliseconds. No trip details or messages are saved. The cached column is `yes` when the whole answer was saved, `reused` when flights and hotels were only re-ranked from saved Google results (for example after changing the survey) and `no` for a real search. http://localhost:8000/api/timings gives the median and slowest time for each endpoint and version from the `no` rows only, so saved answers don't make the searches look faster than they are. Good to know doesn't use the survey, so with the survey on it starts from the home page and is logged as `survey-pending`. It's the same for both versions, so I should compare them on the other endpoints. The tests write to a temporary file, never the real log.

## Tests

The backend tests use fake OpenAI and SerpApi answers, so they don't use any credit:

```
cd backend
python -m pytest tests
```

They check that nothing over budget gets through, that survey answers change the search, that searches are reused, that prices like "From €12,50" are read properly, that activities without a price are dropped, and that the chat can't make changes to days or places that don't exist.

## Pages

- `home.html` is where a traveller enters the trip details as one sentence (destination, dates, travellers, budget), or types them to the chat beside it. The destination box searches any city in the world, and trips can be any length. The "Use my preferences" switch decides whether they go through the survey or straight to the plan. This is the switch I need for comparing the two versions in objectives 3 and 4.
- `survey.html` is the preference survey. Every question is optional and has a short line explaining why I ask it. It asks who's going (students, over 60s, children), how they like to spend, interests, pace, where they want to stay (type, must-haves, area), flight preferences and diet. I picked the options from what travellers filter by most on booking sites (type of place, breakfast, review score, free cancellation, location) and from what they say is missing, mainly surprise fees and filters for families. That's why "Add a cabin bag to the price" is there: the flight prices then include the bag. Access and faith questions are in the HTML but hidden by `showSensitiveQuestions` in `js/config.js` until I have approval to collect them.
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
js/results.js        the flights and hotels, things to do and good to know tabs
js/home.js           trip form and saved trips list
js/survey.js         survey form
js/workspace.js      draws the workspace and handles edits
backend/main.py      FastAPI server: AI chat, tools and the checks on tool calls
backend/search.py    flights and hotels (SerpApi), things to do and tips (web search), budget filtering
backend/.env.example copy to .env and add the OpenAI and SerpApi keys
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
2. Response times are logged now (see below). I still need to collect them from real participants.
3. Check the place data and add the dates it was checked.
4. Tests for the planner in the browser (budget, opening hours, edits landing on the right day). The backend has tests now.
