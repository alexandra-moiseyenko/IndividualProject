// Preference survey. Saves answers onto the current trip, builds the first plan
// and opens the workspace. Also used to edit answers later (?edit=1).
//
// The options come from what travellers filter by most on booking sites (type of place,
// breakfast, free cancellation, review score, location) and from what they say is missing,
// mainly surprise fees and filters for families. Every question is optional.

import { CONFIG } from "./config.js";
import { getDestination } from "./data/places.js";
import { getTrip, saveTrip, getCurrentTripId } from "./store.js";
import { buildPlan } from "./planner.js";
import { startSearchesEarly } from "./results.js";

// [value, label] pairs. "multi" questions are checkboxes, the rest pick one.
const QUESTIONS = {
  who: { box: "who-chips", multi: true, options: [["student", "Students"], ["senior", "Over 60s"], ["family", "Travelling with children"]] },
  budgetStyle: { box: "style-chips", options: [["save", "Save where I can"], ["balanced", "Good value"], ["treat", "Treat myself"]], start: "balanced" },
  interests: {
    box: "interest-chips",
    multi: true,
    options: ["history", "architecture", "art", "food", "views", "outdoors", "beach", "nightlife", "music", "shopping", "photography", "relaxing"]
      .map((v) => [v, v[0].toUpperCase() + v.slice(1)])
      .concat([["family", "Family friendly"]]),
  },
  pace: { box: "pace-chips", options: [["relaxed", "Relaxed, about 3 stops a day"], ["balanced", "Balanced, about 4"], ["packed", "Packed"]], start: "balanced" },
  stayTypes: { box: "stay-chips", multi: true, options: [["hotel", "Hotel"], ["apartment", "Apartment"], ["hostel", "Hostel"]] },
  mustHaves: {
    box: "musthave-chips",
    multi: true,
    options: [
      ["breakfast", "Breakfast included"],
      ["free cancellation", "Free cancellation"],
      ["wifi", "Free wifi"],
      ["air conditioning", "Air conditioning"],
      ["pool", "Pool"],
      ["kitchen", "Kitchen"],
      ["parking", "Parking"],
      ["family rooms", "Family rooms"],
      ["rated 8+", "Rated 4 stars or more by guests"],
    ],
  },
  area: { box: "area-chips", options: [["central", "Central, walk to the sights"], ["quiet", "Somewhere quiet"], ["any", "Don't mind"]], start: "any" },
  flights: { box: "flight-chips", multi: true, options: [["direct", "Direct flights only"], ["daytime", "No very early or late flights"], ["cabin bag", "Add a cabin bag to the price"]] },
  diet: { box: "diet-chips", multi: true, options: [["vegetarian", "Vegetarian"], ["vegan", "Vegan"], ["halal", "Halal"]] },
};

const trip = getTrip(getCurrentTripId());
const editing = new URLSearchParams(location.search).has("edit");

if (!trip) {
  // Nothing to attach answers to, so start again
  window.location.replace("home.html");
  throw new Error("No current trip");
}

for (const [name, q] of Object.entries(QUESTIONS)) {
  const box = document.getElementById(q.box);
  for (const [value, text] of q.options) {
    const label = document.createElement("label");
    label.className = "chip";
    const input = document.createElement("input");
    input.type = q.multi ? "checkbox" : "radio";
    input.name = name;
    input.value = value;
    input.checked = value === q.start;
    const span = document.createElement("span");
    span.textContent = text;
    label.append(input, span);
    box.append(label);
  }
}

if (!CONFIG.showSensitiveQuestions) {
  document.querySelectorAll("[data-sensitive]").forEach((el) => el.remove());
  document.getElementById("sensitive-note").hidden = false;
}

const form = document.getElementById("survey-form");
const dest = getDestination(trip.destination);
document.getElementById("survey-trip").textContent =
  `Your answers shape the places, hotels and flights I pick for ${dest.name}. Everything is optional and you can change it later.`;

// Put back earlier answers when editing
if (trip.prefs) {
  const p = trip.prefs;
  for (const [name, q] of Object.entries(QUESTIONS)) {
    const saved = p[name];
    if (saved === undefined) continue;
    form.querySelectorAll(`[name="${name}"]`).forEach((el) => {
      el.checked = q.multi ? saved.includes(el.value) : saved === el.value;
    });
  }
  for (const name of ["stepFree", "shortWalks", "faithPlaces"]) {
    const el = form.elements[name];
    if (el) el.checked = Boolean(p[name]);
  }
}

// Skipping saves no answers at all, so the plan and searches use the trip details only
const skip = document.getElementById("skip-survey");
if (editing) skip.parentElement.hidden = true;
skip.addEventListener("click", () => {
  trip.prefs = null;
  trip.skippedSurvey = true;
  trip.plans = [buildPlan(trip)];
  trip.activePlan = 0;
  saveTrip(trip);
  startSearchesEarly(trip, dest, ["stay", "things"]);
  window.location.href = "workspace.html";
});

form.addEventListener("submit", (event) => {
  event.preventDefault();
  const prefs = {};
  for (const [name, q] of Object.entries(QUESTIONS)) {
    const picked = [...form.querySelectorAll(`[name="${name}"]:checked`)].map((el) => el.value);
    prefs[name] = q.multi ? picked : picked[0] || q.start || null;
  }
  prefs.stepFree = Boolean(form.elements.stepFree?.checked);
  prefs.shortWalks = Boolean(form.elements.shortWalks?.checked);
  prefs.faithPlaces = Boolean(form.elements.faithPlaces?.checked);
  trip.prefs = prefs;
  trip.skippedSurvey = false;

  if (editing && trip.plans.length) {
    // Rebuild the plan they were looking at, keep the others for comparison
    const i = trip.activePlan;
    trip.plans[i] = buildPlan(trip, trip.plans[i].name);
  } else {
    trip.plans = [buildPlan(trip)];
    trip.activePlan = 0;
  }
  saveTrip(trip);
  startSearchesEarly(trip, dest, ["stay", "things"]);
  window.location.href = "workspace.html";
});
