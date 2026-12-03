/*
 * Uninstall Lumi.app window (JXA: osascript -l JavaScript, AppKit through the
 * ObjC bridge). Same look as Install Lumi.app. The window drives
 * "Uninstall Lumi.command" as its engine: bash "Uninstall Lumi.command"
 * --gui EVENTS ANSWERS. The engine appends tab-separated events; the window
 * answers the optional Also-remove-Ollama question by writing "y" or "n"
 * to ANSWERS. Ollama is removed only after an explicit yes.
 */
"use strict";

var PALETTE = {
  slate: [0x1E, 0x22, 0x2A],
  cream: [0xE5, 0xE9, 0xF0],
  sage: [0xA3, 0xBE, 0x8C],
  blue: [0x6A, 0x8C, 0xAF],
  mute: [0xA6, 0xAE, 0xBD],
  track: [0x2C, 0x32, 0x3D]
};
var LOG_DISPLAY = "~/Library/Logs/Lumi/uninstall.log";
var HOLD_SECONDS = 4;
var FADE_SECONDS = 2;

function parseEvent(line) {
  if (!line) return null;
  var parts = String(line).replace(/\r$/, "").split("\t");
  var type = parts[0];
  if (type === "STEP") {
    return { type: "STEP", step: parseInt(parts[1], 10) || 0, total: parseInt(parts[2], 10) || 5, title: parts.slice(3).join(" ") };
  }
  if (type === "LINE") return { type: "LINE", text: parts.slice(1).join(" ") };
  if (type === "PROGRESS") {
    var pct = parseInt(parts[1], 10);
    return { type: "PROGRESS", pct: isNaN(pct) ? null : Math.max(0, Math.min(100, pct)), text: parts.slice(2).join(" ") };
  }
  if (type === "ASK") return { type: "ASK", topic: parts[1] || "", question: parts.slice(2).join(" ") };
  if (type === "DONE") return { type: "DONE", text: parts.slice(1).join(" ") };
  if (type === "FAIL") return { type: "FAIL", problem: parts[1] || "", hint: parts[2] || "", log: parts[3] || LOG_DISPLAY };
  return null;
}

function initialState() {
  return { screen: "welcome", step: 0, total: 3, title: "", detail: "", pct: null, question: "", topic: "", problem: "", hint: "", log: LOG_DISPLAY };
}

function reduce(state, ev) {
  var s = {};
  for (var k in state) s[k] = state[k];
  if (!ev) return s;
  switch (ev.type) {
    case "STEP":
      s.screen = "working"; s.step = ev.step; s.total = ev.total; s.title = ev.title; s.detail = ""; s.pct = null;
      break;
    case "LINE":
      if (s.screen === "working") s.detail = ev.text;
      break;
    case "PROGRESS":
      if (s.screen === "working") { s.detail = ev.text; s.pct = ev.pct; }
      break;
    case "ASK":
      s.screen = "ask"; s.question = ev.question; s.topic = ev.topic || "";
      break;
    case "ANSWERED":
      s.screen = "working"; s.detail = ev.yes ? "Removing Ollama..." : "Leaving Ollama in place.";
      break;
    case "DONE":
      s.screen = "done"; s.pct = 100;
      break;
    case "READY":
      if (s.screen === "done") s.screen = "ready";
      break;
    case "FAIL":
      s.screen = "error"; s.problem = ev.problem; s.hint = ev.hint; s.log = ev.log || LOG_DISPLAY;
      break;
    case "ENGINE_GONE":
      if (s.screen === "working" || s.screen === "ask") {
        s.screen = "error";
        s.problem = "Lumi stopped before removal finished.";
        s.hint = "Open Uninstall Lumi again whenever you like.";
        s.log = LOG_DISPLAY;
      }
      break;
    case "RESTART":
      return reduce(initialState(), { type: "STEP", step: 1, total: s.total, title: "Looking at what's installed" });
  }
  return s;
}

