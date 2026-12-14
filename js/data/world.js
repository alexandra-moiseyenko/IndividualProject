// Search for any city and load places for it from OpenStreetMap.
// Both services are free and need no API key:
//   Open-Meteo geocoding finds the city and its coordinates
//   Overpass returns named attractions, parks, markets and so on around the centre
// Prices and opening hours are not in this data, so they show as unknown.

import { DESTINATIONS, getDestination, saveSearchedDestination } from "./places.js";

const GEOCODE_URL = "https://geocoding-api.open-meteo.com/v1/search";
const OVERPASS_URL = "https://overpass-api.de/api/interpreter";

async function fetchJson(url, options = {}, timeoutMs = 20000) {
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

function sampleMatches(query) {
  const q = query.trim().toLowerCase();
  return Object.entries(DESTINATIONS)
    .filter(([, d]) => d.name.toLowerCase().startsWith(q))
    .map(([key, d]) => ({ key, name: d.name, country: d.country, label: `${d.name}, ${d.country}`, centre: d.centre, sample: true }));
}

// Returns a short list of matching cities. Sample cities come first.
export async function searchCities(query) {
  if (!query || query.trim().length < 2) return [];
  const samples = sampleMatches(query);
  try {
    const data = await fetchJson(`${GEOCODE_URL}?name=${encodeURIComponent(query.trim())}&count=6&language=en&format=json`, {}, 8000);
    const found = (data.results || []).map((r) => ({
      key: `osm-${r.latitude.toFixed(3)}_${r.longitude.toFixed(3)}`,
      name: r.name,
      country: r.country || "",
      label: [r.name, r.admin1, r.country].filter(Boolean).filter((v, i, a) => a.indexOf(v) === i).join(", "),
      centre: [r.latitude, r.longitude],
      sample: false,
    }));
    // drop a search result if it is one of my sample cities
    const sampleNames = new Set(samples.map((s) => s.name.toLowerCase()));
    return [...samples, ...found.filter((f) => !sampleNames.has(f.name.toLowerCase()))];
  } catch (err) {
    console.warn("City search unavailable:", err.message);
    return samples;
  }
}

// ---------- turning OpenStreetMap tags into my place format ----------

const RULES = [
  { test: (t) => t.tourism === "museum", tags: ["museum", "indoors", "history"], mins: 90 },
  { test: (t) => t.tourism === "gallery", tags: ["art", "indoors"], mins: 60 },
  { test: (t) => t.tourism === "viewpoint", tags: ["views", "outdoors", "photography"], mins: 30 },
  { test: (t) => t.tourism === "zoo" || t.tourism === "aquarium", tags: ["nature", "family"], mins: 150 },
  { test: (t) => t.tourism === "theme_park", tags: ["family"], mins: 240 },
  { test: (t) => t.historic === "castle" || t.historic === "fort", tags: ["history", "architecture", "views"], mins: 90 },
  { test: (t) => ["monument", "memorial", "ruins", "archaeological_site"].includes(t.historic), tags: ["history", "photography"], mins: 40 },
  { test: (t) => t.amenity === "place_of_worship", tags: ["faith", "architecture", "history"], mins: 40 },
  { test: (t) => t.leisure === "park" || t.leisure === "garden", tags: ["outdoors", "nature", "relaxing"], mins: 75 },
  { test: (t) => t.natural === "beach" || t.leisure === "beach_resort", tags: ["beach", "outdoors", "relaxing"], mins: 120 },
  { test: (t) => t.amenity === "marketplace", tags: ["food", "market", "shopping"], mins: 45 },
  { test: (t) => t.amenity === "restaurant" || t.amenity === "cafe", tags: ["food"], mins: 75 },
  { test: (t) => t.amenity === "theatre" || t.amenity === "arts_centre", tags: ["culture", "art", "music"], mins: 120 },
  { test: (t) => t.tourism === "attraction", tags: ["sightseeing"], mins: 60 },
];

function toPlace(el, key) {
  const t = el.tags || {};
  const name = t["name:en"] || t.name;
  const lat = el.lat ?? el.center?.lat;
  const lng = el.lon ?? el.center?.lon;
  if (!name || lat === undefined || lng === undefined) return null;

  const rule = RULES.find((r) => r.test(t));
  if (!rule) return null;
  const tags = [...rule.tags];
  if (t["diet:vegetarian"] === "yes" || t["diet:vegetarian"] === "only") tags.push("vegetarian");
  if (t["diet:vegan"] === "yes" || t["diet:vegan"] === "only") tags.push("vegan");
  if (t["diet:halal"] === "yes" || t["diet:halal"] === "only") tags.push("halal");
  if (t.fee === "no") tags.push("free");

  // Places with a Wikipedia or Wikidata link are usually the well-known ones
  let popularity = 0.45;
  if (t.wikipedia) popularity += 0.3;
  if (t.wikidata) popularity += 0.1;
  if (t.tourism === "attraction" || t.tourism === "museum") popularity += 0.05;

  return {
    id: `${key}-${el.type[0]}${el.id}`,
    name,
    lat,
    lng,
    tags: [...new Set(tags)],
    price: t.fee === "no" ? 0 : null, // OpenStreetMap rarely has prices
    mins: rule.mins,
    hours: null, // opening_hours strings are too varied to trust yet
    popularity: Math.min(popularity, 0.95),
    stepFree: t.wheelchair === "yes" ? true : t.wheelchair === "no" ? false : undefined,
    source: "OpenStreetMap",
  };
}

function overpassQuery([lat, lng], radius) {
  const around = `(around:${radius},${lat},${lng})`;
  return `[out:json][timeout:25];
(
  nwr["tourism"~"^(attraction|museum|gallery|viewpoint|zoo|aquarium|theme_park)$"]["name"]${around};
  nwr["historic"~"^(castle|fort|monument|memorial|ruins|archaeological_site)$"]["name"]["wikidata"]${around};
  nwr["leisure"~"^(park|garden|beach_resort)$"]["name"]["wikidata"]${around};
  nwr["natural"="beach"]["name"]${around};
  nwr["amenity"="marketplace"]["name"]${around};
  nwr["amenity"="place_of_worship"]["name"]["wikidata"]${around};
  nwr["amenity"~"^(theatre|arts_centre)$"]["name"]["wikidata"]${around};
  nwr["amenity"~"^(restaurant|cafe)$"]["name"]["diet:vegetarian"]${around};
  nwr["amenity"~"^(restaurant|cafe)$"]["name"]["wikidata"]${around};
);
out center tags 400;`;
}

// Loads places for a searched city and saves the destination so trips can use it.
// Sample cities are returned as they are.
export async function prepareDestination(city) {
  if (city.sample) return city.key;
  if (getDestination(city.key)) return city.key;

  const data = await fetchJson(OVERPASS_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: "data=" + encodeURIComponent(overpassQuery(city.centre, 7000)),
  });

  const seen = new Set();
  const places = [];
  for (const el of data.elements || []) {
    const place = toPlace(el, city.key);
    if (!place || seen.has(place.name.toLowerCase())) continue;
    seen.add(place.name.toLowerCase());
    places.push(place);
  }
  places.sort((a, b) => b.popularity - a.popularity);

  if (places.length < 3) {
    throw new Error(`Only found ${places.length} places for ${city.name}`);
  }

  saveSearchedDestination(city.key, {
    name: city.name,
    country: city.country,
    currency: "GBP",
    centre: city.centre,
    checked: new Date().toISOString().slice(0, 10),
    source: "OpenStreetMap",
    places: places.slice(0, 80),
  });
  return city.key;
}
