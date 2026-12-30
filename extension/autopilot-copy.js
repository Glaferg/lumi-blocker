"use strict";
/* Autopilot words. Each nudge: under 25 words, warm, one physical thing to do. */
(function (root) {
  const COPY = {
    due: { title: "Time for a short break", line: "You've kept a lovely rhythm. Stand up, stretch your arms high, and fill a glass of water." },
    fading: { title: "A good moment to pause", line: "Your mind has done good work. Step away, roll your shoulders, and look out a window." },
    again: { title: "Break whenever you like", line: "When you're ready, stand up and take a few slow steps around the room." },
    onBreak: { title: "On a break", line: "Away from the screen is best. Take a short walk and come back when the timer ends." },
    back: { title: "Welcome back", line: "Take one slow breath, then pick up right where you left off." },
    take: rest => "Start a " + rest + "-minute break",
    skip: "Keep going",
    popupOffer: "Lumi suggests a short break. Stand up and stretch.",
    popupOfferRhythm: "Your scheduled break is now!",
    popupOnBreak: "On a break. A short walk away from the screen is perfect.",
    dueRhythm: { title: "Your scheduled break is now!", line: "Stand up, stretch your arms high, and fill a glass of water." }
  };
  if (typeof module !== "undefined" && module.exports) module.exports = COPY;
  else root.AutopilotCopy = COPY;
})(typeof globalThis !== "undefined" ? globalThis : this);