/* What the window shows for a state. Pure, so it can be tested without a Mac. */
function viewFor(s) {
  if (s.screen === "welcome") {
    return {
      glyph: "active", step: "", heading: "Remove Lumi?",
      body: "This removes Lumi's helper, the login item that connects it to Ollama, Lumi's support files, and the Gemma model it uses (gemma3:4b). Your documents, Firefox profile, and Cold Turkey are left alone. If Lumi installed Ollama, you'll be asked before that is removed too.",
      note: "The Firefox add-on is removed in about:addons afterward.", bar: false, pct: null,
      buttons: [{ id: "remove", label: "Remove Lumi", primary: true }, { id: "notnow", label: "Not now", primary: false }]
    };
  }
  if (s.screen === "working") {
    return {
      glyph: "active", step: "Step " + s.step + " of " + s.total, heading: s.title, body: s.detail,
      note: "", bar: true, pct: s.pct, buttons: []
    };
  }
  if (s.screen === "ask") {
    return {
      glyph: "active", step: "Step " + s.step + " of " + s.total, heading: "Also remove Ollama?",
      body: "Lumi installed Ollama in your Applications folder. You can leave it if you use it for other things.",
      note: "", bar: false, pct: null,
      buttons: [{ id: "removeOllama", label: "Remove Ollama", primary: true }, { id: "leaveOllama", label: "Leave Ollama", primary: false }]
    };
  }
  if (s.screen === "done") {
    return { glyph: "happy", step: "", heading: "Lumi has been removed", body: "To remove the Firefox add-on, open about:addons in Firefox, find Lumi Focus, and click Remove.", note: "", bar: false, pct: 100, buttons: [] };
  }
  if (s.screen === "ready") {
    return { glyph: "active", step: "", heading: "You can close this window.", body: "To remove the Firefox add-on, open about:addons in Firefox, find Lumi Focus, and click Remove.", note: "", bar: false, pct: null, buttons: [{ id: "close", label: "Close", primary: true }] };
  }
  return {
    glyph: "active", step: "", heading: s.problem || "Lumi couldn't finish removing this time.",
    body: s.hint || "", note: "Details are saved in " + (s.log || LOG_DISPLAY), bar: false, pct: null,
    buttons: [{ id: "retry", label: "Try again", primary: true }, { id: "log", label: "Show details", primary: false }]
  };
}

/* Splits the engine's events file into new events since `seen` lines. */
function newEvents(text, seen) {
  var lines = String(text || "").split("\n");
  if (lines.length && lines[lines.length - 1] === "") lines.pop();
  var out = [];
  for (var i = seen; i < lines.length; i++) {
    var ev = parseEvent(lines[i]);
    if (ev) out.push(ev);
  }
  return { events: out, seen: Math.max(seen, lines.length) };
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = { parseEvent: parseEvent, reduce: reduce, viewFor: viewFor, newEvents: newEvents, initialState: initialState, PALETTE: PALETTE, LOG_DISPLAY: LOG_DISPLAY };
}

/* ---------- AppKit layer (runs only under osascript) ---------- */

function color(rgb, a) {
  return $.NSColor.colorWithSRGBRedGreenBlueAlpha(rgb[0] / 255, rgb[1] / 255, rgb[2] / 255, a === undefined ? 1 : a);
}

