# Waymark

Front end for my final year project: a personalised travel planner with a preference survey and an editable itinerary workspace. Waymark is a working name.

## Running it

The JavaScript uses ES modules, so the pages need to be served rather than opened straight from the folder. From the project folder:

```
python -m http.server 5500
```

Then open http://localhost:5500/home.html. The Live Server extension in VS Code works too.

## Pages

- `home.html` is where a traveller enters the trip details as one sentence (destination, dates, travellers, budget). The "Use my preferences" switch decides whether they go through the survey or straight to the plan. This is the switch I need for comparing the two versions in objectives 3 and 4.
- `survey.html` is the preference survey. Every question is optional and has a short line explaining why I ask it. Access and faith questions are in the HTML but hidden by `showSensitiveQuestions` in `js/config.js` until I have approval to collect them.
- `workspace.html` has the day-by-day itinerary, map, weather, budget and side chat. Stops can be moved, swapped, removed or added, and the timings, route and costs are recalculated after every change.

## Files

```
css/style.css        all the styles, colours and fonts are set at the top
js/config.js         settings I expect to change (API address, planning rules, budget tolerance)
js/data/places.js    sample places for Lisbon, Barcelona and Rome
js/planner.js        ranking, building a plan, timings, costs and the rule check
js/store.js          saves guest trips in localStorage
js/api.js            Open-Meteo forecast and the call to my FastAPI server
js/chat.js           side chat, with simple local commands when the server is offline
js/home.js           trip form and saved trips list
js/survey.js         survey form
js/workspace.js      draws the workspace and handles edits
```

## What is real and what is a placeholder

- Place data is sample data. The places are real but the prices, durations and opening hours are my estimates and haven't been checked. A price of `null` shows as "Price unknown" on purpose, so I can test how the page handles missing data.
- Travel times are straight-line estimates. Google Routes will replace `travelLeg()` in `planner.js`.
- Weather comes from Open-Meteo, which needs no key. It only covers about 16 days ahead, so later trips show "Forecast not out yet".
- The map uses Leaflet and OpenStreetMap tiles. If they fail to load the itinerary still works.
- The chat posts to `http://localhost:8000/api/chat`. Until the server exists it falls back to a few commands: "remove castle", "swap the market for something free", "add Trevi", "move Pantheon to day 2", "what's free".

## Next steps

1. FastAPI server with a `/api/chat` endpoint that keeps the AI key out of the browser.
2. Move the planner rules to the server so both study versions use exactly the same logic.
3. Check the place data and add the dates it was checked.
4. Tests for the planner (budget, opening hours, edits landing on the right day).
