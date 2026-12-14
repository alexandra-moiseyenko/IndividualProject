// Guest trips live in localStorage for now. If I move to a small database later,
// only this file should need to change.

const TRIPS_KEY = "tt.trips";
const CURRENT_KEY = "tt.currentTripId";

function readAll() {
  try {
    return JSON.parse(localStorage.getItem(TRIPS_KEY)) || {};
  } catch {
    return {};
  }
}

function writeAll(trips) {
  localStorage.setItem(TRIPS_KEY, JSON.stringify(trips));
}

export function newId() {
  return "trip-" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}

export function saveTrip(trip) {
  const trips = readAll();
  trip.updatedAt = new Date().toISOString();
  trips[trip.id] = trip;
  writeAll(trips);
  return trip;
}

export function getTrip(id) {
  return readAll()[id] || null;
}

export function listTrips() {
  return Object.values(readAll()).sort((a, b) => (b.updatedAt || "").localeCompare(a.updatedAt || ""));
}

export function deleteTrip(id) {
  const trips = readAll();
  delete trips[id];
  writeAll(trips);
}

export function setCurrentTripId(id) {
  localStorage.setItem(CURRENT_KEY, id);
}

export function getCurrentTripId() {
  return localStorage.getItem(CURRENT_KEY);
}
