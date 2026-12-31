"use strict";
/* Gamer hurry-up overlay renderer. Shadow DOM SVG on normal web pages.
 * Does nothing unless the background reports the feature ready and a live state. */
(function () {
  if (window.__lumiGamerOverlayBound) {
    try { window.__lumiGamerOverlayPaint && window.__lumiGamerOverlayPaint(); } catch (e) { /* ignore */ }
    return;
  }
  window.__lumiGamerOverlayBound = true;

  const api = globalThis.browser || globalThis.chrome;
  if (!api || !api.runtime || typeof api.runtime.sendMessage !== "function") return;

  const HOST_ID = "lumi-gamer-overlay";
  let host = null, shadow = null, root = null;
  let lastPhase = "idle";
  let lastVisual = "idle";
  let dismissReady = false;
  let raf = 0;
  let fadeTimer = 0;
  let pollTimer = 0;

  function reducedMotion() {
    try { return matchMedia("(prefers-reduced-motion: reduce)").matches; } catch (e) { return false; }
  }

  function blockedSurface() {
    if (document.getElementById("lumi-checking-cover")) return true;
    const href = String(location.href || "");
    if (/^(about:|moz-extension:)/i.test(href)) return true;
    return false;
  }

  function ensureHost() {
    host = document.getElementById(HOST_ID);
    if (host && host.shadowRoot) {
      shadow = host.shadowRoot;
      root = shadow.querySelector(".root");
      return;
    }
    host = document.createElement("div");
    host.id = HOST_ID;
    (document.documentElement || document.body).appendChild(host);
    shadow = host.attachShadow({ mode: "open" });
    const css = [
      ':host{all:initial!important;position:fixed!important;inset:0!important;z-index:2147483645!important;pointer-events:none!important}',
      ':host(.capturing){pointer-events:auto!important;cursor:pointer}',
      '.root{width:100%;height:100%}',
      'svg{display:block;width:100%;height:100%;overflow:hidden}',
      'text{font-family:-apple-system,"SF Pro Text",Inter,system-ui,"Helvetica Neue",sans-serif;font-weight:300;font-variant-numeric:tabular-nums}',
      '.gamer{font-weight:900;font-style:italic;letter-spacing:.015em}',
      '.combo{font-weight:800;letter-spacing:-.055em}',
      '.overlay{animation:enter 450ms ease-out both}',
      '@keyframes enter{from{opacity:0}to{opacity:1}}',
      '.pulse{transform-box:view-box;transform-origin:0 0;animation:pulse 350ms ease-in-out infinite alternate}',
      '.pulseFast{transform-box:view-box;transform-origin:0 0;animation:pulse 180ms ease-in-out infinite alternate}',
      '.glowResidual{pointer-events:none}',
      '@keyframes pulse{from{opacity:.76;transform:scale(.99)}to{opacity:1;transform:scale(1.012)}}',
      '.slam{animation:enter 250ms ease-out both}',
      '.followup,.dismiss{transition:opacity 350ms ease-out}',
      '.hidden{opacity:0;visibility:hidden}',
      '.static,.static *{animation:none!important}',
      '.leaving{opacity:0!important;transition:opacity 350ms ease-out}',
      '@media(prefers-reduced-motion:reduce){.pulse,.pulseFast,.pulseVignette,.slam,.followup,.dismiss{animation:none!important;transition:none!important}.overlay{animation:none}}'
    ].join("\n");
    shadow.innerHTML = "<style>" + css + "</style><div class=\"root\"></div>";
    root = shadow.querySelector(".root");
    host.addEventListener("click", onDismiss);
    window.addEventListener("keydown", onKey);
    window.addEventListener("resize", onResize);
  }

  const C = { slate: "#1E222A", cream: "#E5E9F0", blue: "#6A8CAF", red: "#F0545C", urgent: "#FF5A5A" };

  function point(r, deg) {
    const a = (deg - 90) * Math.PI / 180;
    return [+(r * Math.cos(a)).toFixed(2), +(r * Math.sin(a)).toFixed(2)];
  }
  function arc(r, a, b) {
    if (b - a >= 359.99) b = a + 359.99;
    const p = point(r, a), q = point(r, b);
    return "M" + p.join(" ") + " A" + r + " " + r + " 0 " + (b - a > 180 ? 1 : 0) + " 1 " + q.join(" ");
  }
  function text(content, x, y, size, fill, cls, extra) {
    return '<text x="' + x + '" y="' + y + '" text-anchor="middle" font-size="' + size + '" fill="' + (fill || C.cream) + '" class="' + (cls || "") + '" ' + (extra || "") + ">" + content + "</text>";
  }
  function mixColor(a, b, t) {
    const av = [1, 3, 5].map(i => parseInt(a.slice(i, i + 2), 16));
    const bv = [1, 3, 5].map(i => parseInt(b.slice(i, i + 2), 16));
    return "#" + av.map((v, i) => Math.round(v + (bv[i] - v) * t).toString(16).padStart(2, "0")).join("");
  }
  function ringMarkup(st, fraction, accent) {
    const urgent = st.visual === "urgent" || st.visual === "reduced";
    const R = 331, W = urgent ? 58 : 52;
    if (st.phase === "lost") {
      return '<circle id="activeRing" r="' + R + '" fill="none" stroke="' + C.red + '" stroke-opacity=".32" stroke-width="' + W + '" stroke-linecap="butt" stroke-linejoin="miter"/>';
    }
    if (st.phase === "recovered" || fraction >= 0.999) {
      return '<circle id="activeRing" r="' + R + '" fill="none" stroke="' + accent + '" stroke-width="' + W + '" stroke-linecap="butt" stroke-linejoin="miter"/>';
    }
    if (fraction > 0) {
      return '<path id="activeRing" d="' + arc(R, 0, 360 * fraction) + '" fill="none" stroke="' + accent + '" stroke-width="' + W + '" stroke-linecap="butt" stroke-linejoin="miter"/>';
    }
    return "";
  }
  function setGlow(fraction, reduced) {
    const g = root && root.querySelector("#redEdge");
    if (!g) return;
    const p = reduced ? 0.6 : Math.min(1, Math.max(0, (0.25 - fraction) / 0.25));
    const stops = g.querySelectorAll("stop");
    const color = mixColor(C.red, "#B51F36", p);
    stops[0].setAttribute("offset", (0.48 - 0.16 * p).toFixed(3));
    stops[0].setAttribute("stop-color", color);
    stops[1].setAttribute("offset", (0.78 - 0.12 * p).toFixed(3));
    stops[1].setAttribute("stop-color", color);
    stops[1].setAttribute("stop-opacity", (0.06 + 0.28 * p).toFixed(3));
    stops[2].setAttribute("stop-color", color);
    stops[2].setAttribute("stop-opacity", (0.30 + 0.52 * p).toFixed(3));
  }

  function viewBox() {
    const w = innerWidth || 1440, h = innerHeight || 900;
    const viewScale = Math.min(w / 1440, h / 900) || 1;
    const vw = w / viewScale, vh = h / viewScale;
    const vx = (1440 - vw) / 2, vy = (900 - vh) / 2;
    return { vx: vx, vy: vy, vw: vw, vh: vh, viewRect: ' x="' + vx + '" y="' + vy + '" width="' + vw + '" height="' + vh + '"' };
  }

  function render(st) {
    if (!st || st.ready === false || st.phase === "idle" || blockedSurface()) {
      clear();
      return;
    }
    ensureHost();
    const reduced = st.reducedMotion || st.still === true || reducedMotion() || st.visual === "reduced";
    const urgent = st.visual === "urgent" || st.visual === "reduced";
    const ok = st.phase === "recovered";
    const lost = st.phase === "lost";
    host.classList.toggle("capturing", lost);
    const accent = ok ? C.blue : urgent ? C.urgent : C.red;
    const fraction = ok ? 1 : lost ? 0 : Math.max(0, Math.min(1, Number(st.fraction) || 0));
    if (root && root.querySelector("svg") && lastPhase === st.phase && lastVisual === st.visual && st.phase === "countdown") {
      const ring = shadow.getElementById("wheelRing");
      if (ring) ring.innerHTML = ringMarkup(st, fraction, accent);
      if (urgent) setGlow(fraction, reduced);
      return;
    }
    if (root && root.querySelector("svg") && lastPhase === "lost" && st.phase === "lost") {
      const follow = shadow.querySelector(".followup");
      const hint = shadow.querySelector(".dismiss");
      if (follow) follow.classList.toggle("hidden", !st.followup);
      if (hint) hint.classList.toggle("hidden", !st.dismissReady);
      dismissReady = !!st.dismissReady;
      return;
    }
    const combo = Math.max(1, Math.round(Number(st.combo) || 1));
    const cy = (!ok && !lost) ? 540 : 389;
    const vb = viewBox();
    let content = "", top = "", bottom = "";

    if (!ok && !lost) {
      top = '<rect id="headlinePlate" x="' + (urgent ? 365 : 225) + '" y="94" width="' + (urgent ? 710 : 990) + '" height="104" rx="16" fill="' + C.slate + '" fill-opacity=".9"/>' +
        text(urgent ? "HURRY UP!" : "SAVE YOUR COMBO!", 720, 176, urgent ? 90 : 80, accent, "gamer", 'id="headline"');
      content = text("x" + combo, 0, 85, 336, C.cream, "combo") +
        text("Back to your work tab!", 0, 195, 36, C.cream);
    } else if (ok) {
      content = text("OK.", 0, 65, 278, C.cream, "gamer") +
        text("x" + combo + " combo saved", 0, 151, 34, C.cream, "", 'font-weight="400" style="font-weight:400" opacity=".88"');
    } else {
      content = '<g class="slam">' +
        text("Combo", 0, -19, 153, C.cream, "gamer", 'textLength="535" lengthAdjust="spacingAndGlyphs"') +
        text("lost.", 0, 151, 174, C.red, "gamer") + "</g>";
    }

    if (ok) {
      bottom = '<rect x="365" y="790" width="710" height="70" rx="35" fill="' + C.slate + '" fill-opacity=".78"/>' +
        text("Pick up your pen and keep going.", 720, 837, 40, C.cream);
    } else if (lost) {
      dismissReady = !!st.dismissReady;
      bottom = '<g class="followup ' + (st.followup ? "" : "hidden") + '">' +
        '<rect x="435" y="782" width="570" height="68" rx="34" fill="' + C.slate + '" fill-opacity=".78"/>' +
        text("Get back to work anyway.", 720, 829, 40, C.cream) + "</g>" +
        '<g class="dismiss ' + (st.dismissReady ? "" : "hidden") + '">' +
        text("Click or press Space to dismiss", 720, 875, 16, C.cream, "", 'opacity=".65"') + "</g>";
    }

    const pulseClass = urgent && !reduced ? (fraction <= 0.12 ? "pulseFast" : "pulse") : "";
    root.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="' + [vb.vx, vb.vy, vb.vw, vb.vh].join(" ") + '" preserveAspectRatio="xMidYMid meet" role="img" aria-label="Lumi Gamer overlay: ' + st.visual + '">' +
      '<defs><radialGradient id="redEdge" cx="50%" cy="50%" r="72%">' +
      '<stop offset=".48" stop-color="' + C.urgent + '" stop-opacity="0"/>' +
      '<stop offset=".78" stop-color="' + C.red + '" stop-opacity=".10"/>' +
      '<stop offset="1" stop-color="' + C.red + '" stop-opacity=".43"/></radialGradient></defs>' +
      '<g class="overlay' + (reduced ? " static" : "") + '">' +
      '<rect class="viewportFill"' + vb.viewRect + ' fill="' + C.slate + '" fill-opacity="0.60"/>' +
      (urgent ? '<rect class="viewportFill vignette"' + vb.viewRect + ' fill="url(#redEdge)"/>' : "") +
      '<g transform="translate(720 ' + cy + ')' + ((!ok && !lost) ? " scale(.88)" : "") + '">' +
      '<circle r="' + (331 - (urgent ? 29 : 26)) + '" fill="' + C.slate + '" fill-opacity=".52"/>' +
      '<g class="' + pulseClass + '" id="wheelRing">' + ringMarkup(st, fraction, accent) + "</g>" +
      content + "</g>" + top + bottom +
      "</g></svg>";
    if (urgent) setGlow(fraction, reduced);
    lastPhase = st.phase;
    lastVisual = st.visual;
  }

  function clear() {
    if (raf) { cancelAnimationFrame(raf); raf = 0; }
    if (fadeTimer) { clearTimeout(fadeTimer); fadeTimer = 0; }
    dismissReady = false;
    lastPhase = "idle";
    lastVisual = "idle";
    if (pollTimer) { clearInterval(pollTimer); pollTimer = 0; }
    if (host) {
      host.classList.remove("capturing");
      if (root) root.innerHTML = "";
    }
  }

  function fadeOut() {
    if (!root) return;
    const g = root.querySelector(".overlay");
    if (g) g.classList.add("leaving");
    if (host) host.classList.remove("capturing");
    dismissReady = false;
    fadeTimer = setTimeout(clear, 400);
  }

  function onDismiss() {
    if (lastPhase !== "lost" || !dismissReady) return;
    try { api.runtime.sendMessage({ cmd: "gamer-overlay-dismiss" }); } catch (e) { /* ignore */ }
    fadeOut();
  }
  function onKey(e) {
    if (e.code === "Space" && lastPhase === "lost") {
      e.preventDefault();
      if (!e.repeat) onDismiss();
    }
  }
  function onResize() {
    if (!root) return;
    const svg = root.querySelector("svg");
    if (!svg) return;
    const vb = viewBox();
    svg.setAttribute("viewBox", [vb.vx, vb.vy, vb.vw, vb.vh].join(" "));
    svg.querySelectorAll(".viewportFill").forEach(function (e) {
      e.setAttribute("x", vb.vx); e.setAttribute("y", vb.vy);
      e.setAttribute("width", vb.vw); e.setAttribute("height", vb.vh);
    });
  }

  async function pull() {
    let st = null;
    try { st = await api.runtime.sendMessage({ cmd: "gamer-overlay-state" }); } catch (e) { st = null; }
    if (!st || st.ready !== true || st.phase === "idle") { clear(); return; }
    render(st);
    if (!pollTimer && (st.phase === "countdown" || st.phase === "lost" || st.phase === "recovered")) {
      pollTimer = setInterval(function () { pull().catch(function () {}); }, 100);
    }
  }

  window.__lumiGamerOverlayPaint = function () { pull().catch(function () {}); };

  try {
    api.runtime.onMessage.addListener(function (msg) {
      if (!msg) return;
      if (msg.cmd === "gamer-overlay-paint") {
        if (msg.state) render(msg.state);
        else pull().catch(function () {});
      }
      if (msg.cmd === "gamer-overlay-clear") fadeOut();
    });
  } catch (e) { /* ignore */ }

  if (window.LUMI_OVERLAY_HARNESS_STATE) {
    render(window.LUMI_OVERLAY_HARNESS_STATE);
    window.addEventListener("load", function () { render(window.LUMI_OVERLAY_HARNESS_STATE); });
  } else pull().catch(function () {});
})();
