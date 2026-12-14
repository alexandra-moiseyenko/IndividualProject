// Settings I might want to change while building and testing.

export const CONFIG = {
  // Where my FastAPI server will run. The front end calls this for the chat.
  // Until the server exists, the chat falls back to simple commands in chat.js.
  apiBase: "http://localhost:8000/api",

  // Faith and accessibility answers count as special category data.
  // These questions stay hidden until the University confirms the lawful basis.
  showSensitiveQuestions: false,

  // Longest trip the prototype will plan.
  maxDays: 7,

  // Planning rules used by the rule check.
  dayStart: "09:30",
  latestFinish: "22:30",
  walkingKmh: 4.5,
  transitKmh: 18,
  walkLimitKm: 2.5, // anything further is treated as a public transport leg
  transitWaitMins: 10,
  transitFare: 2, // per person per public transport leg, a rough guess

  // How far over budget a plan can go before it gets flagged (0.05 = 5%).
  budgetTolerance: 0.05,
};
