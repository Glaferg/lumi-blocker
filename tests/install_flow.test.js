"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");
const install = require("../extension/install.js");

test("installer screens share one template and the dashed Lumi", () => {
  const html = fs.readFileSync(path.join(__dirname, "../extension/install.html"), "utf8");
  assert.match(html, /id="lumi"/);
  assert.match(html, /id="heading"/);
  assert.match(html, /id="lines"/);
  assert.match(html, /id="go"/);
  assert.doesNotMatch(html, /Things to know/);
  const ids = install.SCREENS.map(s => s.id);
  assert.deepStrictEqual(ids, ["know", "privacy", "install", "getting", "complete", "ready"]);
  assert.strictEqual(install.LUMI.dashed, "icons/lumi-dashed.svg");
  assert.strictEqual(install.SCREENS[0].button, "Press Enter to continue");
  // 1.9.2.0: the helper screen says what the helper does and asks first.
  // 2.1.0: no background download; the helper screen shows a plain link.
  assert.strictEqual(install.SCREENS[2].button, "Press Enter to continue");
  assert.match(install.SCREENS[2].heading, /helper app/i);
  assert.strictEqual(install.SCREENS[2].link, "Click link to download the installer!");
  assert.ok(!install.SCREENS[2].download);
  const consent = install.SCREENS[2].lines.map(l => l.text).join(" ");
  assert.match(consent, /Ollama/);
  assert.match(consent, /Gemma/);
  assert.match(consent, /Downloads/);
  assert.match(consent, /Nothing runs until you open it/i);
  assert.doesNotMatch(JSON.stringify(install.SCREENS), /github/i, "users never see GitHub");
  // Privacy wording matches what Lumi does.
  assert.strictEqual(install.SCREENS[1].heading, "Your data stays on your computer.");
  assert.doesNotMatch(JSON.stringify(install.SCREENS), /zero data|never leaves your device/i);
  assert.match(install.SCREENS[1].lines.map(l => l.text).join(" "), /Gemma and Lumi's helper app, both on this computer\. Never to us/);
  assert.strictEqual(install.SCREENS[3].lumi, "dashed");
  assert.match(install.SCREENS[3].lines[0].text, /Install-Lumi-mac\.zip/);
  assert.match(install.SCREENS[3].lines[1].text, /Privacy & Security/);
  assert.strictEqual(install.SCREENS[4].heading, "Installation Complete!");
  assert.strictEqual(install.SCREENS[4].lumi, "galaxy");
  assert.strictEqual(install.SCREENS[5].heading, "Ready.");
  const css = fs.readFileSync(path.join(__dirname, "../extension/install.css"), "utf8");
  assert.match(css, /position:\s*fixed/);
  assert.match(css, /@keyframes soft \{[^}]*opacity:\s*0/);
  assert.doesNotMatch(css, /@keyframes[\s\S]*transform/);
});

test("helper missing stays on Getting ready; helper present reaches Ready", async () => {
  const downloads = [];
  const missing = install.createInstaller({
    probe: async () => ({ helper: false, gemma: { reachable: false, model: "" } }),
    download: async () => { downloads.push("missing"); }
  });
  const first = missing.start();
  assert.strictEqual(first.id, "know");
  assert.strictEqual(first.lumiFades, true);
  assert.strictEqual((await missing.advance()).id, "privacy");
  assert.strictEqual(missing.snapshot().lumiFades, false);
  assert.strictEqual((await missing.advance()).id, "install");
  assert.strictEqual((await missing.advance()).id, "getting");
  assert.deepStrictEqual(downloads, [], "2.1.0: nothing downloads in the background");
  assert.strictEqual((await missing.poll()).id, "getting");

  const levels = [];
  const seen = [];
  const present = install.createInstaller({
    probe: async () => ({ helper: true, gemma: { reachable: true, model: "gemma3:4b" } }),
    download: async () => { downloads.push("present"); },
    setLevel: async (level) => { levels.push(level); },
    pause: async () => {},
    onScreen: (state) => { seen.push(state.id); }
  });
  present.start();
  await present.advance();
  await present.advance();
  const done = await present.advance();
  assert.strictEqual(done.id, "ready");
  assert.ok(seen.includes("getting"), seen.join(","));
  assert.ok(seen.includes("complete"), seen.join(","));
  assert.deepStrictEqual(levels, ["thorough"]);
  assert.ok(!downloads.includes("present"));

  const blocked = install.createInstaller({
    probe: async () => ({ helper: true, gemma: { reachable: false, blocked: true, model: "" } }),
    pause: async () => {}
  });
  blocked.start();
  await blocked.advance();
  await blocked.advance();
  const stuck = await blocked.advance();
  assert.strictEqual(stuck.id, "getting");
  assert.strictEqual(stuck.blocked, true);
  assert.match(stuck.lines.map(line => line.text).join(" "), /OLLAMA_ORIGINS/);
  assert.match(stuck.lines.map(line => line.text).join(" "), /quit and reopen Ollama/);
});

test("Install Lumi.command dry-run and shellcheck", () => {
  const script = path.join(__dirname, "../installer/Install Lumi.command");
  const dry = spawnSync("bash", [script, "--dry-run"], { encoding: "utf8" });
  assert.strictEqual(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /ollama pull gemma3:4b/);
  assert.match(dry.stdout, /firefox-ctl@gabriel\.local/);
  assert.match(dry.stdout, /OLLAMA_ORIGINS/);
  assert.match(dry.stdout, /Contents\/Resources\/ollama/);
  assert.match(dry.stdout, /Lumi Thorough Mode dry-run complete\./);
  assert.doesNotMatch(dry.stdout, /sudo|brew |python3/);
  const text = fs.readFileSync(script, "utf8");
  assert.match(text, /Lumi Thorough Mode installed\./);
  assert.match(text, /exit 0\s*$/);
  assert.doesNotMatch(text, /sudo|brew |python3/);
  assert.doesNotMatch(text, /moz-extension:\/\/\*/);
  assert.match(text, /__LUMI_ORIGIN__/);
  assert.match(text, /--uninstall/);
  assert.match(text, /api\/show/);
  assert.match(text, /Restart Ollama now/);
  assert.match(text, /unsetenv OLLAMA_ORIGINS/);
  assert.doesNotMatch(text, /make login item/);
  const check = spawnSync("shellcheck", [script], { encoding: "utf8" });
  if (check.error && check.error.code === "ENOENT") {
    assert.fail("shellcheck is not installed");
  }
  assert.strictEqual(check.status, 0, check.stdout + check.stderr);
});

test("platform screens: Mac stays as-is, Windows gets its own steps, others see a gentle note", async () => {
  assert.strictEqual(install.normalizePlatform({ os: "mac" }), "mac");
  assert.strictEqual(install.normalizePlatform({ os: "win" }), "win");
  assert.strictEqual(install.normalizePlatform({ os: "linux" }), "other");
  assert.strictEqual(install.normalizePlatform({ os: "android" }), "other");
  assert.strictEqual(install.normalizePlatform(), "mac");

  const macIds = install.screensFor("mac").map(s => s.id);
  assert.deepStrictEqual(macIds, install.SCREENS.map(s => s.id));
  assert.strictEqual(install.screensFor("mac"), install.SCREENS);
  assert.match(install.screensFor("mac").find(s => s.id === "getting").lines[0].text, /Install Lumi\.app/);
  assert.match(install.screensFor("mac").find(s => s.id === "getting").lines[1].text, /Privacy & Security/);
  assert.match(install.blockedHint("mac"), /Install Lumi\.app/);

  const winGetting = install.screensFor("win").find(s => s.id === "getting");
  assert.match(winGetting.lines[0].text, /^Open Install-Lumi\.exe in Downloads\.$/);
  assert.match(winGetting.lines[1].text, /protected your PC.*More info, then Run anyway/);
  assert.doesNotMatch(winGetting.lines.map(l => l.text).join(" "), /Install Lumi\.command|\.zip|Extract all/);
  assert.match(winGetting.lines[2].text, /Norton.*safe to allow/);
  assert.match(winGetting.lines[1].text, /Windows/);
  assert.doesNotMatch(winGetting.lines[1].text, /Privacy & Security|macOS/);
  assert.match(install.blockedHint("win"), /Run Install Lumi again/);
  assert.match(install.blockedHint("win"), /quit and reopen Ollama/);
  assert.doesNotMatch(install.blockedHint("win"), /Install Lumi\.command/);

  const otherIds = install.screensFor("linux").map(s => s.id);
  assert.deepStrictEqual(otherIds, ["know", "privacy", "unavailable"]);
  const note = install.screensFor("linux").find(s => s.id === "unavailable");
  assert.match(note.heading, /isn't available on this computer yet/i);
  assert.match(note.lines.map(l => l.text).join(" "), /Mac and Windows/);
});

test("Windows installer flow downloads steps stay on Getting ready when Gemma is blocked", async () => {
  const downloads = [];
  const blocked = install.createInstaller({
    platform: "win",
    probe: async () => ({ helper: true, gemma: { reachable: false, blocked: true, model: "" } }),
    download: async () => { downloads.push("win"); },
    pause: async () => {}
  });
  blocked.start();
  await blocked.advance();
  await blocked.advance();
  const stuck = await blocked.advance();
  assert.strictEqual(stuck.id, "getting");
  assert.strictEqual(stuck.blocked, true);
  assert.deepStrictEqual(downloads, []);
  const text = stuck.lines.map(line => line.text).join(" ");
  assert.match(text, /Open Install-Lumi\.exe in Downloads\./);
  assert.match(text, /Run Install Lumi again/);
  assert.doesNotMatch(text, /Install Lumi\.command|Privacy & Security|macOS/);
});

test("other platforms skip the download and show a gentle unavailable screen", async () => {
  const downloads = [];
  const other = install.createInstaller({
    platform: "linux",
    download: async () => { downloads.push("should-not-run"); }
  });
  other.start();
  assert.strictEqual((await other.advance()).id, "privacy");
  const done = await other.advance();
  assert.strictEqual(done.id, "unavailable");
  assert.match(done.heading, /isn't available on this computer yet/i);
  assert.strictEqual((await other.advance()).id, "unavailable");
  assert.deepStrictEqual(downloads, []);
});

test("the extension boot uses getPlatformInfo and downloads the helper from the public release (not bundled)", () => {
  const src = fs.readFileSync(path.join(__dirname, "../extension/install.js"), "utf8");
  assert.match(src, /getPlatformInfo/);
  assert.doesNotMatch(src, /installer\//);
  assert.match(src, /PLACEHOLDER/);
  assert.strictEqual(install.LUMI_RELEASES, "https://github.com/Glaferg/lumi-blocker/releases/latest/download/");
  assert.strictEqual(install.releaseAssetUrl("mac"), install.LUMI_RELEASES + "Install-Lumi-mac.zip");
  assert.strictEqual(install.releaseAssetUrl("win"), install.LUMI_RELEASES + "Install-Lumi.exe");
  assert.strictEqual(install.releaseAssetUrl("linux"), "");
  assert.doesNotMatch(src, /downloads\.download\(/, "2.1.0: no background fetch");
  assert.match(src, /installer-link/);
  const m = install.createInstaller({ platform: "win" });
  m.start();
  assert.strictEqual(m.snapshot().linkUrl, "");
  const cmd = path.join(__dirname, "../installer/windows/Install Lumi.cmd");
  const zip = path.join(__dirname, "../installer/windows/Install Lumi.zip.bin");
  const source = path.join(__dirname, "../installer/windows/SOURCE.json");
  assert.ok(fs.existsSync(cmd), "Install Lumi.cmd");
  assert.ok(fs.existsSync(zip), "Install Lumi.zip");
  assert.ok(fs.existsSync(source), "SOURCE.json");
  const meta = JSON.parse(fs.readFileSync(source, "utf8"));
  assert.match(meta.repo, /lumi-blocker-windows-installer/);
  assert.strictEqual(meta.entry, "Install Lumi.cmd");
  assert.strictEqual(meta.branch, "cursor/refine-windows-installer-6a2a");
  const packed = fs.readFileSync(cmd, "utf8");
  // The CI-tested launcher hands off to Launch-Lumi.vbs (hidden console), which runs Install-Lumi.ps1.
  if (/Launch-Lumi\.vbs/.test(packed)) {
    const vbs = fs.readFileSync(path.join(__dirname, "../installer/windows/Launch-Lumi.vbs"), "utf8");
    assert.match(vbs, /Install-Lumi\.ps1/);
    assert.match(vbs, /WindowStyle Hidden/);
  } else {
    assert.match(packed, /Install-Lumi\.ps1/);
  }
  assert.ok(!fs.existsSync(path.join(__dirname, "../extension/installer")), "no installer inside the add-on");
  const css = fs.readFileSync(path.join(__dirname, "../extension/install.css"), "utf8");
  assert.doesNotMatch(css, /#c00|#f00|red\b|#[0-9a-f]*000000/i);
});

test("Install Lumi.command uses warm steps, ~/Library/Logs, soft palette, and is not inside the add-on", () => {
  const script = path.join(__dirname, "../installer/Install Lumi.command");
  const text = fs.readFileSync(script, "utf8");
  assert.ok(!fs.existsSync(path.join(__dirname, "../extension/installer/Install Lumi.command")));
  const syntax = spawnSync("bash", ["-n", script], { encoding: "utf8" });
  assert.strictEqual(syntax.status, 0, syntax.stderr);
  assert.match(text, /Step \$\{num\} of \$\{TOTAL_STEPS\}/);
  assert.match(text, /Library\/Logs\/Lumi\/install\.log/);
  assert.doesNotMatch(text, /system override|hardware|medical|diagnosis|symptom/i);
  assert.doesNotMatch(text, /48;2;0;0;0|48;5;0|\033\[40m|\033\[31m/);
});


test("after the survey, the installer sends the person back to finish onboarding", async () => {
  assert.strictEqual(install.onboardingResume(""), "");
  assert.strictEqual(install.onboardingResume("?foo=1"), "");
  assert.strictEqual(install.onboardingResume("?from=onboarding"), "onboarding.html#done");
  assert.strictEqual(install.onboardingResume("from=onboarding&next=done"), "onboarding.html#done");
  assert.strictEqual(install.onboardingResume("?from=onboarding&next=sorter&size=50"), "sorter.html?from=onboarding&size=50");
  let finished = 0;
  const m = install.createInstaller({
    readyButton: "Continue setup",
    probe: async () => ({ helper: true, gemma: { reachable: true, model: "gemma3:4b" } }),
    onFinished: async () => { finished += 1; },
    pause: async () => {}
  });
  let snap = m.start();
  snap = await m.advance(); // privacy
  snap = await m.advance(); // install (download)
  snap = await m.advance(); // getting, and poll jumps to ready when the helper is already there
  if (snap.id !== "ready") snap = await m.poll();
  assert.strictEqual(snap.id, "ready", snap.id);
  assert.strictEqual(snap.button, "Continue setup");
  snap = await m.advance();
  assert.strictEqual(finished, 1);
  assert.strictEqual(snap.id, "ready");
});
