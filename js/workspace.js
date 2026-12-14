// The workspace: itinerary, map, weather, budget and chat for one trip.
// Every edit goes through `actions`, which saves the trip and redraws everything,
// so the schedule, map and budget can't get out of step with each other.

import { getDestination } from "./data/places.js";
import { getTrip, saveTrip, getCurrentTripId } from "./store.js";
import { checkPlan, alternatives, buildPlan, parseDate, toClock } from "./planner.js";
import { getForecast, weatherLabel } from "./api.js";
import { setupChat } from "./chat.js";
import { setupResults, searchSummary } from "./results.js";

const trip = getTrip(getCurrentTripId());
if (!trip || !trip.plans.length) {
  window.location.replace("home.html");
  throw new Error("No trip to show");
}

const dest = getDestination(trip.destination);
const state = { day: 0, swapOpen: null, forecast: undefined };

const $ = (id) => document.getElementById(id);
const dayName = new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short" });
const shortDate = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short" });

const ICONS = {
  up: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 3 3 9h10z" fill="currentColor"/></svg>',
  down: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 13 3 7h10z" fill="currentColor"/></svg>',
  swap: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2 5h10l-3-3M14 11H4l3 3" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>',
  remove: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" stroke-width="1.6"/></svg>',
};

function plan() {
  return trip.plans[trip.activePlan];
}

function money(n) {
  return `£${Math.round(n)}`;
}

function toast(text) {
  const el = $("toast");
  el.textContent = text;
  el.classList.add("toast--show");
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => el.classList.remove("toast--show"), 2200);
}

// ---------- actions (used by the buttons and the chat) ----------

export const actions = {
  currentDay: () => state.day,
  trip: () => trip,
  plan,

  removeStop(dayIndex, placeId) {
    const day = plan().days[dayIndex];
    day.stops = day.stops.filter((id) => id !== placeId);
    commit("Removed");
  },

  moveStop(dayIndex, placeId, direction) {
    const stops = plan().days[dayIndex].stops;
    const i = stops.indexOf(placeId);
    const j = i + direction;
    if (i < 0 || j < 0 || j >= stops.length) return;
    [stops[i], stops[j]] = [stops[j], stops[i]];
    commit("Moved");
  },

  moveToDay(fromDay, placeId, toDay) {
    const days = plan().days;
    if (!days[toDay]) return false;
    days[fromDay].stops = days[fromDay].stops.filter((id) => id !== placeId);
    days[toDay].stops.push(placeId);
    commit("Moved");
    return true;
  },

  swapStop(dayIndex, oldId, newId) {
    const stops = plan().days[dayIndex].stops;
    const i = stops.indexOf(oldId);
    if (i < 0) return;
    stops[i] = newId;
    state.swapOpen = null;
    commit("Swapped");
  },

  addStop(dayIndex, placeId) {
    plan().days[dayIndex].stops.push(placeId);
    commit("Added");
  },

  alternatives: (dayIndex, limit) => alternatives(trip, plan(), dayIndex, limit),

  // What the assistant needs to know about the trip right now.
  // Preferences are only sent when the survey is switched on, so the two study versions stay separate.
  context() {
    const result = checkPlan(trip, plan());
    const inPlan = new Set(plan().days.flatMap((d) => d.stops));
    const brief = (p) => ({ id: p.id, name: p.name, tags: p.tags, price_per_person: p.price, minutes: p.mins, step_free: p.stepFree ?? null });
    return {
      today: new Date().toISOString().slice(0, 10),
      destination: `${dest.name}${dest.country ? ", " + dest.country : ""}`,
      first_day: trip.start,
      last_day: trip.end,
      travellers: trip.travellers,
      budget_gbp: trip.budget,
      estimated_total_gbp: Math.round(result.total),
      open_day: state.day + 1,
      preferences: trip.surveyOn ? trip.prefs : null,
      warnings: [...result.flags, ...result.days.flatMap((d) => d.flags)],
      days: result.days.map((d, i) => ({
        day: i + 1,
        date: d.date,
        total_gbp: Math.round(d.total),
        stops: d.stops.map((s) => ({ ...brief(s.place), start: toClock(s.start), end: toClock(s.end), flags: s.flags })),
      })),
      candidates: dest.places.filter((p) => !inPlan.has(p.id)).slice(0, 60).map(brief),
      flying_from: trip.origin || "London",
      search_results: searchSummary(trip),
      study_mode: trip.surveyOn ? (trip.skippedSurvey ? "survey-skipped" : "survey") : "trip-only",
    };
  },

  // Applies a list of changes from the assistant. Each one is checked again here,
  // and anything that doesn't fit the current plan is skipped.
  applyChanges(changes) {
    const days = plan().days;
    const exists = (id) => dest.places.some((p) => p.id === id);
    const inPlan = (id) => days.some((d) => d.stops.includes(id));
    let applied = 0;
    for (const c of changes || []) {
      const day = days[c.day];
      if (!day) continue;
      if (c.type === "remove" && day.stops.includes(c.placeId)) {
        day.stops = day.stops.filter((id) => id !== c.placeId);
      } else if (c.type === "add" && exists(c.placeId) && !inPlan(c.placeId)) {
        day.stops.push(c.placeId);
      } else if (c.type === "swap" && day.stops.includes(c.placeId) && exists(c.newPlaceId) && !inPlan(c.newPlaceId)) {
        day.stops[day.stops.indexOf(c.placeId)] = c.newPlaceId;
      } else if (c.type === "move" && days[c.toDay] && day.stops.includes(c.placeId)) {
        day.stops = day.stops.filter((id) => id !== c.placeId);
        days[c.toDay].stops.push(c.placeId);
      } else {
        continue;
      }
      applied += 1;
    }
    if (applied) commit(applied === 1 ? "Plan updated" : `${applied} changes made`);
    return applied;
  },
};

