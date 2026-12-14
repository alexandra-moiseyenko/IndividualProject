// The three results tabs on the workspace: flights and hotels, things to do, and good to know.
// All three searches start together when the page opens and each tab fills in as soon as
// its own answer comes back. Results are saved on the trip, so opening it again doesn't
// search again unless the trip details change or the traveller presses "Search again".

import { searchTrip, prefetchSearch, weatherLabel } from "./api.js";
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

// What gets sent to the server. Preferences only go when the survey is on,
// so the with-survey and trip-only versions stay separate for the study.
export function searchPayload(trip, dest, refresh = false) {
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
    // which study version this trip is in, for the timing log (the server ignores it otherwise)
    study_mode: trip.surveyOn ? (trip.skippedSurvey ? "survey-skipped" : "survey") : "trip-only",
  };
}

// Starts searches before the workspace opens. The server keeps the answers,
// so when the workspace asks for the same search it's already done or on its way.
// mode is for the timing log when the study version isn't settled yet
export function startSearchesEarly(trip, dest, kinds, mode) {
  for (const kind of kinds) prefetchSearch(kind, { ...searchPayload(trip, dest), ...(mode && { study_mode: mode }) });
}

export function setupResults({ trip, dest, save, forecast }) {
  const $ = (id) => document.getElementById(id);
  const state = { view: "plan", loading: {} };
  const payload = (refresh = false) => searchPayload(trip, dest, refresh);

  // Chat notes are left out of the key, so chatting doesn't start a new search by itself
  function tripKey() {
    const { notes, refresh, study_mode, ...rest } = payload();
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
    tabs.forEach((b) => {
      b.setAttribute("aria-selected", String(b.dataset.view === view));
      b.tabIndex = b.dataset.view === view ? 0 : -1;
    });
    const results = view !== "plan";
    $("results").scrollTop = 0;
    if (window.matchMedia("(max-width: 760px)").matches) document.getElementById("view-tabs").scrollIntoView({ block: "start" });
    $("ws-grid").classList.toggle("ws-grid--results", results);
    $("results").hidden = !results;
    $("itinerary").hidden = results;
    document.querySelector(".map-panel").hidden = results;
    $("plan-tabs").hidden = results;
    if (results) render();
    else window.dispatchEvent(new Event("resize")); // lets Leaflet redraw the map at its size
  }

  const tabs = [...document.querySelectorAll("#view-tabs [data-view]")];
  tabs.forEach((b, i) => {
    b.addEventListener("click", () => show(b.dataset.view));
    // left and right arrows move between tabs, as screen reader users expect from a tab list
    b.addEventListener("keydown", (e) => {
      if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
      const next = tabs[(i + (e.key === "ArrowRight" ? 1 : tabs.length - 1)) % tabs.length];
      next.focus();
      show(next.dataset.view);
    });
  });
  tabs.forEach((b) => (b.tabIndex = b.dataset.view === "plan" ? 0 : -1));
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
      // grey cards where the results will go, so the page doesn't look empty while it waits
      const ghost = el("ul", kind === "stay" ? "result-list" : "result-grid");
      ghost.setAttribute("aria-hidden", "true");
      for (let i = 0; i < (kind === "stay" ? 3 : 6); i++) ghost.append(el("li", "result-card result-card--ghost"));
      body.append(ghost);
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
    const parts = [kind === "stay" ? `From ${trip.origin || "London"}` : dest.name, `${trip.travellers} ${trip.travellers === 1 ? "traveller" : "travellers"}`, `${money(trip.budget)} budget`];
    parts.push(trip.surveyOn && trip.prefs ? "using your preferences" : "from trip details only");
    return parts.join(", ") + ".";
  }

  function waitingText(kind) {
    if (kind === "stay") return "Comparing flights and hotels. This takes a few seconds.";
    if (kind === "things") return "Checking Tripadvisor, GetYourGuide, Viator and Reddit for things to do and their prices. This takes about 20 seconds, and the other tabs work in the meantime.";
    return "Reading what travellers say on Reddit, Wikivoyage and gov.uk. This takes about 20 seconds.";
  }

  // ---------- flights and hotels ----------

  function renderStay(body, data) {
    if (data.pick) body.append(pickCard(data.pick));
    if (data.nothing_fits) {
      const parts = [];
      if (data.cheapest_seen.flight) parts.push(`flights from ${money(data.cheapest_seen.flight)}`);
      if (data.cheapest_seen.hotel) parts.push(`hotels from ${money(data.cheapest_seen.hotel)}`);
      body.append(el("p", "results-error", `Nothing fits ${money(trip.budget)}${parts.length ? ` (${parts.join(", ")})` : ""}. Try other dates or a bigger budget.`));
    }

    const flights = data.flights || {};
    const people = trip.travellers === 1 ? "1 traveller" : `all ${trip.travellers} travellers`;
    const fSection = section("Flights", `Return, for ${people}`, flights.links, flights.google_url ? [{ site: "Google Flights", url: flights.google_url }] : []);
    if (flights.error) fSection.append(el("p", "results-error", flights.error));
    else {
      if (flights.note) fSection.append(el("p", "hint", flights.note));
      if (flights.options?.length) fSection.append(shortList(flights.options, flightCard, 3, "result-list"));
      else if (!flights.note) fSection.append(el("p", "hint", "No flights fit. Try the links above."));
    }
    body.append(fSection);

    const hotels = data.hotels || {};
    const nightsCount = Math.round((parseDate(trip.end) - parseDate(trip.start)) / 86400000);
    const hSection = section("Places to stay", `${nightsCount} ${nightsCount === 1 ? "night" : "nights"}, total price`, hotels.links);
    if (hotels.error) hSection.append(el("p", "results-error", hotels.error));
    else if (hotels.note) hSection.append(el("p", "hint", hotels.note));
    else if (!hotels.options?.length) hSection.append(el("p", "hint", "No places to stay fit. Try the links above."));
    else hSection.append(shortList(hotels.options, hotelCard, 4, "result-grid"));
    body.append(hSection);

    const checked = data.searched_at ? ` at ${timeOfDay.format(new Date(data.searched_at * 1000))}` : "";
    body.append(el("p", "hint results-foot", `Prices checked on Google Flights and Google Hotels${checked}. They can change once you click through, so check the total before you pay. There are no sponsored results here, and I don't earn anything from the links.`));
  }

  // Shows the first few and hides the rest behind a button, so the page isn't a wall of cards
  function shortList(items, draw, first, className) {
    const wrap = el("div");
    const list = el("ul", className);
    items.slice(0, first).forEach((item) => list.append(draw(item)));
    wrap.append(list);
    if (items.length > first) {
      const more = el("button", "button button--small button--quiet result-more", `Show ${items.length - first} more`);
      more.type = "button";
      more.addEventListener("click", () => {
        items.slice(first).forEach((item) => list.append(draw(item)));
        more.remove();
      });
      wrap.append(more);
    }
    return wrap;
  }

  function pickCard(pick) {
    const card = el("div", "pick" + (pick.tight ? " pick--tight" : ""));
    const top = el("div", "pick__top");
    top.append(el("h3", null, "Best fit"), el("span", "result-card__price", money(pick.cost)));
    card.append(top);
    const parts = [];
    if (pick.flight) parts.push(`${pick.flight.airlines.join(" and ")} flights`);
    if (pick.hotel) parts.push(pick.hotel.name);
    card.append(el("p", null, parts.join(" and ")));
    if (pick.left >= 0) {
      card.append(el("p", "pick__money", `${money(pick.left)} left for food, transport and tickets${pick.tight ? ", which is tight" : ""}.`));
    } else {
      card.append(el("p", "pick__money", `${money(-pick.left)} over your budget.`));
    }
    return card;
  }

  function section(title, note, links = [], more = []) {
    const box = el("section", "result-section");
    const head = el("div", "result-section__head");
    const heading = el("div");
    heading.append(el("h3", null, title));
    if (note) heading.append(el("p", "hint", note));
    head.append(heading);
    const all = [...(links || []), ...more].filter((l) => l.url && l.url.startsWith("https://"));
    if (all.length) {
      const row = el("p", "result-section__links");
      row.append("Compare on ");
      all.forEach((l, i) => {
        if (i) row.append(i === all.length - 1 ? " or " : ", ");
        row.append(link(l.url, l.site));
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
    if (f.labels?.length) top.append(el("span", "chip-tag", f.labels[0]));
    top.append(el("span", "result-card__price", money(f.price)));
    li.append(top);
    const stops = f.stops === 0 ? "direct" : `${f.stops} ${f.stops === 1 ? "change" : "changes"}`;
    const each = trip.travellers > 1 ? `, ${money(f.price / trip.travellers)} each` : "";
    li.append(el("p", "hint", `${f.departs} ${f.from_airport} to ${f.arrives} ${f.to_airport}, ${hours(f.minutes)}, ${stops}${each}`));
    for (const w of f.warnings || []) li.append(el("p", "result-card__warn", w));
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
    if (h.rating) bits.push(`${h.rating} out of 5`);
    bits.push(`${money(h.per_night)} a night`);
    if (trip.travellers > 1) bits.push(`${money(h.total / trip.travellers)} each`);
    li.append(el("p", "hint", bits.join(", ")));
    if (h.reasons?.length) li.append(el("p", "result-card__why", h.reasons.slice(0, 2).join(", ")));
    const actions = el("p", "result-card__actions");
    const booking = link(h.booking_url, "Booking.com");
    const site = link(h.website, "Hotel website");
    if (booking) actions.append(booking);
    if (site) actions.append(site);
    li.append(actions);
    return li;
  }

  // ---------- things to do ----------

  function renderThings(body, data) {
    // older saved searches could hold paid tours marked as £0, so those are left out too
    const items = (data.items || []).filter((item) => typeof item.price === "number" && (item.price > 0 || /free/i.test(item.kind || "")));
    if (!items.length) {
      body.append(el("p", "hint", "I couldn't find prices for anything this time. Press Search again, or ask the chat for ideas."));
    } else {
      const list = el("ul", "result-grid");
      for (const item of items) {
        const li = el("li", "result-card");
        const top = el("div", "result-card__top");
        top.append(el("strong", null, item.name));
        top.append(el("span", "result-card__price", item.price === 0 ? "Free" : `${money(item.price)} each`));
        li.append(top);
        if (item.why) li.append(el("p", null, item.why));
        const meta = [item.duration, item.rated].filter(Boolean).join(", ");
        if (meta) li.append(el("p", "hint", meta));
        const a = link(item.url, `Book or read more on ${siteName(item.url)}`);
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

    const facts = (title, rows) => {
      const shown = rows.filter(([, value]) => value);
      if (!shown.length) return null;
      const box = el("section", "result-section");
      box.append(el("h3", null, title));
      const dl = el("dl", "facts");
      for (const [label, value] of shown) dl.append(el("dt", null, label), el("dd", null, value));
      box.append(dl);
      return box;
    };

    const m = data.money || {};
    const moneyBox = facts("Money", [["Currency", m.currency], ["Cards", m.cards], ["Daily cost", m.daily_cost]]);
    if (moneyBox) body.append(moneyBox);

    // Discounts for the groups they picked in the survey come first
    // only the groups they said apply, or all three if they didn't say
    const d = data.discounts || {};
    const who = (trip.surveyOn && trip.prefs?.who) || [];
    const rows = [["Students", d.students, "student"], ["Over 60s", d.over_60s, "senior"], ["Children", d.children, "family"]].filter((r) => !who.length || who.includes(r[2]));
    const discountBox = facts("Discounts", rows.map(([label, value]) => [label, value]));
    if (discountBox) body.append(discountBox);

    if (data.entry) {
      const box = el("section", "result-section");
      box.append(el("h3", null, "Passports and entry"));
      box.append(el("p", null, data.entry));
      box.append(link("https://www.gov.uk/foreign-travel-advice", "Check the latest on gov.uk"));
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
    } else if (typical) {
      box.append(el("p", null, typical));
      box.append(el("p", "hint", "The forecast comes out about 16 days before you go. This is what it's usually like."));
    } else {
      box.append(el("p", "hint", f === null ? "The forecast couldn't load right now." : "The forecast comes out about 16 days before you go."));
    }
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
    if (!list?.length) return document.createDocumentFragment();
    const box = el("details", "sources");
    box.append(el("summary", null, `Where this came from (${list.length} ${list.length === 1 ? "page" : "pages"})`));
    const ul = el("ul");
    for (const s of list) {
      const li = el("li");
      // the search often gives no page title, so show the site and the page path instead of the whole address
      let label = s.title && s.title !== s.url ? s.title : siteName(s.url);
      if (label === siteName(s.url)) {
        try {
          const path = decodeURIComponent(new URL(s.url).pathname).split("/").filter(Boolean).pop();
          if (path) label += `: ${path.replace(/[-_]+/g, " ").replace(/\.\w+$/, "").slice(0, 60)}`;
        } catch {}
      }
      const a = link(s.url, label);
      if (a) li.append(a);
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
