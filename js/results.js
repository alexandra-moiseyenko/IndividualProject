// The three results tabs on the workspace: flights and hotels, things to do, and good to know.
// All three searches start together when the page opens and each tab fills in as soon as
// its own answer comes back. Results are saved on the trip, so opening it again doesn't
// search again unless the trip details change or the traveller presses "Search again".

import { searchTrip, weatherLabel } from "./api.js";
import { parseDate } from "./planner.js";

const KINDS = ["stay", "things", "guide"];
const TITLES = {
  stay: "Flights and hotels",
  things: "Things to do",
  guide: "Good to know",
};

const longDate = new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short" });
const timeOfDay = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit" });

const money = (n) => `£${Math.round(n).toLocaleString("en-GB")}`;

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = text;
  return node;
}

function link(url, text) {
  if (typeof url !== "string" || !url.startsWith("https://")) return null;
  const a = el("a", "result-link", text);
  a.href = url;
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  return a;
}

function hours(mins) {
  if (!mins) return "";
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return h ? `${h}h${m ? ` ${m}m` : ""}` : `${m}m`;
}

function siteName(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

export function setupResults({ trip, dest, save, forecast }) {
  const $ = (id) => document.getElementById(id);
  const state = { view: "plan", loading: {} };

  // What gets sent to the server. Preferences only go when the survey is on,
  // so the with-survey and trip-only versions stay separate for the study.
  function payload(refresh = false) {
    return {
      destination: dest.name,
      country: dest.country || null,
      origin: trip.origin || "London",
      start: trip.start,
      end: trip.end,
      travellers: trip.travellers,
      budget: trip.budget,
      preferences: trip.surveyOn ? trip.prefs : null,
      notes: trip.notes || [],
      refresh,
    };
  }

  // Chat notes are left out of the key, so chatting doesn't start a new search by itself
  function tripKey() {
    const { notes, refresh, ...rest } = payload();
    return JSON.stringify(rest);
  }

  if (!trip.search || trip.search.key !== tripKey()) trip.search = { key: tripKey() };

  async function run(kind, refresh = false) {
    state.loading[kind] = true;
    updateTabState(kind);
    if (state.view === kind) render();

    const result = await searchTrip(kind, payload(refresh));
    state.loading[kind] = false;
    if (result.data) trip.search[kind] = { data: result.data };
    else if (result.offline) trip.search[kind] = { error: "The search needs my server running. Start the backend and press Search again." };
    else trip.search[kind] = { error: result.error };

    save();
    updateTabState(kind);
    if (state.view === kind) render();
  }

  function updateTabState(kind) {
    const box = $(`state-${kind}`);
    const saved = trip.search[kind];
    box.className = "view-tabs__state";
    if (state.loading[kind]) {
      box.textContent = "searching";
      box.classList.add("view-tabs__state--busy");
    } else if (saved?.error) {
      box.textContent = "problem";
      box.classList.add("view-tabs__state--error");
    } else if (saved?.data) {
      box.textContent = "ready";
      box.classList.add("view-tabs__state--done");
    } else {
      box.textContent = "";
    }
  }

  // ---------- switching views ----------

  function show(view) {
    state.view = view;
    document.querySelectorAll("#view-tabs [data-view]").forEach((b) => b.setAttribute("aria-selected", String(b.dataset.view === view)));
    const results = view !== "plan";
    $("ws-grid").classList.toggle("ws-grid--results", results);
    $("results").hidden = !results;
    $("itinerary").hidden = results;
    document.querySelector(".map-panel").hidden = results;
    $("plan-tabs").hidden = results;
    if (results) render();
    else window.dispatchEvent(new Event("resize")); // lets Leaflet redraw the map at its size
  }

  document.querySelectorAll("#view-tabs [data-view]").forEach((b) => b.addEventListener("click", () => show(b.dataset.view)));
  $("results-refresh").addEventListener("click", () => {
    if (state.view !== "plan" && !state.loading[state.view]) run(state.view, true);
  });

  // ---------- drawing ----------

  function render() {
    const kind = state.view;
    if (kind === "plan") return;
    const body = $("results-body");
    body.innerHTML = "";
    $("results-title").textContent = TITLES[kind];
    $("results-refresh").disabled = Boolean(state.loading[kind]);

    const saved = trip.search[kind];
    $("results-sub").textContent = subtitle(kind, saved);

    if (state.loading[kind]) {
      body.append(el("p", "results-wait", waitingText(kind)));
      return;
    }
    if (saved?.error) {
      body.append(el("p", "results-error", saved.error));
      if (kind === "guide") body.append(weatherSection(null));
      return;
    }
    if (!saved?.data) {
      body.append(el("p", "results-wait", "Nothing searched yet. Press Search again to look."));
      return;
    }
    if (kind === "stay") renderStay(body, saved.data);
    if (kind === "things") renderThings(body, saved.data);
    if (kind === "guide") renderGuide(body, saved.data);
  }

  function subtitle(kind, saved) {
    const from = trip.origin || "London";
    const people = `${trip.travellers} ${trip.travellers === 1 ? "traveller" : "travellers"}`;
    const base = kind === "stay" ? `Return from ${from} for ${people}, within your ${money(trip.budget)} budget.` : `For ${people} in ${dest.name}, within your ${money(trip.budget)} budget.`;
    const mode = trip.surveyOn ? " Picked using your preferences." : " Picked from your trip details only.";
    const at = saved?.data?.searched_at ? ` Searched at ${timeOfDay.format(new Date(saved.data.searched_at * 1000))}.` : "";
    return base + mode + at;
  }

  function waitingText(kind) {
    if (kind === "stay") return "Comparing flights and hotels from Google Flights and Google Hotels. This usually takes 10 to 20 seconds.";
    if (kind === "things") return "Looking through Tripadvisor, GetYourGuide, Viator and Reddit for things to do. This can take up to a minute.";
    return "Reading what travellers say on Reddit, Wikivoyage and gov.uk. This can take up to a minute.";
  }

  // ---------- flights and hotels ----------

  function renderStay(body, data) {
    if (data.pick) body.append(pickCard(data.pick));
    if (data.nothing_fits) {
      const parts = [];
      if (data.cheapest_seen.flight) parts.push(`the cheapest flight was ${money(data.cheapest_seen.flight)}`);
      if (data.cheapest_seen.hotel) parts.push(`the cheapest stay was ${money(data.cheapest_seen.hotel)}`);
      body.append(el("p", "results-error", `Nothing I found fits a budget of ${money(trip.budget)}${parts.length ? `: ${parts.join(" and ")}` : ""}. Try other dates, fewer nights or a bigger budget.`));
    }
    if (data.removed_over_budget) {
      body.append(el("p", "hint", `I left out ${data.removed_over_budget} ${data.removed_over_budget === 1 ? "option" : "options"} that would take you over budget.`));
    }

    // flights
    const flights = data.flights || {};
    const fSection = section("Flights", flights.links, flights.google_url ? [{ site: "Google Flights", url: flights.google_url }] : []);
    if (flights.error) fSection.append(el("p", "results-error", flights.error));
    else if (flights.note) fSection.append(el("p", "hint", flights.note));
    else if (!flights.options?.length) fSection.append(el("p", "hint", "No flights came back that fit. Try the links above to search the sites directly."));
    else {
      if (flights.price_level) fSection.append(el("p", "hint", `Google says prices for these dates are ${flights.price_level}${flights.typical_range ? `, usually ${money(flights.typical_range[0])} to ${money(flights.typical_range[1])}` : ""}.`));
      const list = el("ul", "result-list");
      for (const f of flights.options) list.append(flightCard(f));
      fSection.append(list);
    }
    body.append(fSection);

    // hotels
    const hotels = data.hotels || {};
    const hSection = section("Places to stay", hotels.links);
    if (hotels.error) hSection.append(el("p", "results-error", hotels.error));
    else if (hotels.note) hSection.append(el("p", "hint", hotels.note));
    else if (!hotels.options?.length) hSection.append(el("p", "hint", "No hotels came back that fit. Try the links above to search the sites directly."));
    else {
      const list = el("ul", "result-grid");
      for (const h of hotels.options) list.append(hotelCard(h));
      hSection.append(list);
    }
    body.append(hSection);

    body.append(el("p", "hint results-foot", "Prices come from Google Flights and Google Hotels, which compare Booking.com, Expedia, Trip.com, the airlines and others. They change often, so check them on the site before booking."));
  }

  function pickCard(pick) {
    const card = el("div", "pick" + (pick.tight ? " pick--tight" : ""));
    card.append(el("h3", null, "Best fit for your budget"));
    const lines = [];
    if (pick.flight) lines.push(`${pick.flight.airlines.join(" and ")} flights, ${money(pick.flight.price)}`);
    if (pick.hotel) lines.push(`${pick.hotel.name}, ${money(pick.hotel.total)} for the stay`);
    card.append(el("p", null, lines.join(" + ")));
    const left = pick.left >= 0 ? `${money(pick.cost)} in total, leaving ${money(pick.left)} for food, getting around and tickets.` : `${money(pick.cost)} in total, which is ${money(-pick.left)} over your budget.`;
    card.append(el("p", "pick__money", left));
    if (pick.tight && pick.left >= 0) card.append(el("p", "pick__warn", `That's tight. I'd allow about ${money(pick.daily_need)} for ${trip.travellers === 1 ? "you" : "your group"} over the trip, so a cheaper hotel might be worth it.`));
    return card;
  }

  function section(title, links = [], more = []) {
    const box = el("section", "result-section");
    const head = el("div", "result-section__head");
    head.append(el("h3", null, title));
    const all = [...(links || []), ...more];
    if (all.length) {
      const row = el("p", "result-section__links");
      row.append("Compare on ");
      all.forEach((l, i) => {
        const a = link(l.url, l.site);
        if (!a) return;
        if (i) row.append(i === all.length - 1 ? " or " : ", ");
        row.append(a);
      });
      head.append(row);
    }
    box.append(head);
    return box;
  }

  function flightCard(f) {
    const li = el("li", "result-card result-card--flight");
    const top = el("div", "result-card__top");
    if (f.logo) {
      const img = el("img", "result-card__logo");
      img.src = f.logo;
      img.alt = "";
      img.loading = "lazy";
      top.append(img);
    }
    top.append(el("strong", null, f.airlines.join(", ") || "Flight"));
    top.append(el("span", "result-card__price", money(f.price)));
    li.append(top);
    const stops = f.stops === 0 ? "direct" : `${f.stops} ${f.stops === 1 ? "change" : "changes"}`;
    li.append(el("p", null, `Out ${f.departs} from ${f.from_airport}, lands ${f.arrives} at ${f.to_airport}. ${hours(f.minutes)}, ${stops}.`));
    li.append(el("p", "hint", `Return price for ${trip.travellers === 1 ? "1 traveller" : `all ${trip.travellers} travellers`}${f.flight_numbers.length ? `. Flights ${f.flight_numbers.join(", ")}` : ""}.`));
    if (f.labels?.length) {
      const tags = el("p", "result-card__tags");
      for (const label of f.labels) tags.append(el("span", "chip-tag", label));
      li.append(tags);
    }
    return li;
  }

  function hotelCard(h) {
    const li = el("li", "result-card result-card--hotel");
    if (h.image) {
      const img = el("img", "result-card__image");
      img.src = h.image;
      img.alt = "";
      img.loading = "lazy";
      li.append(img);
    }
    const top = el("div", "result-card__top");
    top.append(el("strong", null, h.name));
    top.append(el("span", "result-card__price", money(h.total)));
    li.append(top);
    const bits = [];
    if (h.stars) bits.push(`${h.stars} star`);
    if (h.rating) bits.push(`${h.rating}/5${h.reviews ? ` from ${h.reviews.toLocaleString("en-GB")} reviews` : ""}`);
    bits.push(`${money(h.per_night)} a night`);
    li.append(el("p", null, bits.join(", ")));
    if (h.reasons?.length) li.append(el("p", "result-card__why", `Why: ${h.reasons.join(", ")}`));
    if (h.compared_sites?.length) li.append(el("p", "hint", `Prices from ${h.compared_sites.join(", ")}`));
    const actions = el("p", "result-card__actions");
    const booking = link(h.booking_url, "Find on Booking.com");
    const site = link(h.website, "Hotel website");
    if (booking) actions.append(booking);
    if (site) actions.append(site);
    li.append(actions);
    return li;
  }

  // ---------- things to do ----------

  function renderThings(body, data) {
    if (data.summary) body.append(el("p", "results-summary", data.summary));
    if (!data.items?.length) {
      body.append(el("p", "hint", "I didn't find anything that fits. Press Search again, or ask the chat for ideas."));
    } else {
      const list = el("ul", "result-grid");
      for (const item of data.items) {
        const li = el("li", "result-card");
        const top = el("div", "result-card__top");
        top.append(el("strong", null, item.name));
        top.append(el("span", "result-card__price", item.price === null ? "Price unknown" : item.price === 0 ? "Free" : `${money(item.price)} each`));
        li.append(top);
        const meta = [item.kind, item.duration, item.area].filter(Boolean).join(", ");
        if (meta) li.append(el("p", "hint", meta));
        if (item.why) li.append(el("p", null, item.why));
        if (item.rated) li.append(el("p", "result-card__why", item.rated));
        const a = link(item.url, `See it on ${siteName(item.url)}`);
        if (a) li.append(a);
        list.append(li);
      }
      body.append(list);
    }
    body.append(sources(data.sources));
  }

  // ---------- good to know ----------

  function renderGuide(body, data) {
    body.append(weatherSection(data.typical_weather));
    body.append(listSection("Getting around", data.getting_around));
    body.append(listSection("Good to know", data.good_to_know));

    const m = data.money || {};
    if (m.currency || m.cards || m.daily_cost) {
      const box = el("section", "result-section");
      box.append(el("h3", null, "Money"));
      const dl = el("dl", "facts");
      for (const [label, value] of [["Currency", m.currency], ["Cards", m.cards], ["Daily cost", m.daily_cost]]) {
        if (!value) continue;
        dl.append(el("dt", null, label), el("dd", null, value));
      }
      box.append(dl);
      body.append(box);
    }

    if (data.entry) {
      const box = el("section", "result-section");
      box.append(el("h3", null, "Passports and entry"));
      box.append(el("p", null, data.entry));
      const gov = link("https://www.gov.uk/foreign-travel-advice", "Check the latest on gov.uk");
      box.append(gov);
      body.append(box);
    }
    body.append(sources(data.sources));
  }

  function weatherSection(typical) {
    const box = el("section", "result-section");
    box.append(el("h3", null, "Weather"));
    const f = forecast();
    const days = [];
    for (let d = parseDate(trip.start); d <= parseDate(trip.end); d.setDate(d.getDate() + 1)) {
      const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
      if (f?.days?.[iso]) days.push([new Date(d), f.days[iso]]);
    }
    if (days.length) {
      const list = el("ul", "forecast");
      for (const [d, w] of days) {
        const li = el("li");
        li.append(el("strong", null, longDate.format(d)));
        li.append(el("span", null, `${weatherLabel(w.code)}, ${Math.round(w.min)}° to ${Math.round(w.max)}°`));
        if (w.rain !== null && w.rain !== undefined) li.append(el("span", "hint", `${w.rain}% chance of rain`));
        list.append(li);
      }
      box.append(list);
      box.append(el("p", "hint", "Forecast from Open-Meteo."));
    } else if (f === null) {
      box.append(el("p", "hint", "The forecast couldn't load right now."));
    } else {
      box.append(el("p", "hint", "The forecast only goes about 16 days ahead, so it isn't out yet for your dates."));
    }
    if (typical) box.append(el("p", null, `Usually at this time of year: ${typical}`));
    return box;
  }

  function listSection(title, items) {
    const box = el("section", "result-section");
    if (!items?.length) return box;
    box.append(el("h3", null, title));
    const list = el("ul", "tips");
    for (const item of items) {
      const li = el("li");
      li.append(el("strong", null, item.title || ""));
      li.append(el("span", null, item.text || ""));
      list.append(li);
    }
    box.append(list);
    return box;
  }

  function sources(list) {
    const box = el("details", "sources");
    if (!list?.length) return box;
    box.append(el("summary", null, `Where this came from (${list.length} ${list.length === 1 ? "page" : "pages"})`));
    const ul = el("ul");
    for (const s of list) {
      const li = el("li");
      const a = link(s.url, s.title || siteName(s.url));
      if (a) li.append(a, el("span", "hint", ` ${siteName(s.url)}`));
      ul.append(li);
    }
    box.append(ul);
    return box;
  }

  // ---------- start ----------

  for (const kind of KINDS) {
    updateTabState(kind);
    if (!trip.search[kind]?.data) run(kind);
  }

  return {
    rerenderWeather: () => state.view === "guide" && render(),
  };
}

// A short version of the results for the chat, so it can answer questions about them
export function searchSummary(trip) {
  const s = trip.search || {};
  const stay = s.stay?.data;
  const things = s.things?.data;
  if (!stay && !things) return null;
  return {
    flights: stay?.flights?.options?.slice(0, 4).map((f) => ({ airlines: f.airlines, price_gbp_total: f.price, departs: f.departs, stops: f.stops, minutes: f.minutes })) ?? null,
    hotels: stay?.hotels?.options?.slice(0, 5).map((h) => ({ name: h.name, total_gbp: h.total, per_night_gbp: h.per_night, rating: h.rating })) ?? null,
    best_fit: stay?.pick ? { cost_gbp: stay.pick.cost, left_gbp: stay.pick.left } : null,
    things_to_do: things?.items?.slice(0, 10).map((t) => ({ name: t.name, price_gbp: t.price, kind: t.kind })) ?? null,
  };
}
