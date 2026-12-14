// Preference survey. Saves answers onto the current trip, builds the first plan
// and opens the workspace. Also used to edit answers later (?edit=1).

import { CONFIG } from "./config.js";
import { getDestination } from "./data/places.js";
import { getTrip, saveTrip, getCurrentTripId } from "./store.js";
import { buildPlan, interestsFromText } from "./planner.js";

const INTERESTS = ["history", "architecture", "art", "food", "views", "outdoors", "beach", "nightlife", "music", "shopping", "photography", "relaxing"];
const DIETS = ["vegetarian", "vegan", "halal"];

const trip = getTrip(getCurrentTripId());
const editing = new URLSearchParams(location.search).has("edit");

if (!trip) {
  // Nothing to attach answers to, so start again
  window.location.replace("home.html");
  throw new Error("No current trip");
}

function makeChips(containerId, name, values) {
  const box = document.getElementById(containerId);
  for (const value of values) {
    const label = document.createElement("label");
    label.className = "chip";
    label.innerHTML = `<input type="checkbox" name="${name}" value="${value}"><span>${value[0].toUpperCase() + value.slice(1)}</span>`;
    box.append(label);
  }
}

makeChips("interest-chips", "interests", INTERESTS);
makeChips("diet-chips", "diet", DIETS);

if (!CONFIG.showSensitiveQuestions) {
  document.querySelectorAll("[data-sensitive]").forEach((el) => el.remove());
  document.getElementById("sensitive-note").hidden = false;
}

const form = document.getElementById("survey-form");
const dest = getDestination(trip.destination);
document.getElementById("survey-trip").textContent =
  `Your answers shape which places I suggest in ${dest.name}. Every question is optional, and you can change them later from your plan.`;

// Put back earlier answers when editing
if (trip.prefs) {
  const p = trip.prefs;
  form.querySelectorAll('[name="interests"]').forEach((el) => (el.checked = p.interests.includes(el.value)));
  form.querySelectorAll('[name="diet"]').forEach((el) => (el.checked = p.diet.includes(el.value)));
  const pace = form.querySelector(`[name="pace"][value="${p.pace}"]`);
  if (pace) pace.checked = true;
  for (const name of ["stepFree", "shortWalks", "faithPlaces"]) {
    const el = form.elements[name];
    if (el) el.checked = Boolean(p[name]);
  }
  form.elements.postText.value = p.postText || "";
}

// Show what the saved post description is picking up, so it isn't a black box
const postHint = document.getElementById("post-hint");
form.elements.postText.addEventListener("input", (e) => {
  const found = interestsFromText(e.target.value);
  postHint.textContent = found.length ? `Sounds like you'd enjoy: ${found.join(", ")}` : "";
});

form.addEventListener("submit", (event) => {
  event.preventDefault();
  const checked = (name) => [...form.querySelectorAll(`[name="${name}"]:checked`)].map((el) => el.value);

  trip.prefs = {
    interests: checked("interests"),
    diet: checked("diet"),
    pace: form.querySelector('[name="pace"]:checked')?.value || "balanced",
    stepFree: Boolean(form.elements.stepFree?.checked),
    shortWalks: Boolean(form.elements.shortWalks?.checked),
    faithPlaces: Boolean(form.elements.faithPlaces?.checked),
    postText: form.elements.postText.value.trim(),
  };

  if (editing && trip.plans.length) {
    // Rebuild the plan they were looking at, keep the others for comparison
    const i = trip.activePlan;
    trip.plans[i] = buildPlan(trip, trip.plans[i].name);
  } else {
    trip.plans = [buildPlan(trip)];
    trip.activePlan = 0;
  }
  saveTrip(trip);
  window.location.href = "workspace.html";
});
