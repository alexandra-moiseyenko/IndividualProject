// Sample place data for the guest prototype.
// Prices are in pounds (converted from my euro estimates at about 0.86).
// These are real places but the prices, durations and opening hours are my own
// rough estimates for testing. They have not been checked against official sites yet,
// so `checked` is null and the workspace says so. A price of null means "unknown".
//
// hours: { open, close, closed: [days] } where days use JS numbering (0 = Sunday)
// tags are what the planner matches against survey interests.

export const DESTINATIONS = {
  lisbon: {
    name: "Lisbon",
    country: "Portugal",
    currency: "GBP",
    centre: [38.7223, -9.1393],
    checked: null,
    places: [
      { id: "lis-belem-tower", name: "Belém Tower", lat: 38.6916, lng: -9.216, tags: ["history", "architecture", "views"], price: 7, mins: 60, hours: { open: "10:00", close: "18:30", closed: [1] }, popularity: 0.9, stepFree: false },
      { id: "lis-jeronimos", name: "Jerónimos Monastery", lat: 38.6979, lng: -9.2068, tags: ["history", "architecture", "faith"], price: 10, mins: 90, hours: { open: "09:30", close: "18:00", closed: [1] }, popularity: 0.9, stepFree: true },
      { id: "lis-pasteis", name: "Pastéis de Belém", lat: 38.6975, lng: -9.2032, tags: ["food", "sweet", "vegetarian"], price: 5, mins: 30, hours: { open: "08:00", close: "23:00", closed: [] }, popularity: 0.85, stepFree: true },
      { id: "lis-timeout", name: "Time Out Market", lat: 38.7069, lng: -9.1459, tags: ["food", "vegetarian", "vegan", "nightlife"], price: 17, mins: 75, hours: { open: "10:00", close: "23:59", closed: [] }, popularity: 0.8, stepFree: true },
      { id: "lis-castle", name: "São Jorge Castle", lat: 38.7139, lng: -9.1335, tags: ["history", "views"], price: 13, mins: 90, hours: { open: "09:00", close: "21:00", closed: [] }, popularity: 0.9, stepFree: false },
      { id: "lis-senhora-monte", name: "Miradouro da Senhora do Monte", lat: 38.7193, lng: -9.1327, tags: ["views", "outdoors", "free"], price: 0, mins: 30, hours: null, popularity: 0.6, stepFree: false },
      { id: "lis-alfama", name: "Walk through Alfama", lat: 38.7113, lng: -9.13, tags: ["walking", "culture", "free", "photography"], price: 0, mins: 90, hours: null, popularity: 0.75, stepFree: false },
      { id: "lis-lxfactory", name: "LX Factory", lat: 38.7033, lng: -9.1786, tags: ["shopping", "art", "food"], price: 0, mins: 90, hours: { open: "10:00", close: "22:00", closed: [] }, popularity: 0.6, stepFree: true },
      { id: "lis-oceanario", name: "Oceanário de Lisboa", lat: 38.7636, lng: -9.0938, tags: ["nature", "family", "indoors"], price: 22, mins: 120, hours: { open: "10:00", close: "19:00", closed: [] }, popularity: 0.8, stepFree: true },
      { id: "lis-gulbenkian", name: "Calouste Gulbenkian Museum", lat: 38.7375, lng: -9.1545, tags: ["art", "museum", "indoors", "outdoors"], price: 9, mins: 120, hours: { open: "10:00", close: "18:00", closed: [2] }, popularity: 0.6, stepFree: true },
      { id: "lis-fado", name: "Fado evening in Alfama", lat: 38.7108, lng: -9.1306, tags: ["music", "nightlife", "culture"], price: null, mins: 120, hours: { open: "19:30", close: "23:30", closed: [] }, popularity: 0.7, stepFree: false },
      { id: "lis-tram28", name: "Tram 28 ride", lat: 38.7116, lng: -9.1305, tags: ["sightseeing", "views"], price: 3, mins: 45, hours: { open: "07:00", close: "22:00", closed: [] }, popularity: 0.7, stepFree: false },
    ],
  },

  barcelona: {
    name: "Barcelona",
    country: "Spain",
    currency: "GBP",
    centre: [41.3874, 2.1686],
    checked: null,
    places: [
      { id: "bcn-sagrada", name: "Sagrada Família", lat: 41.4036, lng: 2.1744, tags: ["architecture", "faith", "history"], price: 22, mins: 90, hours: { open: "09:00", close: "18:00", closed: [] }, popularity: 0.95, stepFree: true },
      { id: "bcn-guell", name: "Park Güell", lat: 41.4145, lng: 2.1527, tags: ["architecture", "outdoors", "views"], price: 15, mins: 90, hours: { open: "09:30", close: "19:30", closed: [] }, popularity: 0.85, stepFree: false },
      { id: "bcn-boqueria", name: "La Boqueria market", lat: 41.3817, lng: 2.1716, tags: ["food", "market", "vegetarian", "halal"], price: 13, mins: 60, hours: { open: "08:00", close: "20:30", closed: [0] }, popularity: 0.85, stepFree: true },
      { id: "bcn-gothic", name: "Walk through the Gothic Quarter", lat: 41.3833, lng: 2.1765, tags: ["walking", "history", "free", "photography"], price: 0, mins: 90, hours: null, popularity: 0.8, stepFree: true },
      { id: "bcn-picasso", name: "Picasso Museum", lat: 41.3852, lng: 2.1809, tags: ["art", "museum", "indoors"], price: 13, mins: 90, hours: { open: "10:00", close: "19:00", closed: [1] }, popularity: 0.75, stepFree: true },
      { id: "bcn-barceloneta", name: "Barceloneta beach", lat: 41.3784, lng: 2.1925, tags: ["beach", "outdoors", "free", "relaxing"], price: 0, mins: 120, hours: null, popularity: 0.75, stepFree: true },
      { id: "bcn-montjuic", name: "Montjuïc Castle", lat: 41.3634, lng: 2.166, tags: ["history", "views", "outdoors"], price: 4, mins: 60, hours: { open: "10:00", close: "20:00", closed: [] }, popularity: 0.6, stepFree: false },
      { id: "bcn-batllo", name: "Casa Batlló", lat: 41.3916, lng: 2.1649, tags: ["architecture", "art", "indoors"], price: 30, mins: 75, hours: { open: "09:00", close: "20:00", closed: [] }, popularity: 0.85, stepFree: true },
      { id: "bcn-bunkers", name: "Bunkers del Carmel", lat: 41.4193, lng: 2.1617, tags: ["views", "outdoors", "free", "photography"], price: 0, mins: 45, hours: null, popularity: 0.6, stepFree: false },
      { id: "bcn-born-tapas", name: "Tapas in El Born", lat: 41.3851, lng: 2.1834, tags: ["food", "nightlife", "vegetarian"], price: 22, mins: 90, hours: { open: "18:00", close: "23:30", closed: [] }, popularity: 0.7, stepFree: true },
    ],
  },

  rome: {
    name: "Rome",
    country: "Italy",
    currency: "GBP",
    centre: [41.9028, 12.4964],
    checked: null,
    places: [
      { id: "rom-colosseum", name: "Colosseum", lat: 41.8902, lng: 12.4922, tags: ["history", "architecture"], price: 15, mins: 120, hours: { open: "09:00", close: "18:00", closed: [] }, popularity: 0.95, stepFree: true },
      { id: "rom-forum", name: "Roman Forum", lat: 41.8925, lng: 12.4853, tags: ["history", "outdoors", "walking"], price: null, mins: 90, hours: { open: "09:00", close: "18:00", closed: [] }, popularity: 0.85, stepFree: false },
      { id: "rom-pantheon", name: "Pantheon", lat: 41.8986, lng: 12.4769, tags: ["history", "architecture", "faith"], price: 4, mins: 45, hours: { open: "09:00", close: "19:00", closed: [] }, popularity: 0.9, stepFree: true },
      { id: "rom-trevi", name: "Trevi Fountain", lat: 41.9009, lng: 12.4833, tags: ["sightseeing", "free", "photography"], price: 0, mins: 20, hours: null, popularity: 0.9, stepFree: true },
      { id: "rom-vatican", name: "Vatican Museums", lat: 41.9065, lng: 12.4536, tags: ["art", "museum", "faith", "indoors"], price: 17, mins: 180, hours: { open: "08:00", close: "19:00", closed: [0] }, popularity: 0.9, stepFree: true },
      { id: "rom-trastevere", name: "Dinner in Trastevere", lat: 41.8897, lng: 12.47, tags: ["food", "nightlife", "vegetarian"], price: 26, mins: 90, hours: { open: "19:00", close: "23:30", closed: [] }, popularity: 0.75, stepFree: false },
      { id: "rom-borghese", name: "Villa Borghese gardens", lat: 41.9128, lng: 12.4852, tags: ["outdoors", "nature", "free", "relaxing"], price: 0, mins: 90, hours: null, popularity: 0.6, stepFree: true },
      { id: "rom-campo", name: "Campo de' Fiori market", lat: 41.8956, lng: 12.4722, tags: ["food", "market", "vegetarian"], price: 9, mins: 45, hours: { open: "07:30", close: "14:00", closed: [0] }, popularity: 0.6, stepFree: true },
      { id: "rom-gianicolo", name: "Gianicolo Hill viewpoint", lat: 41.8915, lng: 12.4614, tags: ["views", "outdoors", "free"], price: 0, mins: 40, hours: null, popularity: 0.5, stepFree: false },
      { id: "rom-testaccio", name: "Testaccio Market", lat: 41.8771, lng: 12.4757, tags: ["food", "market", "vegetarian", "vegan"], price: 10, mins: 60, hours: { open: "07:00", close: "15:30", closed: [0] }, popularity: 0.5, stepFree: true },
    ],
  },
};

// Cities found through search are saved here with the places loaded for them,
// so a saved trip still opens if the place search is down later.
const SEARCHED_KEY = "tt.destinations";

let cache = null;

function searchedDestinations() {
  if (cache) return cache;
  try {
    cache = JSON.parse(localStorage.getItem(SEARCHED_KEY)) || {};
  } catch {
    cache = {};
  }
  return cache;
}

export function saveSearchedDestination(key, destination) {
  const all = searchedDestinations();
  all[key] = destination;
  localStorage.setItem(SEARCHED_KEY, JSON.stringify(all));
  cache = all;
}

export function getDestination(key) {
  return DESTINATIONS[key] || searchedDestinations()[key] || null;
}

export function getPlace(destinationKey, placeId) {
  const dest = getDestination(destinationKey);
  if (!dest) return null;
  return dest.places.find((p) => p.id === placeId) || null;
}
