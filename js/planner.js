// Planning logic: ranks places, builds a first plan and works out timings,
// costs and rule-check flags. It runs in the browser for now so the page still
// works if the AI or the server is down. The same rules can move to Python later.
//
// A plan only stores place ids per day. Times, travel legs and costs are worked
// out again every time it is shown, so an edit can never leave stale timings.

import { CONFIG } from "./config.js";
import { getDestination, getPlace } from "./data/places.js";

const STOPS_PER_DAY = { relaxed: 3, balanced: 4, packed: 5 };

// ---------- dates and times ----------

export function parseDate(iso) {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, m - 1, d);
}

export function toIso(date) {
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${m}-${d}`;
}

export function tripDays(trip) {
  const days = [];
  const cur = parseDate(trip.start);
  const end = parseDate(trip.end);
  while (cur <= end) {
    days.push(toIso(cur));
    cur.setDate(cur.getDate() + 1);
  }
  return days;
}

export function toMins(hhmm) {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
}

export function toClock(mins) {
  const h = Math.floor(mins / 60) % 24;
  const m = Math.round(mins % 60);
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

// ---------- distance and travel ----------

function distanceKm(a, b) {
  const R = 6371;
  const rad = (x) => (x * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

// Straight-line estimate until I connect Google Routes.
export function travelLeg(from, to) {
  const km = distanceKm(from, to) * 1.3; // streets are never straight
  if (km <= CONFIG.walkLimitKm) {
    return { mode: "walk", km, mins: Math.max(5, Math.round((km / CONFIG.walkingKmh) * 60)), cost: 0 };
  }
  return {
    mode: "transit",
    km,
    mins: Math.round((km / CONFIG.transitKmh) * 60) + CONFIG.transitWaitMins,
    cost: CONFIG.transitFare,
  };
}

// ---------- preferences ----------

// Very simple keyword matching for the "describe a saved post" box.
// This is where the AI will help later. For now it gives me something testable.
const KEYWORDS = {
  food: ["food", "restaurant", "eat", "tapas", "pastry", "dinner", "lunch", "market", "cafe", "coffee"],
  views: ["view", "sunset", "rooftop", "skyline", "lookout", "miradouro"],
  history: ["castle", "ancient", "ruins", "history", "old town", "monument"],
  art: ["art", "gallery", "museum", "painting", "street art"],
  outdoors: ["park", "garden", "hike", "outdoor", "nature"],
  beach: ["beach", "sea", "swim", "sand"],
  nightlife: ["bar", "night", "music", "club", "drinks"],
  architecture: ["building", "architecture", "gaudi", "church", "cathedral"],
  shopping: ["shop", "shopping", "vintage", "boutique"],
};

export function interestsFromText(text) {
  const lower = (text || "").toLowerCase();
  return Object.keys(KEYWORDS).filter((tag) => KEYWORDS[tag].some((word) => lower.includes(word)));
}

function activeInterests(trip) {
  if (!trip.surveyOn || !trip.prefs) return [];
  const interests = [...(trip.prefs.interests || [])];
  if ((trip.prefs.who || []).includes("family")) interests.push("family");
  return [...new Set(interests)];
}

// ---------- scoring ----------

export function scorePlace(place, trip) {
  const reasons = [];
  let score = place.popularity; // both modes start from the same base

  // Budget is a trip detail, so it counts in both modes.
  const perPersonPerDay = trip.budget / trip.travellers / Math.max(1, tripDays(trip).length);
  if (place.price !== null && perPersonPerDay < 35 && place.price > 17) score -= 0.4;
  if (place.price === 0) {
    score += 0.1;
    reasons.push("free");
  }

  if (trip.surveyOn && trip.prefs) {
    const prefs = trip.prefs;
    const matched = place.tags.filter((t) => activeInterests(trip).includes(t));
    score += matched.length * 0.6;
    if (matched.length) reasons.unshift(...matched);

    const diet = prefs.diet || [];
    if (place.tags.includes("food") && diet.length) {
      const fits = diet.filter((d) => place.tags.includes(d));
      if (fits.length) {
        score += 0.4;
        reasons.push(...fits.map((d) => `${d} options`));
      } else {
        score -= 0.5;
      }
    }

    if (prefs.stepFree && place.stepFree === false) score -= 0.8;
    if (prefs.faithPlaces && place.tags.includes("faith")) {
      score += 0.4;
      reasons.push("place of worship");
    }
  } else if (place.popularity >= 0.85) {
    reasons.push("popular with visitors");
  }

  return { score, reasons: [...new Set(reasons)] };
}

function isOpenOn(place, isoDate) {
  if (!place.hours) return true;
  return !place.hours.closed.includes(parseDate(isoDate).getDay());
}

function isEvening(place) {
  return place.hours && toMins(place.hours.open) >= toMins("17:00");
}

export function rankPlaces(trip) {
  const dest = getDestination(trip.destination);
  return dest.places
    .map((place) => ({ place, ...scorePlace(place, trip) }))
    .sort((a, b) => b.score - a.score);
}

// Orders a day's stops so the walk between them is short, evening places last.
function orderStops(places, centre) {
  const day = places.filter((p) => !isEvening(p));
  const evening = places.filter(isEvening);
  const ordered = [];
  let here = { lat: centre[0], lng: centre[1] };
  while (day.length) {
    day.sort((a, b) => distanceKm(here, a) - distanceKm(here, b));
    here = day.shift();
    ordered.push(here);
  }
  return [...ordered, ...evening];
}

// ---------- building a plan ----------

export function buildPlan(trip, name = "Plan A") {
  const dest = getDestination(trip.destination);
  const ranked = rankPlaces(trip);
  const pace = trip.surveyOn && trip.prefs?.pace ? trip.prefs.pace : "balanced";
  const perDay = STOPS_PER_DAY[pace] || 4;
  const used = new Set();

  const days = tripDays(trip).map((date) => {
    const picks = [];
    for (const { place } of ranked) {
      if (picks.length >= perDay) break;
      if (used.has(place.id) || !isOpenOn(place, date)) continue;
      if (isEvening(place) && picks.some(isEvening)) continue; // one evening stop a day
      picks.push(place);
      used.add(place.id);
    }
    return { date, stops: orderStops(picks, dest.centre).map((p) => p.id) };
  });

  return { id: "plan-" + Date.now().toString(36), name, days };
}

// Places not already in the plan that are open on that day, best first.
export function alternatives(trip, plan, dayIndex, limit = 4) {
  const inPlan = new Set(plan.days.flatMap((d) => d.stops));
  const date = plan.days[dayIndex].date;
  return rankPlaces(trip)
    .filter(({ place }) => !inPlan.has(place.id) && isOpenOn(place, date))
    .slice(0, limit);
}

// ---------- timings, costs and the rule check ----------

export function scheduleDay(trip, day) {
  const dest = getDestination(trip.destination);
  let clock = toMins(CONFIG.dayStart);
  let prev = null;
  let total = 0;
  let unknownPrices = 0;
  const flags = [];

  const stops = day.stops.map((id) => {
    const place = getPlace(trip.destination, id);
    const stopFlags = [];
    const leg = prev ? travelLeg(prev, place) : null;
    if (leg) {
      clock += leg.mins;
      total += leg.cost * trip.travellers;
    }

    // wait for opening time if we arrive early
    if (place.hours && clock < toMins(place.hours.open)) clock = toMins(place.hours.open);
    const start = clock;
    const end = start + place.mins;
    clock = end;

    if (place.hours) {
      if (place.hours.closed.includes(parseDate(day.date).getDay())) stopFlags.push("Closed on this day");
      else if (end > toMins(place.hours.close)) stopFlags.push(`Closes at ${place.hours.close}, before this visit ends`);
    }
    if (trip.surveyOn && trip.prefs?.stepFree && place.stepFree === false) {
      stopFlags.push("May not be step-free. I have not checked access here yet");
    }

    let cost = null;
    if (place.price === null) unknownPrices += 1;
    else {
      cost = place.price * trip.travellers;
      total += cost;
    }

    prev = place;
    const { reasons } = scorePlace(place, trip);
    return { place, leg, start, end, cost, flags: stopFlags, reasons };
  });

  if (clock > toMins(CONFIG.latestFinish)) flags.push(`The day runs until ${toClock(clock)}, later than ${CONFIG.latestFinish}`);
  if (unknownPrices) flags.push(`${unknownPrices} ${unknownPrices > 1 ? "places don't" : "place doesn't"} list a price, so the day could cost a bit more`);

  return { date: day.date, stops, total, flags, centre: dest.centre };
}

export function checkPlan(trip, plan) {
  const days = plan.days.map((d) => scheduleDay(trip, d));
  const total = days.reduce((sum, d) => sum + d.total, 0);
  const flags = [];
  const limit = trip.budget * (1 + CONFIG.budgetTolerance);
  if (total > limit) flags.push(`This plan comes to about £${Math.round(total)}, over your budget of £${trip.budget}`);
  const stopFlags = days.reduce((n, d) => n + d.stops.filter((s) => s.flags.length).length, 0);
  return { days, total, flags, stopFlags, overBudget: total > trip.budget };
}
