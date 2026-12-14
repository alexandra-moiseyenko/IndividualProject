// The chat on the home page. It turns a message like
// "5 days in Tokyo from 3 April for 2 of us, about £1500" into the trip sentence.
// Messages go to my server first. Until that exists, the rules below read the
// message in the browser, so the chat still works for the demo.

import { sendChat } from "./api.js";
import { toIso, parseDate } from "./planner.js";

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const NUMBER_WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, a: 1 };

function toNumber(word) {
  return NUMBER_WORDS[word] ?? Number(word);
}

// The next time this day and month come round (this year or next)
function upcoming(day, monthIndex, year) {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  let date = new Date(year || today.getFullYear(), monthIndex, day);
  if (!year && date < today) date = new Date(today.getFullYear() + 1, monthIndex, day);
  return date;
}

function findDate(text) {
  const month = "(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\\.?";
  let m = text.match(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?${month}(?:\\s+(\\d{4}))?`, "i"));
  if (m) return upcoming(Number(m[1]), MONTHS.indexOf(m[2].toLowerCase()), m[3] && Number(m[3]));
  m = text.match(new RegExp(`\\b${month}\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(\\d{4}))?`, "i"));
  if (m) return upcoming(Number(m[2]), MONTHS.indexOf(m[1].toLowerCase()), m[3] && Number(m[3]));
  m = text.match(/\b(\d{4})-(\d{2})-(\d{2})\b/);
  if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  m = text.match(/\b(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\b/); // UK style day/month
  if (m) return upcoming(Number(m[1]), Number(m[2]) - 1, m[3] && Number(m[3].length === 2 ? "20" + m[3] : m[3]));
  if (/\bnext week\b/i.test(text)) {
    const d = new Date();
    d.setDate(d.getDate() + ((8 - d.getDay()) % 7 || 7));
    return d;
  }
  if (/\b(this|next) weekend\b/i.test(text)) {
    const d = new Date();
    d.setDate(d.getDate() + ((5 - d.getDay() + 7) % 7 || 7));
    return d;
  }
  return null;
}

const STOP_WORDS = "for|from|on|with|in|to|next|this|around|about|during|starting|between|and|by|over|at|me|my|go|going|travel|travelling";

function findPlace(text) {
  const pattern = new RegExp(`\\b(?:to|in|visit|visiting|see)\\s+((?:(?!(?:${STOP_WORDS})\\b)[\\p{L}'.-]+\\s?){1,4})`, "giu");
  for (const m of text.matchAll(pattern)) {
    const place = m[1].trim().replace(/[.,]$/, "");
    // skip things like "to spend" or "in a week"
    if (place && !/^(spend|plan|a|an|the|see|visit|somewhere|days?|weeks?)$/i.test(place)) return place;
  }
  return null;
}

export function readTripMessage(text) {
  const out = {};
  const lower = text.toLowerCase();

  out.place = findPlace(text);

  let m = lower.match(/\b(\d+|one|two|three|four|five|six|seven|eight|nine|ten|a)\s*(?:-\s*)?(day|night|week)s?\b/);
  if (m) {
    const n = toNumber(m[1]);
    out.days = m[2] === "week" ? n * 7 : m[2] === "night" ? n + 1 : n;
  }

  if (!out.days && /\bweekend\b/.test(lower)) out.days = 3;

  const start = findDate(text);
  if (start) out.start = toIso(start);

  m = lower.match(/\b(\d+|one|two|three|four|five|six|seven|eight|nine|ten)\s*(?:people|persons|travellers|travelers|adults|friends|of us)\b/) || lower.match(/\bfor\s+(\d+|two|three|four|five|six)\b(?!\s*(?:day|night|week))/);
  if (m) out.travellers = toNumber(m[1]);
  else if (/\b(solo|alone|just me|by myself)\b/.test(lower)) out.travellers = 1;
  else if (/\b(couple|my partner|my boyfriend|my girlfriend|my husband|my wife)\b/.test(lower)) out.travellers = 2;

  m = text.match(/[££$]\s?(\d[\d,]*)/) || lower.match(/(\d[\d,]*)\s*(?:euros?|eur|pounds|gbp|dollars|usd|budget)\b/) || lower.match(/budget (?:of|is)?\s*(\d[\d,]*)/);
  if (m) out.budget = Number(m[1].replace(/,/g, ""));

  return out;
}

export function setupIntroChat({ fillTrip, resolveCity, rememberCities, submit }) {
  const log = document.getElementById("intro-chat-log");
  const form = document.getElementById("intro-chat-form");
  const input = document.getElementById("intro-chat-input");
  const status = document.getElementById("intro-chat-status");
  const suggestions = document.getElementById("intro-suggestions");
  const known = {}; // what I've understood so far across messages

  function say(text, who = "bot") {
    const div = document.createElement("div");
    div.className = `msg msg--${who}`;
    const p = document.createElement("p");
    p.textContent = text;
    div.append(p);
    log.append(div);
    log.scrollTop = log.scrollHeight;
  }

  function showSuggestions(items) {
    suggestions.innerHTML = "";
    for (const item of items) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "button button--small button--quiet";
      b.textContent = item.label;
      b.addEventListener("click", item.action || (() => handle(item.label)));
      suggestions.append(b);
    }
  }

  const fmt = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long" });

  async function localReply(text) {
    const found = readTripMessage(text);
    const understood = [];

    if (found.place) {
      const city = await resolveCity(found.place);
      if (city) {
        known.city = city;
        rememberCities([city]);
        fillTrip({ destinationLabel: city.label });
        understood.push(city.label);
      } else {
        say(`I couldn't find a place called "${found.place}". Could you check the spelling?`);
      }
    }

    if (found.start) known.start = found.start;
    if (found.days) known.days = found.days;
    if (known.start) {
      const end = parseDate(known.start);
      end.setDate(end.getDate() + (known.days || 3) - 1);
      fillTrip({ start: known.start, end: toIso(end) });
      if (found.start || found.days) understood.push(`${fmt.format(parseDate(known.start))} to ${fmt.format(end)}`);
    } else if (found.days) {
      understood.push(`${found.days} ${found.days === 1 ? "day" : "days"}`);
    }

    if (found.travellers) {
      known.travellers = found.travellers;
      fillTrip({ travellers: found.travellers });
      understood.push(`${found.travellers} ${found.travellers === 1 ? "traveller" : "travellers"}`);
    }
    if (found.budget) {
      known.budget = found.budget;
      fillTrip({ budget: found.budget });
      understood.push(`about £${found.budget}`);
    }

    const missing = [];
    if (!known.city) missing.push("where you're going");
    if (!known.start) missing.push(known.days ? "the date you leave" : "when you're going");
    if (!known.travellers) missing.push("how many people are going");
    if (!known.budget) missing.push("roughly what you want to spend");

    if (!understood.length) {
      say("I didn't catch any trip details there. Try something like \"a week in Kyoto from 10 May for 2, around £2000\".");
      return;
    }

    let reply = `Got it: ${understood.join(", ")}. I've put that into the sentence.`;
    if (missing.length) reply += ` Could you also tell me ${missing.join(", ").replace(/, ([^,]*)$/, " and $1")}?`;
    else reply += " That's everything I need. Check the details, then continue when you're ready.";
    say(reply);

    showSuggestions(
      missing.length
        ? []
        : [{ label: "Continue", action: () => submit() }],
    );
  }

  const history = [];

  // Applies trip details sent back by the assistant
  async function useServerTrip(trip) {
    if (!trip) return;
    if (trip.destination) {
      const city = await resolveCity(trip.destination);
      if (city) {
        known.city = city;
        rememberCities([city]);
        fillTrip({ destinationLabel: city.label });
      }
    }
    if (trip.origin) fillTrip({ origin: trip.origin });
    if (trip.start) known.start = trip.start;
    if (trip.travellers) known.travellers = trip.travellers;
    if (trip.budget) known.budget = trip.budget;
    fillTrip({ start: trip.start, end: trip.end, travellers: trip.travellers, budget: trip.budget });
    const ready = known.city && known.start && known.travellers && known.budget;
    showSuggestions(ready ? [{ label: "Continue", action: () => submit() }] : []);
  }

  // Keeps what they typed, so the search on the next page can take it into account
  function keepNote(text) {
    const notes = JSON.parse(sessionStorage.getItem("tt.introNotes") || "[]");
    notes.push(text.slice(0, 300));
    sessionStorage.setItem("tt.introNotes", JSON.stringify(notes.slice(-6)));
  }

  async function handle(text) {
    keepNote(text);
    say(text, "me");
    input.value = "";
    input.disabled = true;
    const waiting = document.createElement("div");
    waiting.className = "msg msg--bot msg--waiting";
    waiting.textContent = "Thinking...";
    log.append(waiting);

    const surveyOn = document.getElementById("survey-on")?.checked;
    const context = { today: new Date().toISOString().slice(0, 10), form_so_far: { ...known, city: known.city?.label }, study_mode: surveyOn ? "survey" : "trip-only" };
    const result = await sendChat({ stage: "intake", message: text, history: history.slice(-12), context });
    waiting.remove();

    if (result.data) {
      status.textContent = "Connected to the assistant.";
      say(result.data.reply);
      history.push({ role: "user", text }, { role: "bot", text: result.data.reply });
      await useServerTrip(result.data.trip);
    } else {
      status.textContent = result.error ? "The assistant had a problem, so I'm reading your message myself." : "Assistant offline, so I'm reading your message myself.";
      if (result.error) say(result.error);
      await localReply(text);
    }
    input.disabled = false;
    input.focus();
  }

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const text = input.value.trim();
    if (text) handle(text);
  });

  say("Hi! Where are you thinking of going? Tell me the place, dates, who's coming and your budget, and I'll set up the trip.");
  showSuggestions([
    { label: "A weekend in Paris for 2, about £700" },
    { label: "10 days in Tokyo from 3 April, solo, £2500" },
  ]);
}
