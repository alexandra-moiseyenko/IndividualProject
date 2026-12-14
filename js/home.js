// Home page: the trip details form and the saved trips list.

import { DESTINATIONS } from "./data/places.js";
import { CONFIG } from "./config.js";
import { newId, saveTrip, listTrips, deleteTrip, setCurrentTripId } from "./store.js";
import { buildPlan, parseDate, toIso } from "./planner.js";

const form = document.getElementById("trip-form");
const destinationSelect = document.getElementById("destination");
const startInput = document.getElementById("start");
const endInput = document.getElementById("end");
const travellersInput = document.getElementById("travellers");
const travellerWord = document.getElementById("traveller-word");
const surveySwitch = document.getElementById("survey-on");
const planButton = document.getElementById("plan-button");
const surveyHint = document.getElementById("survey-hint");
const errorBox = document.getElementById("form-error");

// Fill the destination list from the data file
for (const [key, dest] of Object.entries(DESTINATIONS)) {
  destinationSelect.add(new Option(dest.name, key));
}

// Default dates: a long weekend starting next Friday
const today = new Date();
const friday = new Date(today);
friday.setDate(today.getDate() + ((5 - today.getDay() + 7) % 7 || 7));
const sunday = new Date(friday);
sunday.setDate(friday.getDate() + 2);
startInput.value = toIso(friday);
endInput.value = toIso(sunday);
startInput.min = toIso(today);
endInput.min = startInput.value;

startInput.addEventListener("change", () => {
  endInput.min = startInput.value;
  if (endInput.value < startInput.value) endInput.value = startInput.value;
});

travellersInput.addEventListener("input", () => {
  travellerWord.textContent = Number(travellersInput.value) === 1 ? "traveller" : "travellers";
});

function updateSurveyText() {
  if (surveySwitch.checked) {
    planButton.textContent = "Continue to survey";
    surveyHint.textContent = "A short survey about what you enjoy. Every question is optional.";
  } else {
    planButton.textContent = "Build my itinerary";
    surveyHint.textContent = "Your plan will use only your destination, dates and budget.";
  }
}
surveySwitch.addEventListener("change", updateSurveyText);
updateSurveyText();

function validate(data) {
  if (!data.start || !data.end) return "Choose the first and last day of your trip.";
  if (data.end < data.start) return "The last day needs to be on or after the first day.";
  const days = (parseDate(data.end) - parseDate(data.start)) / 86400000 + 1;
  if (days > CONFIG.maxDays) return `The prototype plans up to ${CONFIG.maxDays} days. Shorten the trip to continue.`;
  if (!(data.travellers >= 1)) return "Enter at least 1 traveller.";
  if (!(data.budget >= 50)) return "Enter a budget of at least €50.";
  return "";
}

form.addEventListener("submit", (event) => {
  event.preventDefault();
  const data = {
    destination: destinationSelect.value,
    start: startInput.value,
    end: endInput.value,
    travellers: Number(travellersInput.value),
    budget: Number(document.getElementById("budget").value),
    surveyOn: surveySwitch.checked,
  };

  const problem = validate(data);
  errorBox.textContent = problem;
  if (problem) return;

  const trip = { id: newId(), ...data, prefs: null, plans: [], activePlan: 0, createdAt: new Date().toISOString() };

  if (trip.surveyOn) {
    saveTrip(trip);
    setCurrentTripId(trip.id);
    window.location.href = "survey.html";
  } else {
    trip.plans = [buildPlan(trip)];
    saveTrip(trip);
    setCurrentTripId(trip.id);
    window.location.href = "workspace.html";
  }
});

// ---------- saved trips ----------

const dateFormat = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short" });

function renderSaved() {
  const box = document.getElementById("saved-trips");
  const trips = listTrips().filter((t) => t.plans && t.plans.length);
  box.innerHTML = "";

  if (!trips.length) {
    box.innerHTML = '<p class="empty">No saved trips yet. Fill in the sentence above to plan your first one.</p>';
    return;
  }

  const list = document.createElement("ul");
  list.className = "saved-list";
  for (const trip of trips) {
    const dest = DESTINATIONS[trip.destination];
    const li = document.createElement("li");
    li.innerHTML = `
      <div>
        <strong></strong>
        <span class="hint"></span>
      </div>
      <div>
        <a class="button button--small" href="workspace.html">Open</a>
        <button class="button button--small button--quiet" type="button">Delete</button>
      </div>`;
    li.querySelector("strong").textContent = `${dest ? dest.name : trip.destination}, ${dateFormat.format(parseDate(trip.start))} to ${dateFormat.format(parseDate(trip.end))}`;
    li.querySelector(".hint").textContent = `${trip.travellers} ${trip.travellers === 1 ? "traveller" : "travellers"}, €${trip.budget} budget, ${trip.plans.length} ${trip.plans.length === 1 ? "plan" : "plans"}`;
    li.querySelector("a").addEventListener("click", () => setCurrentTripId(trip.id));
    li.querySelector("button").addEventListener("click", () => {
      deleteTrip(trip.id);
      renderSaved();
    });
    list.append(li);
  }
  box.append(list);
}

renderSaved();
