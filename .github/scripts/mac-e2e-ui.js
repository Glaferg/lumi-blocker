"use strict";

/*
 * Tiny JXA helper for the macOS installer e2e workflow.
 * Commands: windows, find, click-layout, click-flipped
 * Clicks use CGEvent only (no System Events) so CI is not blocked
 * by an Automation permission dialog.
 */
ObjC.import("CoreGraphics");
ObjC.import("AppKit");
ObjC.import("Foundation");

function dumpWindows() {
  var raw = $.CGWindowListCopyWindowInfo(1, 0);
  var list = ObjC.deepUnwrap(raw) || [];
  var out = [];
  for (var i = 0; i < list.length; i++) {
    var w = list[i];
    var b = w.kCGWindowBounds || {};
    out.push({
      id: w.kCGWindowNumber,
      layer: w.kCGWindowLayer,
      name: w.kCGWindowName || "",
      owner: w.kCGWindowOwnerName || "",
      pid: w.kCGWindowOwnerPID,
      alpha: w.kCGWindowAlpha,
      x: b.X, y: b.Y, w: b.Width, h: b.Height
    });
  }
  return out;
}

function findAppWindow(kind) {
  var list = dumpWindows();
  var names = [];
  if (kind === "uninstall") names = ["Uninstall Lumi"];
  else if (kind === "install") names = ["Install Lumi"];
  else names = ["Install Lumi", "Uninstall Lumi"];

  var fallback = null;
  for (var i = 0; i < list.length; i++) {
    var w = list[i];
    if (w.layer !== 0) continue;
    if ((w.w || 0) < 200 || (w.h || 0) < 200) continue;
    for (var n = 0; n < names.length; n++) {
      if ((w.name && w.name.indexOf(names[n]) !== -1) ||
          (w.owner && w.owner.indexOf(names[n]) !== -1)) {
        return w;
      }
    }
    if (w.owner === "osascript" && Math.abs(w.w - 640) < 80 && Math.abs(w.h - 470) < 120) {
      fallback = w;
    }
  }
  return fallback;
}

function clickAt(x, y) {
  var point = $.CGPointMake(x, y);
  function post(type) {
    var ev = $.CGEventCreateMouseEvent(null, type, point, 0);
    $.CGEventPost(0, ev);
  }
  post(5);
  delay(0.04);
  post(1);
  delay(0.06);
  post(2);
}

function contentBox(win) {
  var originX = win.x, originY = win.y, width = win.w, height = win.h;
  if (width > 660) {
    var insetX = (width - 640) / 2;
    originX = win.x + insetX;
    width = 640;
  }
  if (height > 510) {
    var insetY = (height - 470) / 2;
    originY = win.y + insetY;
    height = 470;
  }
  return { x: originX, y: originY, w: width, h: height, win: win };
}

function buttonPoint(box, which, count, flipped, screenH) {
  var bw = 168, gap = 18, bh = 42, by = 34;
  if (which === "single") {
    which = "primary";
    count = 1;
  }
  count = count || 2;
  var i = (which === "secondary") ? 1 : 0;
  var total = count * bw + Math.max(0, count - 1) * gap;
  var layoutW = 640;
  var x = (layoutW - total) / 2 + i * (bw + gap);
  var cx = box.x + x + bw / 2;
  var fromBottom = by + bh / 2;
  var cy;
  if (flipped) {
    /* Treat Quartz Y as if it were Cocoa (bottom-left origin). */
    cy = screenH - (box.y + box.h - fromBottom);
  } else {
    /* Quartz / CGWindowList: origin top-left, Y down. */
    cy = box.y + box.h - fromBottom;
  }
  return { x: cx, y: cy, which: which, count: count, flipped: !!flipped };
}

function screenHeight() {
  try {
    var f = $.NSScreen.mainScreen.frame;
    return f.size.height;
  } catch (e) {
    return 1080;
  }
}

function run(argv) {
  var cmd = argv[0] || "help";
  var result;
  if (cmd === "windows") {
    result = dumpWindows();
  } else if (cmd === "find") {
    result = findAppWindow(argv[1] || "any");
  } else if (cmd === "click-layout" || cmd === "click-flipped") {
    var kind = argv[1] || "install";
    var which = argv[2] || "primary";
    var count = parseInt(argv[3] || "2", 10);
    var win = findAppWindow(kind);
    if (!win) {
      result = { ok: false, error: "window not found", windows: dumpWindows() };
    } else {
      var box = contentBox(win);
      var pt = buttonPoint(box, which, count, cmd === "click-flipped", screenHeight());
      clickAt(pt.x, pt.y);
      result = { ok: true, method: cmd, click: pt, box: box };
    }
  } else {
    result = { error: "unknown command " + cmd };
  }
  return JSON.stringify(result);
}