function commit(message) {
  saveTrip(trip);
  render();
  if (message) toast(message);
}

// ---------- header and plan tabs ----------

function renderHeader() {
  $("trip-title").textContent = `${dest.name}, ${shortDate.format(parseDate(trip.start))} to ${shortDate.format(parseDate(trip.end))}`;
  const people = `${trip.travellers} ${trip.travellers === 1 ? "traveller" : "travellers"}`;
  const mode = !trip.surveyOn
    ? '<span class="mode-tag mode-tag--off">Planned from trip details only</span>'
    : trip.prefs
      ? '<span class="mode-tag">Planned with your preferences</span>'
      : '<span class="mode-tag mode-tag--off">Survey skipped, planned from trip details</span>';
  $("trip-meta").innerHTML = `${people}, ${money(trip.budget)} budget. ${mode}`;
  $("edit-prefs").hidden = !trip.surveyOn;
  $("edit-prefs").textContent = trip.prefs ? "Edit preferences" : "Add preferences";
  document.title = `Waymark | ${dest.name}`;
}

function renderPlanTabs() {
  const box = $("plan-tabs");
  box.innerHTML = "";
  trip.plans.forEach((p, i) => {
    const b = document.createElement("button");
    b.type = "button";
    b.setAttribute("role", "tab");
    b.setAttribute("aria-selected", String(i === trip.activePlan));
    b.textContent = p.name;
    b.addEventListener("click", () => {
      trip.activePlan = i;
      state.swapOpen = null;
      commit();
    });
    box.append(b);
  });

  const copy = document.createElement("button");
  copy.type = "button";
  copy.className = "plan-action plan-action--first";
  copy.textContent = "Copy this plan";
  copy.addEventListener("click", () => {
    const clone = structuredClone(plan());
    clone.id = "plan-" + Date.now().toString(36);
    clone.name = `Plan ${String.fromCharCode(65 + trip.plans.length)}`;
    trip.plans.push(clone);
    trip.activePlan = trip.plans.length - 1;
    commit(`Made ${clone.name}`);
  });
  box.append(copy);

  const rebuild = document.createElement("button");
  rebuild.type = "button";
  rebuild.className = "plan-action";
  rebuild.textContent = "Start this plan again";
  rebuild.addEventListener("click", () => {
    trip.plans[trip.activePlan] = buildPlan(trip, plan().name);
    commit("Plan rebuilt");
  });
  box.append(rebuild);
}

// ---------- days, stops and budget ----------

function weatherText(date) {
  // nothing shown when there's no forecast, to keep the tabs tidy
  if (!state.forecast) return "";
  const day = state.forecast.days[date];
  if (!day) return "";
  return `${Math.round(day.max)}° ${weatherLabel(day.code)}`;
}

