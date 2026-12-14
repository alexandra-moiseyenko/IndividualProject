// Calls to outside services. Each one has a timeout and returns null on failure,
// so the page can say "unavailable" instead of breaking.

import { CONFIG } from "./config.js";

async function fetchJson(url, options = {}, timeoutMs = 8000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...options, signal: controller.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

// Open-Meteo needs no API key, so the browser can call it directly.
// It only forecasts about 16 days ahead. Dates past that come back as unknown.
export async function getForecast([lat, lng], startIso, endIso) {
  const limit = new Date();
  limit.setDate(limit.getDate() + 15);
  const lastForecastDay = limit.toISOString().slice(0, 10);
  if (startIso > lastForecastDay) return { days: {}, fetchedAt: null }; // too far ahead, nothing to ask for
  if (endIso > lastForecastDay) endIso = lastForecastDay;

  const url =
    "https://api.open-meteo.com/v1/forecast" +
    `?latitude=${lat}&longitude=${lng}` +
    "&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max" +
    `&timezone=auto&start_date=${startIso}&end_date=${endIso}`;
  try {
    const data = await fetchJson(url);
    const out = {};
    data.daily.time.forEach((date, i) => {
      out[date] = {
        code: data.daily.weather_code[i],
        max: data.daily.temperature_2m_max[i],
        min: data.daily.temperature_2m_min[i],
        rain: data.daily.precipitation_probability_max[i],
      };
    });
    return { days: out, fetchedAt: new Date() };
  } catch (err) {
    console.warn("Forecast unavailable:", err.message);
    return null;
  }
}

// Short labels for the WMO weather codes Open-Meteo uses.
export function weatherLabel(code) {
  if (code === 0) return "Clear";
  if (code <= 2) return "Partly cloudy";
  if (code === 3) return "Cloudy";
  if (code <= 48) return "Fog";
  if (code <= 57) return "Drizzle";
  if (code <= 67) return "Rain";
  if (code <= 77) return "Snow";
  if (code <= 82) return "Showers";
  return "Storms";
}

// Posts to my FastAPI server, which holds the API keys.
// Returns { data } on success, { offline: true } if the server isn't running,
// or { error } with the server's explanation if the call failed.
// Tells the server which study version the request came from, for the timing log
function studyMode(payload) {
  if (payload.preferences !== undefined) return payload.preferences ? "survey" : "trip-only";
  const prefs = payload.context?.preferences;
  return prefs === undefined ? "unknown" : prefs ? "survey" : "trip-only";
}

async function postApi(path, payload, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${CONFIG.apiBase}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Study-Mode": studyMode(payload) },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) return { error: body.detail || `The server returned an error (${res.status}).` };
    return { data: body };
  } catch (err) {
    if (err.name === "AbortError") return { error: "This took too long to answer. Try again." };
    return { offline: true };
  } finally {
    clearTimeout(timer);
  }
}

export const sendChat = (payload) => postApi("/chat", payload, 90000);

// kind is "stay" (flights and hotels), "things" or "guide"
export const searchTrip = (kind, payload) => postApi(`/search/${kind}`, payload, 150000);

// Fire and forget: keepalive lets the request finish even after the page changes
export function prefetchSearch(kind, payload) {
  fetch(`${CONFIG.apiBase}/search/${kind}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Study-Mode": studyMode(payload) },
    body: JSON.stringify(payload),
    keepalive: true,
  }).catch(() => {});
}
