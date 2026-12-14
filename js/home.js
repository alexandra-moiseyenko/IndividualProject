// Home page: the trip details form, city search, the intro chat and saved trips.

import { DESTINATIONS, getDestination } from "./data/places.js";
import { searchCities, prepareDestination } from "./data/world.js";
import { newId, saveTrip, listTrips, deleteTrip, setCurrentTripId } from "./store.js";
import { buildPlan, parseDate, toIso } from "./planner.js";
import { setupIntroChat } from "./intro-chat.js";
import { startSearchesEarly } from "./results.js";

const form = document.getElementById("trip-form");
const originInput = document.getElementById("origin");
const destinationInput = document.getElementById("destination");
const cityList = document.getElementById("city-list");
const startInput = document.getElementById("start");
const endInput = document.getElementById("end");
const travellersInput = document.getElementById("travellers");
const budgetInput = document.getElementById("budget");
const travellerWord = document.getElementById("traveller-word");
const surveySwitch = document.getElementById("survey-on");
const planButton = document.getElementById("plan-button");
const surveyHint = document.getElementById("survey-hint");
const errorBox = document.getElementById("form-error");

// ---------- city search ----------

// label shown in the box -> city object from the search
const cityChoices = new Map();

function rememberCities(cities) {
  cityList.innerHTML = "";
  for (const city of cities) {
    cityChoices.set(city.label.toLowerCase(), city);
    const option = document.createElement("option");
    option.value = city.label;
    cityList.append(option);
  }
}

// start with the sample cities in the list
rememberCities(Object.entries(DESTINATIONS).map(([key, d]) => ({ key, name: d.name, country: d.country, label: `${d.name}, ${d.country}`, centre: d.centre, sample: true })));
destinationInput.value = "Lisbon, Portugal";

function sizeBox(input) {
  input.style.width = `${Math.max(5, Math.min(input.value.length + 3, 24))}ch`;
}
const sizeDestinationBox = () => sizeBox(destinationInput);
sizeDestinationBox();
sizeBox(originInput);
originInput.addEventListener("input", () => sizeBox(originInput));

let searchTimer = null;
destinationInput.addEventListener("input", () => {
  sizeDestinationBox();
  clearTimeout(searchTimer);
  const query = destinationInput.value;
  if (cityChoices.has(query.toLowerCase())) return; // picked from the list
  searchTimer = setTimeout(async () => rememberCities(await searchCities(query)), 300);
});

// Finds the city for whatever is typed, searching if it wasn't picked from the list
async function resolveCity(text) {
  const typed = text.trim().toLowerCase();
  if (!typed) return null;
  if (cityChoices.has(typed)) return cityChoices.get(typed);
  const results = await searchCities(text);
  rememberCities(results);
  return results[0] || null;
}

// ---------- dates, travellers, survey switch ----------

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

function updateTravellerWord() {
  travellerWord.textContent = Number(travellersInput.value) === 1 ? "traveller" : "travellers";
}
travellersInput.addEventListener("input", updateTravellerWord);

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

// The intro chat fills in the sentence through this
function fillTrip(fields) {
  if (fields.origin) {
    originInput.value = fields.origin;
    sizeBox(originInput);
  }
  if (fields.destinationLabel) {
    destinationInput.value = fields.destinationLabel;
    sizeDestinationBox();
  }
  if (fields.start) {
    startInput.value = fields.start;
    endInput.min = fields.start;
    if (endInput.value < fields.start) endInput.value = fields.start;
  }
  if (fields.end) endInput.value = fields.end;
  if (fields.travellers) {
    travellersInput.value = fields.travellers;
    updateTravellerWord();
  }
  if (fields.budget) budgetInput.value = fields.budget;
}

setupIntroChat({ fillTrip, resolveCity, rememberCities, submit: () => form.requestSubmit() });