function renderDayTabs(result) {
  const box = $("day-tabs");
  box.innerHTML = "";
  result.days.forEach((d, i) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "day-tab";
    b.setAttribute("role", "tab");
    b.setAttribute("aria-selected", String(i === state.day));
    b.innerHTML = `<strong>Day ${i + 1}</strong><span></span><span class="weather"></span>`;
    b.children[1].textContent = dayName.format(parseDate(d.date));
    b.children[2].textContent = weatherText(d.date);
    b.addEventListener("click", () => {
      state.day = i;
      state.swapOpen = null;
      render();
    });
    box.append(b);
  });
}

function legText(leg) {
  if (!leg) return "";
  return `${leg.mins} min ${leg.mode === "walk" ? "walk" : "by bus or metro"}`;
}

function renderStops(result) {
  const day = result.days[state.day];
  const list = $("stops");
  list.innerHTML = "";

  // plan-wide and day flags from the rule check
  const flags = [...result.flags, ...day.flags];
  const pick = trip.search?.stay?.data?.pick;
  if (pick && pick.cost + result.total > trip.budget * 1.05) {
    flags.unshift(`With the best fit flights and hotel (${money(pick.cost)}) this trip is ${money(pick.cost + result.total - trip.budget)} over budget. Try cheaper stops, or a cheaper hotel on the Flights and hotels tab.`);
  }
  $("flags").innerHTML = "";
  for (const f of flags) {
    const li = document.createElement("li");
    li.textContent = f;
    $("flags").append(li);
  }

  if (!day.stops.length) {
    list.innerHTML = '<li class="empty">Nothing planned for this day. Add a place below or ask the chat.</li>';
  }

  day.stops.forEach((stop, i) => {
    const { place } = stop;
    const li = document.createElement("li");
    li.className = "stop" + (stop.flags.length ? " stop--flagged" : "");
    li.innerHTML = `
      <span class="stop__dot" aria-hidden="true"></span>
      ${stop.leg ? `<p class="travel-leg">${legText(stop.leg)}</p>` : ""}
      <div class="stop__card">
        <span class="stop__time">${toClock(stop.start)} to ${toClock(stop.end)}</span>
        <h3 class="stop__name"></h3>
        <p class="stop__meta"></p>
        <div class="stop__tools">
          <button class="icon-button" data-act="up" ${i === 0 ? "disabled" : ""}>${ICONS.up}<span class="visually-hidden">Move earlier</span></button>
          <button class="icon-button" data-act="down" ${i === day.stops.length - 1 ? "disabled" : ""}>${ICONS.down}<span class="visually-hidden">Move later</span></button>
          <button class="icon-button" data-act="swap" aria-expanded="${state.swapOpen === place.id}">${ICONS.swap}<span class="visually-hidden">Swap for something else</span></button>
          <button class="icon-button" data-act="remove">${ICONS.remove}<span class="visually-hidden">Remove</span></button>
        </div>
      </div>`;

    const card = li.querySelector(".stop__card");
    card.querySelector(".stop__name").textContent = place.name;
    const cost = stop.cost === null ? "" : stop.cost === 0 ? "Free, " : `${money(stop.cost)} for your group, `;
    card.querySelector(".stop__meta").textContent = `${cost}${place.mins} min`;

    if (stop.reasons.length) {
      const why = document.createElement("p");
      why.className = "stop__reason";
      for (const reason of stop.reasons.slice(0, 2)) {
        const tag = document.createElement("span");
        tag.className = "chip-tag";
        tag.textContent = reason;
        why.append(tag);
      }
      card.querySelector(".stop__meta").after(why);
    }
    for (const f of stop.flags) {
      const p = document.createElement("p");
      p.className = "stop__flag";
      p.textContent = f;
      card.querySelector(".stop__tools").before(p);
    }

    card.querySelector('[data-act="up"]').addEventListener("click", () => actions.moveStop(state.day, place.id, -1));
    card.querySelector('[data-act="down"]').addEventListener("click", () => actions.moveStop(state.day, place.id, 1));
    card.querySelector('[data-act="remove"]').addEventListener("click", () => actions.removeStop(state.day, place.id));
    card.querySelector('[data-act="swap"]').addEventListener("click", () => {
      state.swapOpen = state.swapOpen === place.id ? null : place.id;
      render();
    });

    if (state.swapOpen === place.id) card.append(swapList(place.id));
    list.append(li);
  });

  renderAddStop();
}

function optionLabel({ place, reasons }) {
  const bits = [place.price === null ? null : place.price === 0 ? "free" : `£${place.price} each`, ...reasons.slice(0, 2)].filter(Boolean);
  return bits.length ? `${place.name} (${[...new Set(bits)].join(", ")})` : place.name;
}

