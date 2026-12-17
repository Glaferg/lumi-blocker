"use strict";
/*
 * Thorough Mode installer. One template: Lumi stays in place, and the heading,
 * each line, and the bottom button fade in. Lumi fades only on the first screen.
 */
(function (root) {
  const LUMI = {
    blue: "icons/lumi-active.svg",
    dashed: "icons/lumi-dashed.svg",
    galaxy: "icons/lumi-happy.svg"
  };
  /*
   * PLACEHOLDER (1.9.2.0): the public release page the helper installers are
   * downloaded from. Replace with the real repository before shipping.
   * Assets needed on that release (built by tools/release-zip.js):
   *   Install-Lumi-mac.zip      Install Lumi.app + Install Lumi.command
   *   Install-Lumi.exe          the CI-built one-file Windows installer (2.1.1)
   * 2.1.0: no background download (antivirus blocked it). The helper screen shows a
   * plain link to releases/latest/download/<asset>, so the newest installer for this
   * platform downloads straight from GitHub and nobody lands on the release page.
   */
  const LUMI_RELEASES = "https://github.com/Glaferg/lumi-blocker/releases/latest/download/";
  const RELEASE_ASSETS = { mac: "Install-Lumi-mac.zip", win: "Install-Lumi.exe" };
  function releaseAssetUrl(os) {
    const id = normalizePlatform(os);
    return RELEASE_ASSETS[id] ? LUMI_RELEASES + RELEASE_ASSETS[id] : "";
  }
  /* After the onboarding survey sends someone here, send them back to finish. */
  function onboardingResume(search) {
    const q = new URLSearchParams(String(search || "").replace(/^\?/, ""));
    if (q.get("from") !== "onboarding") return "";
    if (q.get("next") === "sorter") {
      const size = q.get("size") || "100";
      return "sorter.html?from=onboarding&size=" + encodeURIComponent(size);
    }
    return "onboarding.html#done";
  }

  const SCREENS = [
    {
      id: "know",
      lumi: "blue",
      heading: "Things to know",
      lines: [
        { text: "I'll install my brain on your device. It takes 4GB." },
        { text: "It's a model called Gemma.", mute: true },
        { text: "It allows me to notice webpages that look productive, but are actually distracting." }
      ],
      button: "Press Enter to continue"
    },
    {
      id: "privacy",
      lumi: "blue",
      heading: "Your data stays on your computer.",
      lines: [
        { text: "I read page titles, searches and some page text to decide what's distracting" },
        { text: "That goes only to Gemma and Lumi's helper app, both on this computer. Never to us" },
        { text: "If something goes wrong, please tell my developer. Otherwise they will never know", mute: true },
        { text: "Please send thanks or donate! It's the only way we know who uses Lumi Blocker", mute: true }
      ],
      button: "Press Enter to continue"
    },
    {
      id: "install",
      lumi: "blue",
      heading: "I need a small helper app.",
      lines: [
        { text: "It installs Ollama, the free app that runs Gemma on this computer, and gets Gemma ready" },
        { text: "It lets Lumi talk to Gemma, and nothing else on this computer changes" },
        { text: "It goes to your Downloads. Nothing runs until you open it", mute: true },
        { text: "You can remove it later", mute: true }
      ],
      link: "Click link to download the installer!",
      button: "Press Enter to continue"
    },
    {
      id: "getting",
      lumi: "dashed",
      heading: "Getting ready",
      lines: [
        { text: "Open Install-Lumi-mac.zip in Downloads, then double-click Install Lumi.app." },
        { text: "If macOS says it can't check the app, open System Settings > Privacy & Security, choose Open Anyway, then open Install Lumi.app again." }
      ],
      crossfade: true,
      button: "Press Enter to continue",
      wait: true
    },
    {
      id: "complete",
      lumi: "galaxy",
      heading: "Installation Complete!",
      lines: [],
      button: "Press Enter to continue"
    },
    {
      id: "ready",
      lumi: "blue",
      heading: "Ready.",
      lines: [],
      button: "Press Enter to continue"
    }
  ];

  const MAC_BLOCKED = "Gemma blocked (OLLAMA_ORIGINS). Open Install Lumi.app again, or quit and reopen Ollama.";
  const WIN_BLOCKED = "Gemma blocked (OLLAMA_ORIGINS). Run Install Lumi again, or quit and reopen Ollama.";

  function normalizePlatform(info) {
    const os = typeof info === "string" ? info : (info && info.os);
    const key = String(os || "mac").toLowerCase();
    if (key === "win" || key === "windows") return "win";
    if (key === "mac" || key === "darwin" || key === "macos") return "mac";
    return "other";
  }

  function screensFor(os) {
    const id = normalizePlatform(os);
    if (id === "mac") return SCREENS;
    if (id === "win") {
      return SCREENS.map(function (s) {
        if (s.id !== "getting") return s;
        return Object.assign({}, s, { lines: [
          { text: "Open Install-Lumi.exe in Downloads." },
          { text: "If Windows says it protected your PC, choose More info, then Run anyway." },
          { text: "Antivirus such as Norton may ask first. It's safe to allow.", mute: true }
        ] });
      });
    }
    return [
      SCREENS[0],
      SCREENS[1],
      {
        id: "unavailable",
        lumi: "blue",
        heading: "The guided installer isn't available on this computer yet.",
        lines: [
          { text: "Thorough Mode setup is ready for Mac and Windows." },
          { text: "A guided installer for this system will come later.", mute: true }
        ],
        button: "OK"
      }
    ];
  }

  function blockedHint(os) {
    return normalizePlatform(os) === "win" ? WIN_BLOCKED : MAC_BLOCKED;
  }

  function createInstaller(env) {
    env = env || {};
    const screens = screensFor(env.platform).map(function (s) {
      if (s.id === "ready" && env.readyButton) return Object.assign({}, s, { button: env.readyButton });
      return s;
    });
    let index = 0;
    let introduced = false;
    let downloaded = false;
    let thorough = false;
    const history = [];

    function cur() { return screens[index]; }
    function snapshot() {
      const s = cur();
      return {
        id: s.id,
        lumi: s.lumi,
        heading: s.heading,
        lines: s.lines.map(line => Object.assign({}, line)),
        button: s.button,
        lumiFades: !introduced,
        crossfade: !!s.crossfade && index > 0,
        link: s.link || "",
        linkUrl: s.link ? releaseAssetUrl(env.platform) : "",
        index: index
      };
    }
    function go(id) {
      const i = screens.findIndex(s => s.id === id);
      if (i < 0) return;
      index = i;
      introduced = true;
      history.push(id);
      if (env.onScreen) env.onScreen(snapshot());
    }
    async function markReady() {
      if (thorough) return;
      thorough = true;
      if (env.setLevel) await env.setLevel("thorough");
    }
    async function poll() {
      if (cur().id !== "getting") return snapshot();
      const r = env.probe ? await env.probe() : null;
      const gemma = r && r.gemma;
      const ok = !!(gemma && gemma.reachable && gemma.model);
      if (!ok) {
        const snap = snapshot();
        if (gemma && gemma.blocked) {
          snap.blocked = true;
          snap.lines = snap.lines.concat([{
            text: blockedHint(env.platform)
          }]);
        }
        return snap;
      }
      go("complete");
      if (env.pause) await env.pause();
      go("ready");
      await markReady();
      return snapshot();
    }
    async function advance() {
      const s = cur();
      if (s.wait) return snapshot();
      if (s.id === "ready") {
        if (env.onFinished) await env.onFinished();
        return snapshot();
      }
      if (s.download && !downloaded) {
        downloaded = true;
        try { if (env.download) await env.download(); }
        catch (e) { /* Getting ready still explains where the file goes. */ }
      }
      if (s.id === "complete") {
        go("ready");
        await markReady();
        return snapshot();
      }
      if (s.id === "unavailable") return snapshot();
      const next = screens[index + 1];
      if (!next) return snapshot();
      go(next.id);
      if (next.wait) return poll();
      return snapshot();
    }
    function start() {
      history.push(screens[0].id);
      return snapshot();
    }
    return {
      start: start,
      advance: advance,
      poll: poll,
      snapshot: snapshot,
      history: function () { return history.slice(); }
    };
  }

  const api = {
    SCREENS: SCREENS, LUMI: LUMI, createInstaller: createInstaller,
    LUMI_RELEASES: LUMI_RELEASES, RELEASE_ASSETS: RELEASE_ASSETS, releaseAssetUrl: releaseAssetUrl,
    onboardingResume: onboardingResume,
    normalizePlatform: normalizePlatform, screensFor: screensFor, blockedHint: blockedHint
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.LumiInstall = api;

  function boot() {
    const stage = document.getElementById("stage");
    if (!stage || !root.LumiInstall) return;
    const browserApi = root.browser;
    const lumi = document.getElementById("lumi");
    const heading = document.getElementById("heading");
    const lines = document.getElementById("lines");
    const go = document.getElementById("go");
    let shown = false;

    function paint(state) {
      const src = LUMI[state.lumi] || LUMI.blue;
      let img = lumi.querySelector("img");
      if (!img) {
        img = document.createElement("img");
        img.alt = "";
        img.width = 128;
        img.height = 128;
        lumi.appendChild(img);
      }
      if (state.crossfade && img.getAttribute("src") && img.getAttribute("src") !== src) {
        const over = document.createElement("img");
        over.className = "cross";
        over.alt = "";
        over.width = 128;
        over.height = 128;
        over.src = src;
        lumi.appendChild(over);
        requestAnimationFrame(() => over.classList.add("show"));
        setTimeout(() => { img.src = src; if (over.parentNode) over.remove(); }, 520);
      } else if (img.getAttribute("src") !== src) img.src = src;
      if (!shown && state.lumiFades) {
        lumi.classList.remove("still");
        lumi.classList.add("intro");
      } else {
        lumi.classList.remove("intro");
        lumi.classList.add("still");
      }
      shown = true;
      heading.textContent = state.heading;
      heading.className = "beat";
      lines.textContent = "";
      const beats = [heading];
      for (let i = 0; i < state.lines.length; i++) {
        const p = document.createElement("p");
        p.className = "beat";
        const span = document.createElement("span");
        if (state.lines[i].mute) span.className = "mute";
        span.textContent = state.lines[i].text;
        p.appendChild(span);
        lines.appendChild(p);
        beats.push(p);
      }
      if (state.link && state.linkUrl) {
        const p = document.createElement("p");
        p.className = "beat link-line";
        const a = document.createElement("a");
        a.id = "installer-link";
        a.className = "installer-link";
        a.href = state.linkUrl;
        a.textContent = state.link;
        p.appendChild(a);
        lines.appendChild(p);
        beats.push(p);
      }
      go.textContent = state.button;
      go.className = "lumi-fill beat";
      beats.push(go);
      const total = 1500;
      const fade = 650;
      const last = Math.max(0, total - fade);
      const gaps = Math.max(1, beats.length - 1);
      const step = last / gaps;
      for (let n = 0; n < beats.length; n++) {
        const el = beats[n];
        const start = beats.length === 1 ? last : step * n;
        setTimeout(() => el.classList.add("show"), start + (state.lumiFades ? 200 : 0));
      }
    }

    async function liveProbe() {
      let helper = false;
      let native = null;
      try {
        if (browserApi && browserApi.runtime && browserApi.runtime.connectNative) {
          native = browserApi.runtime.connectNative("firefox_ctl");
          helper = true;
          await new Promise((resolve) => {
            const timer = setTimeout(resolve, 1200);
            native.onMessage.addListener((msg) => {
              if (msg && (msg.type === "hello" || msg.type === "gemmaStatusResult")) {
                clearTimeout(timer);
                resolve();
              }
            });
            try { native.postMessage({ type: "gemmaStatus", rid: 1 }); } catch (e) { /* still a helper */ }
          });
        }
      } catch (e) { helper = false; }
      try { if (native && native.disconnect) native.disconnect(); } catch (e) { /* closed */ }
      let gemma = { reachable: false, model: "" };
      try {
        const status = await browserApi.runtime.sendMessage({ cmd: "installer-status" });
        if (status && status.gemma) gemma = status.gemma;
        if (status && status.helper) helper = true;
      } catch (e) { /* background is quiet */ }
      return { helper: helper, gemma: gemma };
    }

    let painted = "";
    function show(state) {
      if (!state) return;
      const mark = state.id + (state.blocked ? ":blocked" : "");
      if (mark === painted) return;
      painted = mark;
      paint(state);
    }
    async function startMachine() {
      let platform = "mac";
      try {
        if (browserApi && browserApi.runtime && typeof browserApi.runtime.getPlatformInfo === "function") {
          platform = (await browserApi.runtime.getPlatformInfo()).os;
        }
      } catch (e) { platform = "mac"; }
      /* Screenshots and tests on other systems can ask for the Mac or Windows steps. */
      const asked = new URLSearchParams(location.search).get("platform");
      if (asked === "mac" || asked === "win") platform = asked;
      const resume = onboardingResume(location.search);
      const machine = createInstaller({
        platform: platform,
        probe: liveProbe,
        download: null,
        setLevel: (level) => browserApi.runtime.sendMessage({ cmd: "set-level", level: level }),
        pause: () => new Promise(r => setTimeout(r, 1600)),
        onScreen: show,
        readyButton: resume ? "Continue setup" : "",
        onFinished: resume ? () => { window.location.href = resume; } : null
      });
      show(machine.start());
      return machine;
    }
    const started = startMachine();
    async function onAdvance() {
      const machine = await started;
      show(await machine.advance());
    }
    go.addEventListener("click", onAdvance);
    const onLink = (e) => !!(e.target && e.target.closest && e.target.closest("#installer-link"));
    document.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !onLink(e)) onAdvance();
    });
    stage.addEventListener("click", (e) => {
      if (e.target === go || go.contains(e.target) || onLink(e)) return;
      onAdvance();
    });
    setInterval(async () => {
      const machine = await started;
      if (machine.snapshot().id !== "getting") return;
      const next = await machine.poll();
      show(next);
    }, 3000);
  }

  if (typeof document !== "undefined" && document.getElementById) {
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
    else boot();
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
