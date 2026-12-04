"use strict";

/*
 * Tiny JXA helper for the macOS installer e2e workflow.
 * Commands: windows, find, click-layout, click-flipped, screen
 * Clicks use CGEvent only (no System Events) so CI is not blocked
 * by an Automation permission dialog.
 */
ObjC.import("CoreGraphics");
ObjC.import("AppKit");
ObjC.import("Foundation");

function num(v, d) {
  v = (typeof v === "number") ? v : parseFloat(v);
  return isNaN(v) ? (d || 0) : v;
}

function oneWindow(w) {
  if (!w) return null;
  var b = w.kCGWindowBounds || w["kCGWindowBounds"] || {};
  return {
    id: num(w.kCGWindowNumber || w["kCGWindowNumber"], 0),
    layer: num(w.kCGWindowLayer || w["kCGWindowLayer"], 0),
    name: String(w.kCGWindowName || w["kCGWindowName"] || ""),
    owner: String(w.kCGWindowOwnerName || w["kCGWindowOwnerName"] || ""),
    pid: num(w.kCGWindowOwnerPID || w["kCGWindowOwnerPID"], 0),
    alpha: num(w.kCGWindowAlpha || w["kCGWindowAlpha"], 0),
    x: num(b.X || b["X"], 0),
    y: num(b.Y || b["Y"], 0),
    w: num(b.Width || b["Width"], 0),
    h: num(b.Height || b["Height"], 0)
  };
}

function dumpWindows() {
  var raw = $.CGWindowListCopyWindowInfo(1, 0);
  var out = [];
  if (!raw) return out;
  try {
    var list = ObjC.deepUnwrap(raw);
    if (list && list.length) {
      for (var i = 0; i < list.length; i++) {
        var item = oneWindow(list[i]);
        if (item) out.push(item);
      }
      if (out.length) return out;
    }
  } catch (e) {}
  try {
    var n = raw.count;
    for (var j = 0; j < n; j++) {
      var dict = raw.objectAtIndex(j);
      var flat = {};
      var keys = dict.allKeys;
      var kn = keys.count;
      for (var k = 0; k < kn; k++) {
        var key = ObjC.unwrap(keys.objectAtIndex(k));
        var val = dict.objectForKey(key);
        if (key === "kCGWindowBounds") {
          flat[key] = ObjC.deepUnwrap(val) || {};
        } else {
          flat[key] = ObjC.unwrap(val);
        }
      }
      var item2 = oneWindow(flat);
      if (item2) out.push(item2);
    }
  } catch (e2) {}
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

/* Visible area, converted to Quartz (top-left origin) coordinates. */
function visibleQuartz() {
  var full = $.NSScreen.mainScreen.frame;
  var vis = $.NSScreen.mainScreen.visibleFrame;
  var H = full.size.height;
  return {
    x: vis.origin.x,
    y: H - (vis.origin.y + vis.size.height),
    w: vis.size.width,
    h: vis.size.height,
    screenH: H,
    screenW: full.size.width
  };
}

function assumedBox() {
  var vis = visibleQuartz();
  return {
    x: vis.x + (vis.w - 640) / 2,
    y: vis.y + (vis.h - 470) / 2,
    w: 640,
    h: 470,
    assumed: true,
    vis: vis
  };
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
    cy = screenH - (box.y + box.h - fromBottom);
  } else {
    cy = box.y + box.h - fromBottom;
  }
  return { x: cx, y: cy, which: which, count: count, flipped: !!flipped };
}

function screenHeight() {
  try {
    return $.NSScreen.mainScreen.frame.size.height;
  } catch (e) {
    return 768;
  }
}

function run(argv) {
  var cmd = argv[0] || "help";
  var result;
  if (cmd === "windows") {
    result = dumpWindows();
  } else if (cmd === "screen") {
    result = visibleQuartz();
  } else if (cmd === "find") {
    result = findAppWindow(argv[1] || "any");
  } else if (cmd === "click-layout" || cmd === "click-flipped") {
    var kind = argv[1] || "install";
    var which = argv[2] || "primary";
    var count = parseInt(argv[3] || "2", 10);
    var win = findAppWindow(kind);
    var box = win ? contentBox(win) : assumedBox();
    var pt = buttonPoint(box, which, count, cmd === "click-flipped", screenHeight());
    clickAt(pt.x, pt.y);
    result = { ok: true, method: cmd, click: pt, box: box, found: !!win };
  } else {
    result = { error: "unknown command " + cmd };
  }
  return JSON.stringify(result);
}