// The sample city cards fill in the form and take you back up to it
document.querySelectorAll("#ideas [data-city]").forEach((card) =>
  card.addEventListener("click", () => {
    // a long weekend, Friday to Monday, at least two weeks away
    const friday = new Date();
    friday.setDate(friday.getDate() + 14 + ((5 - friday.getDay() + 7) % 7));
    const monday = new Date(friday);
    monday.setDate(friday.getDate() + 3);
    fillTrip({ destinationLabel: card.dataset.city, budget: Number(card.dataset.budget), travellers: 2, start: toIso(friday), end: toIso(monday) });
    document.getElementById("plan").scrollIntoView({ behavior: "smooth" });
    destinationInput.focus({ preventScroll: true });
  }),
);

// ---------- submitting ----------

function validate(data) {
  if (!data.start || !data.end) return "Choose the first and last day of your trip.";
  if (data.end < data.start) return "The last day needs to be on or after the first day.";
  if (!(data.travellers >= 1)) return "Enter at least 1 traveller.";
  if (!(data.budget >= 50)) return "Enter a budget of at least £50.";
  if (!data.origin) return "Type where you're travelling from.";
  return "";
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const data = {
    start: startInput.value,
    end: endInput.value,
    travellers: Number(travellersInput.value),
    budget: Number(budgetInput.value),
    surveyOn: surveySwitch.checked,
    origin: originInput.value.trim(),
  };

  const problem = validate(data);
  errorBox.textContent = problem;
  if (problem) return;

  planButton.disabled = true;
  const city = await resolveCity(destinationInput.value);
  if (!city) {
    errorBox.textContent = destinationInput.value.trim()
      ? `I couldn't find "${destinationInput.value.trim()}". Check the spelling or pick a city from the list.`
      : "Type where you're going.";
    planButton.disabled = false;
    return;
  }

  try {
    if (!city.sample) errorBox.textContent = `Finding places in ${city.name}...`;
    data.destination = await prepareDestination(city);
    errorBox.textContent = "";
  } catch (err) {
    console.warn(err);
    errorBox.textContent = `I couldn't load places for ${city.name} right now. Try again in a minute, or pick Lisbon, Barcelona or Rome.`;
    planButton.disabled = false;
    return;
  }

  // anything they told the home page chat goes along to the search
  const notes = JSON.parse(sessionStorage.getItem("tt.introNotes") || "[]");
  const trip = { id: newId(), ...data, notes, prefs: null, plans: [], activePlan: 0, createdAt: new Date().toISOString() };
  if (!trip.surveyOn) trip.plans = [buildPlan(trip)];
  saveTrip(trip);
  // Without the survey, every search can start now. With it, only Good to know starts,
  // because survey answers (cabin bags, free cancellation) change the flight and hotel search
  // and would use a second one. It's logged as survey-pending as the survey isn't done yet.
  const dest = getDestination(trip.destination);
  if (trip.surveyOn) startSearchesEarly(trip, dest, ["guide"], "survey-pending");
  else startSearchesEarly(trip, dest, ["stay", "guide", "things"]);
  setCurrentTripId(trip.id);
  window.location.href = trip.surveyOn ? "survey.html" : "workspace.html";
});

// ---------- saved trips ----------

const dateFormat = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short" });

function renderSaved() {
  const box = document.getElementById("saved-trips");
  const trips = listTrips().filter((t) => t.plans && t.plans.length);
  box.innerHTML = "";

  if (!trips.length) {
    box.innerHTML = '<p class="empty">No saved trips yet. Fill in the sentence above or tell the chat where you are going.</p>';
    return;
  }

  const list = document.createElement("ul");
  list.className = "saved-list";
  for (const trip of trips) {
    const dest = getDestination(trip.destination);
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
    li.querySelector("strong").textContent = `${dest ? dest.name : "Unknown place"}, ${dateFormat.format(parseDate(trip.start))} to ${dateFormat.format(parseDate(trip.end))}`;
    li.querySelector(".hint").textContent = `${trip.travellers} ${trip.travellers === 1 ? "traveller" : "travellers"}, £${trip.budget} budget, ${trip.plans.length} ${trip.plans.length === 1 ? "plan" : "plans"}`;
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
