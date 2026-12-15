// Side chat. It sends each message to my server first. If the server isn't running
// (or the AI is down) it falls back to a few plain commands handled here,
// so the traveller can still edit the plan.
//
// Commands it understands without the server:
//   remove <place>        swap <place>        add <place>
//   move <place> to day 2 what's free

import { getDestination } from "./data/places.js";
import { sendChat } from "./api.js";
import { saveTrip } from "./store.js";

export function setupChat(actions) {
  const log = document.getElementById("chat-log");
  const form = document.getElementById("chat-form");
  const input = document.getElementById("chat-input");
  const suggestionBox = document.getElementById("chat-suggestions");
  const status = document.getElementById("chat-status");

  // On a phone the chat is under the plan and the map, so a button takes you to it.
  // It's hidden while the chat is on screen.
  const jump = document.getElementById("chat-jump");
  if (jump && "IntersectionObserver" in window) {
    new IntersectionObserver(([entry]) => { jump.hidden = entry.isIntersecting; }).observe(document.getElementById("chat"));
    jump.addEventListener("click", () => {
      form.scrollIntoView({ block: "end" }); // instant, the chat is a long way down on a phone
      input.focus({ preventScroll: true });
    });
  }

  function say(text, who = "bot") {
    const div = document.createElement("div");
    div.className = `msg msg--${who}`;
    const p = document.createElement("p");
    p.textContent = text;
    div.append(p);
    log.append(div);
    log.scrollTop = log.scrollHeight;
  }

  // Lower case and no accents, so "montjuic" finds "Montjuïc"
  const plain = (text) => text.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");

  // Finds the place a message is talking about by counting matching words
  function findPlace(text, pool) {
    const words = plain(text).split(/[^a-z0-9']+/).filter((w) => w.length > 2);
    let best = null;
    let bestScore = 0;
    for (const place of pool) {
      const name = plain(place.name);
      const score = words.filter((w) => name.includes(w)).length;
      if (score > bestScore) {
        best = place;
        bestScore = score;
      }
    }
    return best;
  }

  function dayPlaces(dayIndex) {
    const trip = actions.trip();
    const dest = getDestination(trip.destination);
    return actions.plan().days[dayIndex].stops.map((id) => dest.places.find((p) => p.id === id));
  }

  function localReply(text) {
    const lower = text.toLowerCase();
    const day = actions.currentDay();
    const trip = actions.trip();
    const allPlaces = getDestination(trip.destination).places;
    const today = dayPlaces(day);

    if (/\b(remove|delete|drop|skip)\b/.test(lower)) {
      const place = findPlace(lower, today);
      if (!place) return "I couldn't tell which stop you mean. Use part of its name, like \"remove castle\".";
      actions.removeStop(day, place.id);
      return `Removed ${place.name} from day ${day + 1}. Times and costs are updated.`;
    }

    if (/\b(swap|replace|change)\b/.test(lower)) {
      const place = findPlace(lower, today);
      if (!place) return "Which stop should I swap? Use part of its name, like \"swap the market\".";
      const wantsFree = /\bfree|cheap/.test(lower);
      const options = actions.alternatives(day, 8).filter((o) => !wantsFree || o.place.price === 0);
      if (!options.length) return `I couldn't find anything${wantsFree ? " free" : ""} open that day to swap in.`;
      actions.swapStop(day, place.id, options[0].place.id);
      return `Swapped ${place.name} for ${options[0].place.name}.`;
    }

    const moveMatch = lower.match(/\bmove\b(.+)\bto day (\d+)/);
    if (moveMatch) {
      const place = findPlace(moveMatch[1], today);
      const target = Number(moveMatch[2]) - 1;
      if (!place) return "I couldn't tell which stop to move.";
      if (!actions.moveToDay(day, place.id, target)) return `This trip doesn't have a day ${target + 1}.`;
      return `Moved ${place.name} to day ${target + 1}.`;
    }

    if (/\badd\b/.test(lower)) {
      const inPlan = new Set(actions.plan().days.flatMap((d) => d.stops));
      const place = findPlace(lower, allPlaces);
      if (!place) return "I couldn't find that place in my list for this city.";
      if (inPlan.has(place.id)) return `${place.name} is already in this plan.`;
      actions.addStop(day, place.id);
      return `Added ${place.name} to the end of day ${day + 1}.`;
    }

    if (/\bfree\b/.test(lower)) {
      const free = actions.alternatives(day, 20).filter((o) => o.place.price === 0);
      if (!free.length) return "Nothing free is left that isn't already in your plan.";
      return `Free places not in your plan yet: ${free.map((o) => o.place.name).join(", ")}.`;
    }

    return null; // not one of the simple commands
  }

  const history = [];
  const OFFLINE_HELP = "The assistant isn't running, so I can only handle simple edits for now. Try \"remove\", \"swap\", \"add\" or \"move ... to day 2\" with part of a place name.";

  // The last few things they asked for, which the results search takes into account
  function keepNote(text) {
    const trip = actions.trip();
    trip.notes = [...(trip.notes || []), text.slice(0, 300)].slice(-10);
    saveTrip(trip);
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
    log.scrollTop = log.scrollHeight;

    const result = await sendChat({ stage: "workspace", message: text, history: history.slice(-12), context: actions.context() });
    waiting.remove();

    let reply;
    if (result.data) {
      status.textContent = "Connected to the assistant.";
      actions.applyChanges(result.data.actions);
      reply = result.data.reply;
    } else if (result.error) {
      status.textContent = "The assistant had a problem. Simple edits still work.";
      reply = localReply(text) || `${result.error} You can still edit the plan yourself.`;
    } else {
      status.textContent = "Assistant offline. Simple edits still work.";
      reply = localReply(text) || OFFLINE_HELP;
    }
    say(reply);
    history.push({ role: "user", text }, { role: "bot", text: reply });
    input.disabled = false;
    input.focus();
  }

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const text = input.value.trim();
    if (text) handle(text);
  });

  function refreshSuggestions() {
    suggestionBox.innerHTML = "";
    const today = dayPlaces(actions.currentDay());
    const ideas = [];
    if (today[0]) ideas.push(`Swap ${today[0].name} for something free`);
    const alt = actions.alternatives(actions.currentDay(), 1)[0];
    if (alt) ideas.push(`Add ${alt.place.name}`);
    ideas.push("What's free?");
    // shows the chat can answer general travel questions too, not just edit the plan
    ideas.push(`Do I need cash in ${getDestination(actions.trip().destination).name}?`);
    for (const idea of ideas) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "button button--small button--quiet";
      b.textContent = idea;
      b.addEventListener("click", () => handle(idea));
      suggestionBox.append(b);
    }
  }

  const trip = actions.trip();
  say(
    trip.surveyOn
      ? "Here's a first plan based on your answers. Ask me to swap, add or move anything, or edit it directly."
      : "Here's a first plan based on your destination, dates and budget. Ask me to swap, add or move anything, or edit it directly.",
  );

  return { refreshSuggestions };
}