function swapList(oldId) {
  const ul = document.createElement("ul");
  ul.className = "swap-list";
  const options = actions.alternatives(state.day, 4);
  if (!options.length) {
    ul.innerHTML = "<li>Every other place I have for this city is already in your plan or closed this day.</li>";
    return ul;
  }
  for (const option of options) {
    const li = document.createElement("li");
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = optionLabel(option);
    b.addEventListener("click", () => actions.swapStop(state.day, oldId, option.place.id));
    li.append(b);
    ul.append(li);
  }
  return ul;
}

function renderAddStop() {
  const box = $("add-stop");
  box.innerHTML = "";
  const options = actions.alternatives(state.day, 8);
  if (!options.length) return;

  const label = document.createElement("label");
  label.className = "visually-hidden";
  label.htmlFor = "add-select";
  label.textContent = "Add a place to this day";
  const select = document.createElement("select");
  select.id = "add-select";
  select.className = "button button--small button--quiet";
  select.add(new Option("Add a place to this day", ""));
  for (const option of options) select.add(new Option(optionLabel(option), option.place.id));
  select.addEventListener("change", () => {
    if (select.value) actions.addStop(state.day, select.value);
  });
  box.append(label, select);
}

// The whole trip cost: the best fit flights and hotel from the search, plus the itinerary.
// Leaving the travel out made "left" look much bigger than it really is.
function renderBudget(result) {
  const pick = trip.search?.stay?.data?.pick;
  const travel = pick ? pick.cost : 0;
  const total = result.total + travel;
  const pct = Math.min(100, (total / trip.budget) * 100);
  $("budget-fill").style.width = `${pct}%`;
  $("budget-travel").style.width = `${Math.min(100, (travel / trip.budget) * 100)}%`;
  $("budget").classList.toggle("budget--over", total > trip.budget * 1.05);
  $("budget-spent").textContent = `${money(total)} of ${money(trip.budget)}`;
  $("budget-day").textContent = pick ? `Flights and hotel ${money(travel)}, plan ${money(result.total)}` : `Plan ${money(result.total)}, flights and hotel not found yet`;
  const left = trip.budget - total;
  $("budget-left").textContent = left >= 0 ? `${money(left)} left` : `${money(-left)} over`;
}

// ---------- map ----------

let map = null;
let mapLayer = null;

function setupMap() {
  if (!window.L) {
    $("map-fallback").hidden = false;
    return;
  }
  map = L.map("map", { zoomControl: true }).setView(dest.centre, 13);
  L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
  }).addTo(map);
  mapLayer = L.layerGroup().addTo(map);
}

function renderMap(result) {
  if (!map) return;
  mapLayer.clearLayers();
  const day = result.days[state.day];
  const points = day.stops.map((s) => [s.place.lat, s.place.lng]);

  if (points.length > 1) {
    L.polyline(points, { color: "#f0a202", weight: 5, opacity: 0.9 }).addTo(mapLayer);
  }
  day.stops.forEach((s, i) => {
    const icon = L.divIcon({ className: "", html: `<span class="map-pin">${i + 1}</span>`, iconSize: [28, 28], iconAnchor: [14, 14] });
    L.marker([s.place.lat, s.place.lng], { icon, title: s.place.name, alt: s.place.name })
      .bindPopup(`<strong>${s.place.name}</strong><br>${toClock(s.start)} to ${toClock(s.end)}`)
      .addTo(mapLayer);
  });

  if (points.length) map.fitBounds(points, { padding: [40, 40], maxZoom: 15 });
  else map.setView(dest.centre, 13);
}

// ---------- weather ----------

async function loadWeather() {
  const days = plan().days;
  state.forecast = await getForecast(dest.centre, days[0].date, days[days.length - 1].date);
  render();
  results.rerenderWeather();
}

// ---------- main render ----------

function render() {
  const result = checkPlan(trip, plan());
  if (state.day >= result.days.length) state.day = 0;
  renderHeader();
  renderPlanTabs();
  renderDayTabs(result);
  renderStops(result);
  renderBudget(result);
  renderMap(result);
  chat.refreshSuggestions();
}

const chat = setupChat(actions);
const results = setupResults({
  trip,
  dest,
  save: () => {
    saveTrip(trip);
    render(); // the budget and its warning include the flights and hotel once they arrive
  },
  forecast: () => state.forecast,
});
setupMap();
render();
loadWeather();