function main(resDir, io) {
  ObjC.import("Cocoa");
  var W = 640, H = 500;
  var app = $.NSApplication.sharedApplication;
  /*
   * Test-only: LUMI_UI_TEST_DIR never puts the window on screen or activates
   * the app, reads events from that folder instead of starting the engine, and
   * takes "press N" / "snap NAME" / "quit" lines from DIR/commands. It writes
   * DIR/status.json, and "snap" renders the window content to DIR/shots/NAME.png.
   */
  var testDir = "";
  try { testDir = ObjC.unwrap($.NSProcessInfo.processInfo.environment.objectForKey("LUMI_UI_TEST_DIR")) || ""; } catch (e) { testDir = ""; }
  try { $.NSProcessInfo.processInfo.processName = "Uninstall Lumi"; } catch (e) { /* cosmetic */ }
  app.setActivationPolicy(testDir ? 1 : 0);
  try {
    var icon = $.NSImage.alloc.initWithContentsOfFile(resDir + "/Lumi.icns");
    if (icon) app.applicationIconImage = icon;
  } catch (e) { /* cosmetic */ }

  var tmp = testDir || (ObjC.unwrap($.NSTemporaryDirectory()) + "lumi-uninstall-" + $.NSProcessInfo.processInfo.processIdentifier);
  var eventsPath = tmp + "/events";
  var answersPath = tmp + "/answers";
  var fm = $.NSFileManager.defaultManager;
  fm.createDirectoryAtPathWithIntermediateDirectoriesAttributesError($(tmp), true, $(), null);
  var home = ObjC.unwrap($.NSHomeDirectory());
  var logAbs = home + "/Library/Logs/Lumi/uninstall.log";

  if (testDir && !io) {
    io = {
      write: function (path, text) { $(text).writeToFileAtomicallyEncodingError($(path), true, $.NSUTF8StringEncoding, null); },
      read: function (path) { return ObjC.unwrap($.NSString.stringWithContentsOfFileEncodingError($(path), $.NSUTF8StringEncoding, null)) || ""; },
      start: function () { this.write(testDir + "/started", "1\n"); return {}; },
      running: function () { return !fm.fileExistsAtPath($(testDir + "/engine-exited")); },
      stop: function () {},
      openLog: function () { this.write(testDir + "/opened-log", logAbs + "\n"); }
    };
  }

  io = io || {
    write: function (path, text) { $(text).writeToFileAtomicallyEncodingError($(path), true, $.NSUTF8StringEncoding, null); },
    read: function (path) {
      var s = $.NSString.stringWithContentsOfFileEncodingError($(path), $.NSUTF8StringEncoding, null);
      return ObjC.unwrap(s) || "";
    },
    start: function () {
      var t = $.NSTask.alloc.init;
      t.launchPath = "/bin/bash";
      t.arguments = $([resDir + "/Uninstall Lumi.command", "--gui", eventsPath, answersPath]);
      t.standardOutput = $.NSFileHandle.fileHandleWithNullDevice;
      t.standardError = $.NSFileHandle.fileHandleWithNullDevice;
      t.launch;
      return t;
    },
    running: function (t) { return !!(t && t.isRunning); },
    stop: function (t) { if (t && t.isRunning) t.terminate; },
    openLog: function () {
      if (fm.fileExistsAtPath($(logAbs))) $.NSWorkspace.sharedWorkspace.openURL($.NSURL.fileURLWithPath($(logAbs)));
      else $.NSWorkspace.sharedWorkspace.openURL($.NSURL.fileURLWithPath($(home + "/Library/Logs")));
    }
  };

  var mask = 1 | 2 | 4 | (1 << 15);
  var win = $.NSWindow.alloc.initWithContentRectStyleMaskBackingDefer($.NSMakeRect(0, 0, W, H), mask, 2, false);
  win.releasedWhenClosed = false;
  win.title = "Uninstall Lumi";
  win.titleVisibility = 1;
  win.titlebarAppearsTransparent = true;
  win.movableByWindowBackground = true;
  win.backgroundColor = color(PALETTE.slate);
  try { win.appearance = $.NSAppearance.appearanceNamed("NSAppearanceNameDarkAqua"); } catch (e) { /* older macOS */ }
  win.alphaValue = 0;
  var root = win.contentView;
  /*
   * NSTextAlignmentCenter is 1 on Apple silicon and 2 on Intel, and JXA's
   * bridge reports the Intel value everywhere, so pick it by architecture.
   */
  var CENTER = 2;
  try { if (Number($.NSRunningApplication.currentApplication.executableArchitecture) === 16777228) CENTER = 1; } catch (e) { CENTER = 2; }

  function frame(top, height, width) {
    var w = width || (W - 120);
    return $.NSMakeRect((W - w) / 2, H - top - height, w, height);
  }
  function label(top, height, size, weight, rgb, width) {
    var l = $.NSTextField.wrappingLabelWithString($(""));
    l.frame = frame(top, height, width);
    l.font = $.NSFont.systemFontOfSizeWeight(size, weight);
    l.textColor = color(rgb);
    l.alignment = CENTER;
    l.drawsBackground = false;
    l.bezeled = false;
    l.editable = false;
    l.selectable = false;
    root.addSubview(l);
    return l;
  }
  function box(rect, fill, radius, border) {
    var b = $.NSBox.alloc.initWithFrame(rect);
    b.boxType = 4;
    b.titlePosition = 0;
    b.cornerRadius = radius;
    b.fillColor = fill;
    b.borderWidth = border ? 1.5 : 0;
    if (border) b.borderColor = border;
    root.addSubview(b);
    return b;
  }

  /* A slate backdrop under everything, so no screen can ever show black or white. */
  box($.NSMakeRect(0, 0, W, H), color(PALETTE.slate), 0, null);
  var brand = label(28, 22, 15, 0.2, PALETTE.sage);
  brand.stringValue = $("Lumi");
  var images = {
    active: $.NSImage.alloc.initWithContentsOfFile(resDir + "/lumi-active.png"),
    happy: $.NSImage.alloc.initWithContentsOfFile(resDir + "/lumi-happy.png")
  };
  var glyph = $.NSImageView.alloc.initWithFrame(frame(66, 104, 104));
  glyph.imageScaling = 3;
  root.addSubview(glyph);
  var glyphOver = $.NSImageView.alloc.initWithFrame(frame(66, 104, 104));
  glyphOver.imageScaling = 3;
  glyphOver.alphaValue = 0;
  root.addSubview(glyphOver);

  var stepLabel = label(188, 20, 13, 0.3, PALETTE.blue);
  var heading = label(212, 62, 22, 0, PALETTE.cream);
  var body = label(278, 96, 15, -0.2, PALETTE.mute);
  var note = label(378, 22, 12, 0, PALETTE.sage);
  var barW = 360;
  var track = box(frame(378, 6, barW), color(PALETTE.track), 3, null);
  var fillRect = frame(378, 6, barW);
  var fill = box(fillRect, color(PALETTE.blue), 3, null);

  var ctlState = { buttons: [] };
  var buttons = [];
  function makeButton(i) {
    var bg = box($.NSMakeRect(0, 0, 10, 10), color(PALETTE.blue), 8, null);
    /*
     * JXA cannot build NSAttributedString (its initializers are not bridged),
     * so the button is a clear click target over a plain colored label.
     */
    var text = $.NSTextField.labelWithString($(""));
    text.font = $.NSFont.systemFontOfSizeWeight(15, 0.2);
    text.alignment = CENTER;
    text.drawsBackground = false;
    text.bezeled = false;
    text.editable = false;
    text.selectable = false;
    root.addSubview(text);
    var b = $.NSButton.alloc.initWithFrame($.NSMakeRect(0, 0, 10, 10));
    b.bordered = false;
    b.transparent = true;
    b.title = $("");
    b.tag = i;
    root.addSubview(b);
    return { bg: bg, text: text, button: b };
  }
  buttons.push(makeButton(0));
  buttons.push(makeButton(1));

  var state = initialState();
  var task = null;
  var seen = 0;
  var textFade = 1;
  var shownKey = "";
  var doneAt = 0;
  var clock = 0;
  var pulse = 0;

  function title(pair, text, rgb, r) {
    pair.text.stringValue = $(text);
    pair.text.textColor = color(rgb);
    pair.text.frame = $.NSMakeRect(r.x, r.y + 11, r.w, 20);
    try { pair.button.setAccessibilityLabel($(text)); } catch (e) { /* older macOS */ }
  }

  function paint() {
    var v = viewFor(state);
    var key = state.screen + ":" + state.step + ":" + v.heading;
    if (key !== shownKey) {
      shownKey = key;
      textFade = 0;
      if (state.screen === "ready") {
        glyphOver.image = images.active;
        glyphOver.alphaValue = 0;
      } else {
        glyph.image = images[v.glyph] || images.active;
        glyphOver.alphaValue = 0;
      }
      stepLabel.stringValue = $(v.step);
      heading.stringValue = $(v.heading || "");
      note.stringValue = $(v.note || "");
      var count = v.buttons.length;
      var bw = 188, gap = 18;
      var total = count * bw + Math.max(0, count - 1) * gap;
      for (var i = 0; i < buttons.length; i++) {
        var spec = v.buttons[i];
        var pair = buttons[i];
        pair.bg.hidden = !spec;
        pair.text.hidden = !spec;
        pair.button.hidden = !spec;
        if (!spec) continue;
        var x = (W - total) / 2 + i * (bw + gap);
        var r = $.NSMakeRect(x, 34, bw, 42);
        pair.bg.frame = r;
        pair.button.frame = r;
        pair.bg.fillColor = spec.primary ? color(PALETTE.blue) : color(PALETTE.slate);
        pair.bg.borderWidth = spec.primary ? 0 : 1.5;
        pair.bg.borderColor = color(PALETTE.sage);
        title(pair, spec.label, spec.primary ? PALETTE.cream : PALETTE.sage, { x: x, y: 34, w: bw });
      }
      ctlState.buttons = v.buttons;
    }
    body.stringValue = $(v.body || "");
    track.hidden = !v.bar;
    fill.hidden = !v.bar;
    if (v.bar) {
      var x0 = (W - barW) / 2;
      if (v.pct === null || v.pct === undefined) {
        var seg = 90;
        var pos = (Math.sin(pulse) + 1) / 2 * (barW - seg);
        fill.frame = $.NSMakeRect(x0 + pos, H - 378 - 6, seg, 6);
      } else {
        fill.frame = $.NSMakeRect(x0, H - 378 - 6, Math.max(6, barW * v.pct / 100), 6);
      }
    }
    if (io.onPaint) io.onPaint(v, state);
    var a = Math.min(1, textFade);
    stepLabel.alphaValue = a; heading.alphaValue = a; body.alphaValue = a; note.alphaValue = a;
  }

  function startEngine() {
    if (!testDir) io.write(eventsPath, "");
    io.write(answersPath, "");
    seen = 0;
    task = io.start();
    state = reduce(state, { type: "STEP", step: 1, total: 3, title: "Looking at what's installed" });
  }

  function answer(yes) {
    io.write(answersPath, yes ? "y\n" : "n\n");
    state = reduce(state, { type: "ANSWERED", yes: yes });
  }

  function onClick(id) {
    if (id === "remove") startEngine();
    else if (id === "notnow" || id === "close") { closed = true; win.close; }
    else if (id === "removeOllama") answer(true);
    else if (id === "leaveOllama") answer(false);
    else if (id === "retry") { state = initialState(); startEngine(); }
    else if (id === "log") io.openLog();
    paint();
  }

  var errors = [];
  var closed = false;
  function snap(name) {
    var bounds = root.bounds;
    var rep0 = root.bitmapImageRepForCachingDisplayInRect(bounds);
    root.cacheDisplayInRectToBitmapImageRep(bounds, rep0);
    var img = $.NSImage.alloc.initWithSize(bounds.size);
    img.lockFocus;
    color(PALETTE.slate).setFill;
    $.NSBezierPath.fillRect(bounds);
    rep0.drawInRect(bounds);
    img.unlockFocus;
    var png = $.NSBitmapImageRep.imageRepWithData(img.TIFFRepresentation).representationUsingTypeProperties(4, $({}));
    fm.createDirectoryAtPathWithIntermediateDirectoriesAttributesError($(testDir + "/shots"), true, $(), null);
    png.writeToFileAtomically($(testDir + "/shots/" + name + ".png"), true);
  }
  var cmdSeen = 0;
  var lastStatus = "";
  function testHooks() {
    if (!testDir) return;
    var cmds = String(io.read(testDir + "/commands") || "").split("\n");
    for (; cmdSeen < cmds.length - 1; cmdSeen++) {
      var c = cmds[cmdSeen].split(" ");
      if (c[0] === "press") {
        var pair = buttons[parseInt(c[1], 10)];
        if (pair && !pair.button.hidden) pair.button.performClick(null);
      } else if (c[0] === "snap") {
        snap(c[1] || "shot");
      } else if (c[0] === "quit") {
        app.terminate(null);
      }
    }
    var f = win.frame;
    var status = JSON.stringify({
      screen: state.screen, view: viewFor(state), windowNumber: win.windowNumber,
      frame: [f.origin.x, f.origin.y, f.size.width, f.size.height], alpha: win.alphaValue, onScreen: !!win.isVisible, closed: closed,
      textFade: Math.min(1, textFade), clock: Math.round(clock * 100) / 100, errors: errors,
      buttons: buttons.map(function (p) { return { hidden: !!p.button.hidden, title: ObjC.unwrap(p.text.stringValue) }; }),
      heading: ObjC.unwrap(heading.stringValue), stepLabel: ObjC.unwrap(stepLabel.stringValue),
      fillWidth: fill.frame.size.width, active: !!app.isActive
    });
    if (status !== lastStatus) { lastStatus = status; io.write(testDir + "/status.json", status); }
    if (clock > 600) app.terminate(null);
  }

  function safeTick() {
    try { tick(); } catch (e) { errors.push(String(e)); }
    try { testHooks(); } catch (e) { errors.push("hooks: " + String(e)); }
  }

  function tick() {
    clock += 0.05;
    pulse += 0.12;
    if (win.alphaValue < 1) win.alphaValue = Math.min(1, win.alphaValue + 0.06);
    if (textFade < 1) textFade += 0.08;
    if (task) {
      var got = newEvents(io.read(eventsPath), seen);
      seen = got.seen;
      for (var i = 0; i < got.events.length; i++) {
        state = reduce(state, got.events[i]);
        if (got.events[i].type === "DONE") doneAt = clock;
      }
      if (!io.running(task) && got.events.length === 0) {
        var tail = newEvents(io.read(eventsPath), seen);
        seen = tail.seen;
        for (var j = 0; j < tail.events.length; j++) state = reduce(state, tail.events[j]);
        state = reduce(state, { type: "ENGINE_GONE" });
        if (state.screen !== "working" && state.screen !== "ask") task = null;
      }
    }
    if (state.screen === "done" && doneAt && clock - doneAt >= HOLD_SECONDS) {
      var t = Math.min(1, (clock - doneAt - HOLD_SECONDS) / FADE_SECONDS);
      glyphOver.image = images.active;
      glyphOver.alphaValue = t;
      glyph.alphaValue = 1 - t;
      if (t >= 1) { state = reduce(state, { type: "READY" }); glyph.image = images.active; glyph.alphaValue = 1; glyphOver.alphaValue = 0; }
    }
    paint();
    if ((testDir ? closed : !win.isVisible) && clock > 1) {
      io.stop(task);
      app.terminate(null);
    }
  }

  ObjC.registerSubclass({
    name: "LumiUninstallController",
    superclass: "NSObject",
    methods: {
      "tick:": { types: ["void", ["id"]], implementation: function () { safeTick(); } },
      "clicked:": {
        types: ["void", ["id"]],
        implementation: function (sender) {
          try {
            var spec = ctlState.buttons[sender.tag];
            if (spec) onClick(spec.id);
          } catch (e) { errors.push("click: " + String(e)); }
        }
      }
    }
  });
  var ctl = $.LumiUninstallController.alloc.init;
  for (var b = 0; b < buttons.length; b++) {
    buttons[b].button.target = ctl;
    buttons[b].button.action = "clicked:";
  }

  var menubar = $.NSMenu.alloc.init;
  var appItem = $.NSMenuItem.alloc.init;
  menubar.addItem(appItem);
  var appMenu = $.NSMenu.alloc.init;
  appMenu.addItem($.NSMenuItem.alloc.initWithTitleActionKeyEquivalent("Close Window", "performClose:", "w"));
  appMenu.addItem($.NSMenuItem.alloc.initWithTitleActionKeyEquivalent("Quit Uninstall Lumi", "terminate:", "q"));
  appItem.submenu = appMenu;
  app.mainMenu = menubar;

  paint();
  if (testDir) {
    /* Never ordered in: nothing appears on screen during a test run. */
    root.layoutSubtreeIfNeeded;
  } else {
    win.center;
    win.makeKeyAndOrderFront(null);
    app.activateIgnoringOtherApps(true);
  }
  $.NSTimer.scheduledTimerWithTimeIntervalTargetSelectorUserInfoRepeats(0.05, ctl, "tick:", null, true);
  app.run;
  io.stop(task);
}

/* osascript calls run(argv) with the Resources folder. */
function run(argv) {
  var resDir = argv && argv[0];
  var testDir = "";
  try { testDir = ObjC.unwrap($.NSProcessInfo.processInfo.environment.objectForKey("LUMI_UI_TEST_DIR")) || ""; } catch (e) { testDir = ""; }
  try {
    main(resDir);
  } catch (e) {
    if (testDir) {
      /* A test run must never fall back to the real installer. */
      $("main failed: " + String(e) + "\n" + (e && e.stack ? e.stack : "")).writeToFileAtomicallyEncodingError($(testDir + "/fatal"), true, $.NSUTF8StringEncoding, null);
      return;
    }
    /* If the window cannot open, fall back to the Terminal installer. */
    var t = $.NSTask.alloc.init;
    t.launchPath = "/usr/bin/open";
    t.arguments = $(["-a", "Terminal", resDir + "/Uninstall Lumi.command"]);
    t.launch;
  }
}

if (typeof module !== "undefined" && module.exports) {
  module.exports.main = main;
  module.exports.run = run;
}
