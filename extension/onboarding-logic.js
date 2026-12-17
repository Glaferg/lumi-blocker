"use strict";
/*
 * Lumi's welcome interview: the questions, how answers become settings, how much
 * support Lumi suggests, and the words Lumi says. Pure rules, no browser APIs.
 * Voice: first person, calm, short, never judging (same as check-ins and welcome-back).
 */
(function (root) {
  const DECK = (typeof module !== "undefined" && module.exports) ? require("./starter-deck.js") : root.StarterDeck;

  const TOKENS = {
    school: "schoolwork", work: "your work", project: "your project", other: "what matters to you"
  };

  /* kind: single | multi. when(answers) decides whether the screen shows.
   * Questions are about the person, never about a setting. settingsFor infers the rest. */
  const QUESTIONS = [
    {
      id: "purpose", kind: "single",
      prompt: "What would you like my help with?",
      options: [
        { id: "school", label: "Schoolwork", reply: "Lovely. I'll keep your study sites close." },
        { id: "work", label: "Work", reply: "Got it. Let's make room for your work." },
        { id: "project", label: "A project of my own", reply: "That sounds meaningful. I'll help you protect it." },
        { id: "other", label: "Something else", reply: "That's okay. We'll figure it out together." }
      ]
    },
    {
      id: "wander", kind: "multi",
      prompt: "Where does your attention like to wander?",
      sub: "Pick any that sound familiar.",
      reply: "Thank you. Nearly everyone has a few of these.",
      replyNone: "That's fine. Sorting your sites will show us.",
      options: [
        { id: "video", label: "Videos and streaming" },
        { id: "social", label: "Social feeds" },
        { id: "games", label: "Games" },
        { id: "fan", label: "Fan stories, wikis and art" },
        { id: "memes", label: "Memes and forums" },
        { id: "aichat", label: "Chatting with AI characters" },
        { id: "search", label: "Lots of searching" },
        { id: "unsure", label: "Not sure yet", exclusive: true }
      ]
    },
    {
      id: "why", kind: "single",
      prompt: "When you drift, what's usually happening?",
      sub: "Whatever's true is okay.",
      options: [
        { id: "hard", label: "I hit a hard part", points: 0, reply: "That makes sense. Hard parts ask a lot of anyone." },
        { id: "breather", label: "I need a little breather", points: 0, reply: "Breathers are human. We can plan for them." },
        { id: "pulled", label: "Something pulled me away", points: 1, reply: "Links and pings are good at that. I'll watch the door." },
        { id: "restless", label: "I feel restless", points: 1, reply: "Restless energy is real. Shorter stretches can help." },
        { id: "barely", label: "I barely notice it happen", points: 2, reply: "Thank you for saying so. I can gently tap your shoulder." }
      ]
    },
    {
      id: "often", kind: "single",
      prompt: "How often does it happen on a typical day?",
      options: [
        { id: "now", label: "Now and then", points: 0, reply: "Then a light touch will probably do." },
        { id: "few", label: "A few times", points: 1, reply: "That's very common." },
        { id: "again", label: "Again and again", points: 2, reply: "Thank you for being honest. I'll stay close." },
        { id: "hard", label: "Hard to say", points: 0, reply: "No problem. We'll adjust as we go." }
      ]
    },
    {
      id: "after", kind: "single",
      prompt: "After a page closes, what usually happens?",
      options: [
        { id: "back", label: "I go back to {thing}", points: 0, reply: "Wonderful. That's the best case." },
        { id: "again", label: "I open it again", points: 1, reply: "That's a very human habit. I'll be patient." },
        { id: "another", label: "I find another one", points: 2, reply: "Thanks. I can learn to spot the look-alikes." }
      ]
    },
    {
      id: "groove", kind: "single",
      prompt: "When you're in a good groove, how long do you usually go?",
      sub: "Until you want a little break. A guess is fine.",
      options: [
        { id: "10", label: "About 10 minutes", minutes: 10, reply: "A nice short burst. I'll remember that." },
        { id: "15", label: "About 15 minutes", minutes: 15, reply: "A lovely rhythm." },
        { id: "25", label: "About 25 minutes", minutes: 25, reply: "A lovely rhythm." },
        { id: "45", label: "About 45 minutes", minutes: 45, reply: "A lovely rhythm." },
        { id: "60", label: "An hour or more", minutes: 60, reply: "A lovely rhythm." },
        { id: "varies", label: "It changes", minutes: 15, reply: "That's okay. We'll pick a starting point." }
      ]
    },
    {
      id: "return", kind: "single",
      prompt: "Once you've drifted, how easy is it to come back?",
      options: [
        { id: "own", label: "I come back on my own", points: 0, reply: "That's a real strength. I'll stay light." },
        { id: "remind", label: "A little reminder helps me", points: 1, reply: "Then I can offer a quiet one." },
        { id: "hard", label: "It's hard to stop once I start", points: 2, reply: "Thank you for saying so. I'll be gentle, and nearby." },
        { id: "unnoticed", label: "I often don't notice I've drifted", points: 2, reply: "Thank you for saying so. I can tap your shoulder." }
      ]
    },
    {
      id: "reminders", kind: "single",
      prompt: "How do you usually feel about a gentle reminder?",
      options: [
        { id: "help", label: "They usually help", points: 0, reply: "Lovely. I'll keep them soft." },
        { id: "sometimes", label: "Sometimes they help", points: 0, reply: "We'll keep them light, then." },
        { id: "annoy", label: "They tend to annoy me", points: 0, reply: "Of course. I'll stay out of your way." },
        { id: "unsure", label: "I'm not sure yet", points: 0, reply: "That's okay. We'll start light." }
      ]
    },
    {
      id: "popup", kind: "single",
      prompt: "When something pops up, what usually helps you more?",
      options: [
        { id: "gone", label: "Having it gone, so I can start again", reply: "Then I'll take it out of the way, quietly." },
        { id: "pause", label: "A moment to choose, with a kind word", reply: "A kind pause, then. I can do that." }
      ]
    },
    {
      id: "tabs", kind: "single",
      prompt: "When a tempting tab is already open, what helps you most?",
      options: [
        { id: "close", label: "Closing it, so it's out of sight", reply: "Then I'll close it quietly, and you can start fresh." },
        { id: "save", label: "Closing it, but keeping it for later", reply: "Lovely. I'll close it and keep it safe for after." },
        { id: "cover", label: "Leaving it open, with a cover over it", reply: "I can do that. An open tab often tugs a wandering mind back, so closing stays an option anytime." }
      ]
    },
    {
      id: "rabbit", kind: "single",
      prompt: "Does searching sometimes pull you into a rabbit hole?",
      options: [
        { id: "yes", label: "Yes, often", reply: "Thank you. That's a very common path." },
        { id: "sometimes", label: "Now and then", reply: "I'll keep that in mind." },
        { id: "no", label: "Not really", reply: "Okay. That's useful to know." }
      ]
    },
    {
      id: "catch", kind: "single",
      prompt: "Does a brief pause help you catch yourself before you dive in?",
      options: [
        { id: "yes", label: "Yes, a short pause helps", reply: "Lovely. A short breath can be enough." },
        { id: "sometimes", label: "Sometimes it does", reply: "Then I'll keep it brief." },
        { id: "no", label: "I'd rather just keep going", reply: "That's okay. I'll let you go at your own pace." },
        { id: "unsure", label: "I'm not sure yet", reply: "That's okay. We'll start with a brief one." }
      ]
    },
    {
      id: "winding", kind: "single",
      prompt: "When a stretch of work ends, what do you usually do?",
      options: [
        { id: "keep", label: "I stay at the screen and keep going", reply: "That's very common. A soft nudge can help." },
        { id: "getup", label: "I get up or switch off on my own", reply: "Lovely. I'll leave that to you." },
        { id: "varies", label: "It varies", reply: "Okay. I'll start quiet, and you can change it." }
      ]
    },
    /* Moods and breaks (Autopilot preview). S1 picks moods, S2 checks Gamer's teasing,
     * S3 sets the starting rhythm, S4/S4b choose how breaks happen. */
    {
      id: "drive", kind: "single",
      prompt: "What keeps you going during a long study stretch?",
      options: [
        { id: "gamer", label: "A little friendly competition with myself", reply: "Ooh, a challenger. I can keep score." },
        { id: "budget", label: "Seeing exactly how much I've gotten done", reply: "Lovely. I'll help you see your progress." },
        { id: "both", label: "Both. Bring it on.", reply: "Then we'll keep score and track progress." },
        { id: "calm", label: "Just a calm, quiet space", reply: "Calm and quiet it is." }
      ]
    },
    {
      id: "tease", kind: "single",
      when: a => a.drive === "gamer" || a.drive === "both",
      prompt: "Want a loud, playful coach who teases you a little when you slip?",
      options: [
        { id: "fun", label: "Sounds fun", reply: "Game on. I'll cheer loudly." },
        { id: "kind", label: "I'd rather keep it kind", reply: "Kind it is. I'll keep things gentle." }
      ]
    },
    {
      id: "drift", kind: "single",
      prompt: "How long can you usually focus before your mind starts to drift?",
      options: [
        { id: "short", label: "About 20 to 30 minutes", reply: "That's a classic rhythm. We'll start there." },
        { id: "medium", label: "About 30 to 60 minutes", reply: "A lovely stretch. We'll start there." },
        { id: "long", label: "An hour or more", reply: "Long, steady focus. We'll start there." }
      ]
    },
    {
      id: "breaks", kind: "single",
      prompt: "How do you like your breaks?",
      options: [
        { id: "autopilot", label: "Let Lumi suggest them when I start to fade", reply: "I'll watch for that moment and offer one." },
        { id: "rhythm", label: "A steady rhythm", reply: "A steady beat, then." },
        { id: "self", label: "I'll take them myself", reply: "Of course. You know your rhythm." }
      ]
    },
    {
      id: "rhythm", kind: "single",
      when: a => a.breaks === "rhythm",
      prompt: "Do you already have a work and break rhythm you like?",
      options: [
        { id: "pick", label: "Not really, pick one for me", reply: "Happy to. I'll match it to your focus." },
        { id: "25", label: "25 on, 5 off", reply: "A classic. Lovely." },
        { id: "50", label: "50 on, 10 off", reply: "A lovely, steady rhythm." },
        { id: "90", label: "90 on, 20 off", reply: "Long and steady. Lovely." },
        { id: "own", label: "Something else", reply: "You can set the exact numbers in a moment." }
      ]
    }
  ];
  /* S3 answer -> standard rhythm (25/5, 50/10, 90/20). */
  const STANDARD_RHYTHM = { short: [25, 5], medium: [50, 10], long: [90, 20] };

  function questionById(id) { return QUESTIONS.find(q => q.id === id); }
  function optionOf(q, id) { return q && q.options.find(o => o.id === id) || null; }

  function visibleQuestions(answers) {
    return QUESTIONS.filter(q => !q.when || q.when(answers || {}));
  }
  function nextQuestionId(answers, currentId) {
    const list = visibleQuestions(answers);
    if (!currentId) return list[0].id;
    const i = list.findIndex(q => q.id === currentId);
    return i >= 0 && i + 1 < list.length ? list[i + 1].id : null;
  }
  function prevQuestionId(answers, currentId) {
    const list = visibleQuestions(answers);
    const i = list.findIndex(q => q.id === currentId);
    return i > 0 ? list[i - 1].id : null;
  }
  function render(text, answers) {
    const t = TOKENS[(answers && answers.purpose) || "other"] || TOKENS.other;
    return String(text || "").replace(/\{thing\}/g, t);
  }

  function pointsOf(qid, answers) {
    const q = questionById(qid);
    const o = q && optionOf(q, answers[qid]);
    return o && o.points ? o.points : 0;
  }

  /* Inferred: do check-ins belong in the starting settings? */
  function wantsCheckIn(answers) {
    if (answers.reminders === "annoy") return false;
    if (answers.reminders === "help" || answers.reminders === "sometimes") return true;
    if (answers.return === "remind" || answers.return === "hard" || answers.return === "unnoticed") return true;
    if (answers.why === "barely" && answers.often === "again") return true;
    return false;
  }

  /* 0 to 10. Not a score the person ever sees. */
  function supportPoints(answers) {
    let p = 0;
    for (const id of ["why", "often", "after", "return"]) p += pointsOf(id, answers);
    const w = Array.isArray(answers.wander) ? answers.wander.filter(x => x !== "unsure") : [];
    if (w.length >= 4) p += 1;
    return p;
  }
  function tierOf(answers) {
    const p = supportPoints(answers);
    if (p >= 6 || (answers.return === "hard" && answers.after === "another") || (answers.why === "barely" && answers.often === "again")) return "C";
    if (p >= 3) return "B";
    return "A";
  }
  /* recommend: primary button. mention: secondary. none: one quiet line. */
  function thoroughOffer(answers) {
    const tier = tierOf(answers);
    const check = wantsCheckIn(answers);
    if (tier === "C" || (check && (answers.return === "hard" || answers.return === "unnoticed"))) return "recommend";
    if (tier === "B" || check) return "mention";
    return "none";
  }

  /* The settings the interview suggests. Never applied until the person agrees. */
  function settingsFor(answers) {
    answers = answers || {};
    const tier = tierOf(answers);
    const groove = optionOf(questionById("groove"), answers.groove);
    const on = wantsCheckIn(answers);
    let mins = 0;
    if (on) {
      if (answers.return === "unnoticed" || answers.why === "barely" || answers.often === "again" || tier === "C") mins = 5;
      else if (answers.return === "hard") mins = 10;
      else if (answers.reminders === "sometimes" || answers.often === "now") mins = 20;
      else mins = 10;
    }
    let limit = 2;
    if (on) {
      if (answers.return === "own") limit = 0;
      else if (answers.return === "hard" || (answers.why === "barely" && answers.often === "again")) limit = 1;
      else limit = 2;
    }
    return {
      defaultMinutes: groove ? groove.minutes : 15,
      blockingStrictness: answers.popup === "pause" ? "gentle" : "close",
      /* 2.1.9: Close distractions (default) or Hide distractions (held cover, tab stays open). */
      distractingTabAction: answers.tabs === "cover" ? "soft" : "close",
      cacheDistractions: answers.tabs === "save",
      checkInOn: on,
      checkInMinutes: mins,
      followUpMinutes: 0,
      strikeLimit: on ? limit : 2,
      searchResultsCheckOn: answers.rabbit !== "no",
      timerDoneInterrupt: answers.winding === "keep" && answers.reminders !== "annoy",
      checkBeforeVisit: answers.catch !== "no",
      ...breaksFor(answers),
      sorterDefault: tier === "A" ? 50 : 100,
      tier
    };
  }

  const PACKS = {
    video: ["netflix.com", "hulu.com", "disneyplus.com", "max.com", "primevideo.com", "crunchyroll.com", "twitch.tv"],
    social: ["instagram.com", "tiktok.com", "facebook.com", "snapchat.com", "threads.net", "bsky.app", "pinterest.com", "tumblr.com"],
    games: ["roblox.com", "steampowered.com", "epicgames.com", "miniclip.com", "poki.com", "crazygames.com", "newgrounds.com", "kongregate.com", "itch.io"],
    fan: ["archiveofourown.org", "fanfiction.net", "wattpad.com", "deviantart.com", "pixiv.net", "fandom.com", "webtoons.com", "mangadex.org", "tapas.io"],
    memes: ["9gag.com", "imgur.com", "knowyourmeme.com", "ifunny.co", "giphy.com", "boredpanda.com", "4chan.org", "buzzfeed.com"],
    aichat: ["character.ai", "janitorai.com"]
  };
  const PACK_WORDS = {
    video: "videos and streaming", social: "social feeds", games: "games",
    fan: "fan stories and art", memes: "memes and forums", aichat: "AI character chats"
  };

  function obviousSet() {
    const s = new Set();
    for (const d of DECK.DECK) if (d.label === "distract" && d.obvious) s.add(d.host);
    return s;
  }

  /* Starter sites for the chosen places, minus anything already on the watch list. */
  function starterSites(answers, listed) {
    const have = new Set((listed || []).map(x => String(x).toLowerCase()));
    const obvious = obviousSet();
    const out = [];
    const seen = new Set();
    for (const id of (answers.wander || [])) {
      for (const host of PACKS[id] || []) {
        if (seen.has(host) || have.has(host)) continue;
        seen.add(host);
        out.push({ host, pack: id, preselected: obvious.has(host) });
      }
    }
    return out;
  }

  function wanderWords(answers) {
    const ids = (answers.wander || []).filter(id => PACK_WORDS[id]);
    if (!ids.length) return "";
    const w = ids.map(id => PACK_WORDS[id]);
    if (w.length === 1) return w[0];
    return w.slice(0, -1).join(", ") + " and " + w[w.length - 1];
  }

  function whyGroove(answers, minutes) {
    if (answers.groove === "varies") return "It varies for you, so I'll start here. You can change it anytime.";
    if (answers.groove === "10") return "You said a good groove is often a short burst.";
    return "You said a good groove often lasts about this long.";
  }
  function whyCheckIn(answers, s) {
    if (!s.checkInOn) {
      if (answers.reminders === "annoy") return "You said reminders tend to annoy you, so I'll stay quiet.";
      if (answers.return === "own") return "You said you come back on your own, so I'll stay light.";
      return "I'll start without check-ins. You can turn them on in Options.";
    }
    if (answers.return === "unnoticed" || answers.why === "barely") return "You said it's easy to drift without noticing, so I'll check in gently.";
    if (answers.return === "hard") return "You said it's hard to stop once you start, so I'll check in gently.";
    if (answers.reminders === "sometimes") return "You said reminders only help sometimes, so I'll keep them light.";
    return "You said a little reminder helps you come back.";
  }
  function whyStrike(answers, s) {
    if (!s.checkInOn) return "";
    if (s.strikeLimit === 0) return "You said you come back on your own, so I won't start a session for you.";
    if (s.strikeLimit === 1) return "You said it's hard to stop, so I may step in after one check-in.";
    return "A couple of check-ins first feels like a kind starting point.";
  }

  /* The walk-through cards. Each is { id, lines, control }. A second line is the gentle why. */
  function breaksFor(answers) {
    const gamer = (answers.drive === "gamer" || answers.drive === "both") && answers.tease !== "kind";
    const budget = answers.drive === "budget" || answers.drive === "both";
    const drift = STANDARD_RHYTHM[answers.drift] ? answers.drift : "medium";
    let style = answers.breaks === "rhythm" || answers.breaks === "self" ? answers.breaks : (answers.breaks === "autopilot" ? "autopilot" : null);
    let kept = false;
    if (style === "self" && (gamer || budget)) { style = "autopilot"; kept = true; }
    const fixed = { "25": [25, 5], "50": [50, 10], "90": [90, 20] }[answers.rhythm] || STANDARD_RHYTHM[drift];
    return {
      moodGamer: gamer, moodBudget: budget, autopilotDrift: drift,
      breakStyle: style || "autopilot",
      autopilotMode: style === null ? "off" : style === "self" ? "off" : gamer ? "loud" : "quiet",
      rhythmWork: fixed[0], rhythmRest: fixed[1], breaksKept: kept
    };
  }

  function reviewCards(answers, s) {
    s = s || settingsFor(answers);
    const cards = [];
    cards.push({ id: "sessions", lines: [
      "Your sessions: " + s.defaultMinutes + " minutes.",
      whyGroove(answers, s.defaultMinutes)
    ], control: "minutes" });
    const words = wanderWords(answers);
    if (words) cards.push({ id: "sites", lines: [
      "I'll keep an eye on " + words + ".",
      render("Untick anything you use for {thing}.", answers)
    ], control: "sites" });
    /* 2.1.9: the tabs card comes first, so switching it never moves the card in view. */
    if (s.distractingTabAction === "soft") {
      cards.push({ id: "tabs", lines: [
        "When a page pulls you away, I'll cover it and leave the tab open.",
        "An open tab often tugs a wandering mind back. Closing is here whenever you'd like it."
      ], control: "tabs" });
    } else {
      cards.push({ id: "tabs", lines: [
        s.cacheDistractions ? "Tempting tabs already open when we start: I'll close them and keep them for after."
                            : "Tempting tabs already open when we start: I'll close them quietly.",
        s.cacheDistractions ? "You said you like to keep them for later." : "You said having them out of sight helps."
      ], control: "tabs" });
      cards.push({ id: "close", lines: [
        "When a page pulls you away, I'll " + (s.blockingStrictness === "gentle" ? "show a gentle note first." : "close it quietly."),
        answers.popup === "pause" ? "You said a moment to choose helps more." : "You said having it gone helps you start again."
      ], control: "close" });
    }
    if (s.checkInOn) {
      const lines = [
        "After " + s.checkInMinutes + " minutes on a site, I'll ask, \"Are you on track?\" Any answer is okay.",
        whyCheckIn(answers, s)
      ];
      if (s.strikeLimit > 0) {
        lines.push("If I've asked " + (s.strikeLimit === 1 ? "once" : s.strikeLimit === 2 ? "twice" : s.strikeLimit + " times") + " and it's still hard, I'll start a session for you, quietly.");
        lines.push(whyStrike(answers, s));
      } else {
        lines.push("I won't start a session for you. That choice stays with you.");
        lines.push(whyStrike(answers, s));
      }
      cards.push({ id: "checkin", lines, control: "checkin" });
    } else {
      cards.push({ id: "checkin", lines: [
        "No check-ins for now. You can turn them on in Options.",
        whyCheckIn(answers, s)
      ], control: "checkin" });
    }
    function whySearch(answers, s) {
      if (!s.searchResultsCheckOn) return "You said searching isn't usually how you wander.";
      if (answers.rabbit === "yes" || (answers.wander || []).includes("search")) return "You said searching can pull you into a rabbit hole.";
      if (answers.rabbit === "sometimes") return "You said searching can pull you off track now and then.";
      return "Searching is where many detours begin. You can switch this off.";
    }
    function whyCover(answers, s) {
      if (!s.checkBeforeVisit) return "You said you'd rather keep going, so I won't pause first.";
      if (answers.catch === "sometimes") return "You said a short pause sometimes helps, so I'll keep it brief.";
      if (answers.catch === "yes") return "You said a short pause helps you catch yourself.";
      return "A brief pause can help you catch yourself. You can switch this off.";
    }
    if (answers.breaks) {
      const lines = s.breakStyle === "self" ? ["You'll take breaks your own way.", "You said you like to take them yourself."]
        : s.breakStyle === "rhythm" ? ["A steady rhythm: " + s.rhythmWork + " on, " + s.rhythmRest + " off. Breaks are always skippable.", "I'll offer each break right on the beat."]
        : ["I'll suggest a break when you start to fade. You can always skip one.", "I'll start at " + s.rhythmWork + " minutes and learn your rhythm over a couple of weeks."];
      if (s.breaksKept) lines[0] = "Gamer and Budget run on Lumi's breaks, so I'll keep a gentle rhythm going. You can always skip one.";
      cards.push({ id: "breaks", lines, control: "breaks" });
    }
    if (s.moodGamer) cards.push({ id: "gamer", lines: [
      "Gamer is on: loud cheers, a little teasing, and a big score after each long block.",
      "You can switch to Zen from the popup anytime."
    ], control: "gamer" });
    cards.push({ id: "extras", lines: [
      s.searchResultsCheckOn ? "I'll look at your searches here, on this computer." : "I'll leave your searches alone.",
      whySearch(answers, s),
      s.checkBeforeVisit ? "I'll pause a page for a moment while I look." : "I won't pause a page before you see it.",
      whyCover(answers, s),
      s.timerDoneInterrupt ? "When a session ends, I'll nudge you to stand and stretch." : "When a session ends, I'll stay quiet.",
      s.timerDoneInterrupt ? "You said you often stay at the screen when a stretch ends." : (answers.winding === "getup" ? "You said you usually take a break on your own." : "I'll leave the ending quiet unless you change it.")
    ], control: "extras" });
    return cards;
  }

  const COPY = {
    privacy: {
      heading: "Hi, I'm Lumi.",
      lines: [
        "Before we start, here's what I keep.",
        "Nothing you browse ever leaves this computer.",
        "I only keep your answers, the sites you sort, and a few page titles you can switch off.",
        "I never keep your raw history."
      ],
      big: "No one else can read your answers."
    },
    intro: {
      heading: "It's lovely to meet you.",
      lines: [
        "I can help in lots of ways.",
        "To start, I'd like to learn how you work and play, so I never get in your way.",
        "Your answers only choose your starting settings. You can change anything, anytime."
      ]
    },
    welcomeHint: "The interview takes about 3 minutes.",
    go: "Okay, let's talk",
    skip: "No thanks, use the usual setup",
    notSure: "Not sure",
    back: "Back",
    next: "Continue",
    reviewIntro: ["Thank you for telling me all that.", "Here's what I'd suggest. Nothing is set until you say so."],
    good: "Sounds good",
    change: "Change",
    reviewDone: ["That's everything.", "Next, let's teach me your sites."],
    thorough: {
      recommend: ["I'd like to be a little smarter for you.", "I have a bigger helper. It learns which pages help you and which pull you away.", "It makes my check-ins fit better.", "It installs on this computer. Nothing leaves it.", "You'll see what I download, and you choose.", "You can always change this later."],
      mention: ["If you'd like, I have a bigger helper that learns your pages even better.", "It installs on this computer. Nothing leaves it.", "You'll see what I download, and you choose.", "You can always change this later."],
      none: ["If you ever want me to learn your pages even better, there's a bigger helper in Options."]
    },
    thoroughYes: "Yes",
    thoroughNo: "No thanks",
    thoroughLater: "No thanks",
    thoroughChange: "You can always change this later.",
    thoroughDeclined: "That's fine. I'm here whenever you want it. It's in Options.",
    thoroughUnavailable: "My bigger helper isn't ready for this computer yet. Your settings still work well.",
    finish: ["You're all set.", "Take a slow breath. I'll be right here."]
  };

  function allCopy(answers) {
    const out = [];
    const push = s => { if (s) out.push(String(s)); };
    push(COPY.privacy.heading); COPY.privacy.lines.forEach(push); push(COPY.privacy.big); push(COPY.intro.heading); COPY.intro.lines.forEach(push); push(COPY.welcomeHint);
    for (const q of QUESTIONS) {
      push(render(q.prompt, answers)); push(q.sub); push(q.reply); push(q.replyNone);
      for (const o of q.options) { push(render(o.label, answers)); push(o.reply); }
    }
    COPY.reviewIntro.forEach(push); COPY.reviewDone.forEach(push);
    for (const k of ["recommend", "mention", "none"]) COPY.thorough[k].forEach(push);
    push(COPY.thoroughYes); push(COPY.thoroughNo); push(COPY.thoroughLater); push(COPY.thoroughChange);
    push(COPY.thoroughDeclined); push(COPY.thoroughUnavailable); COPY.finish.forEach(push);
    return out;
  }

  /* Rules for every screen line (checked by a test). */
  const BANNED = /\b(lost|wasted?|hours|should(?! I\b)|must|fail(ed|ure|ing)?|lazy|addict\w*|disorder|adhd|anxiety|depress\w*|therapy|diagnos\w*|ram|cpu|gpu|memory|processor|hardware|disk|battery|gb|bad|behind|need to)\b/i;
  function lintLine(s) {
    const words = String(s).trim().split(/\s+/).filter(Boolean).length;
    const problems = [];
    if (BANNED.test(s)) problems.push("banned word");
    if (words > 25) problems.push("over 25 words");
    return problems;
  }

  const api = {
    QUESTIONS, TOKENS, PACKS, COPY, BANNED, questionById, optionOf, visibleQuestions, nextQuestionId, prevQuestionId,
    render, supportPoints, tierOf, thoroughOffer, wantsCheckIn, settingsFor, starterSites, wanderWords, reviewCards, allCopy, lintLine, obviousSet
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.OnboardingLogic = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
