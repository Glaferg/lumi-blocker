"use strict";
/* Install Lumi.app: zip layout, engine protocol in the window, and a fake-AppKit run. */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const install = require("../tools/release-zip.js");
const ui = require("../installer/mac/installer-ui.js");

const EXT = path.join(__dirname, "../extension");
const ORIGIN = "moz-extension://0a1b2c3d-1111-2222-3333-444455556666";
const ROOT = path.join(__dirname, "..");
const getText = async (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
const getBytes = async (p) => new Uint8Array(fs.readFileSync(path.join(ROOT, p)));

async function buildZip(dir) {
  const zip = await install.buildMacZip(getText, getBytes, ORIGIN);
  const out = path.join(dir, "Install Lumi.zip");
  fs.writeFileSync(out, zip);
  return out;
}

test("the Mac download is Install Lumi.app plus the Terminal fallback, with exec bits and the origin", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lumi-app-"));
  const zipPath = await buildZip(dir);
  const py = spawnSync("python3", ["-c", `
import json, sys, zipfile, plistlib
z = zipfile.ZipFile(sys.argv[1])
assert z.testzip() is None
info = {i.filename: {"mode": (i.external_attr >> 16), "size": i.file_size} for i in z.infolist()}
plist = plistlib.loads(z.read("Install Lumi.app/Contents/Info.plist"))
print(json.dumps({"info": info, "plist": plist,
  "engine": z.read("Install Lumi.app/Contents/Resources/Install Lumi.command").decode(),
  "fallback": z.read("Install Lumi.command").decode()}))
`, zipPath], { encoding: "utf8" });
  assert.strictEqual(py.status, 0, py.stderr);
  const r = JSON.parse(py.stdout);
  const names = Object.keys(r.info);
  for (const n of ["Install Lumi.app/", "Install Lumi.app/Contents/Info.plist", "Install Lumi.app/Contents/PkgInfo",
    "Install Lumi.app/Contents/MacOS/Install Lumi", "Install Lumi.app/Contents/Resources/Install Lumi.command",
    "Install Lumi.app/Contents/Resources/installer-ui.js", "Install Lumi.app/Contents/Resources/Lumi.icns",
    "Install Lumi.app/Contents/Resources/lumi-active.png", "Install Lumi.app/Contents/Resources/lumi-happy.png",
    "Install Lumi.command"]) assert.ok(names.includes(n), n);
  assert.strictEqual(r.info["Install Lumi.app/Contents/MacOS/Install Lumi"].mode, 0o100755);
  assert.strictEqual(r.info["Install Lumi.app/Contents/Resources/Install Lumi.command"].mode, 0o100755);
  assert.strictEqual(r.info["Install Lumi.command"].mode, 0o100755);
  assert.strictEqual(r.info["Install Lumi.app/"].mode, 0o40755);
  assert.strictEqual(r.plist.CFBundleExecutable, "Install Lumi");
  assert.strictEqual(r.plist.CFBundlePackageType, "APPL");
  assert.ok(r.plist.NSAppleEventsUsageDescription);
  for (const text of [r.engine, r.fallback]) {
    assert.ok(text.includes(`ORIGIN="\${LUMI_ORIGIN:-${ORIGIN}}"`));
    assert.ok(!text.includes("__LUMI_ORIGIN__"));
  }
  assert.strictEqual(r.engine, r.fallback);
  // 1.9.2.0: the add-on no longer builds or ships the installer.
  const src = fs.readFileSync(path.join(EXT, "install.js"), "utf8");
  assert.doesNotMatch(src, /buildMacZip\(|installer\//);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("every file the release zip needs is in the repo, and none ships inside the add-on", () => {
  for (const f of install.MAC_APP_FILES) {
    if (!f.src) continue;
    assert.ok(fs.existsSync(path.join(ROOT, f.src)), f.src);
  }
  assert.ok(!fs.existsSync(path.join(EXT, "installer")), "extension/installer is gone in 1.9.2.0");
  const sc = spawnSync("shellcheck", [path.join(__dirname, "../installer/mac/launcher.sh")], { encoding: "utf8" });
  assert.strictEqual(sc.status, 0, sc.stdout + sc.stderr);
  const chk = spawnSync(process.execPath, ["--check", path.join(__dirname, "../installer/mac/installer-ui.js")], { encoding: "utf8" });
  assert.strictEqual(chk.status, 0, chk.stderr);
});

test("Mac setup page points at Install Lumi.app and Open Anyway", () => {
  const install = require("../extension/install.js");
  const mac = install.screensFor("mac").find(s => s.id === "getting");
  assert.match(mac.lines[0].text, /Install-Lumi-mac\.zip/);
  assert.match(mac.lines[0].text, /Install Lumi\.app/);
  assert.match(mac.lines[1].text, /Privacy & Security/);
  assert.match(mac.lines[1].text, /Open Anyway/);
  assert.match(install.blockedHint("mac"), /Install Lumi\.app/);
});

test("window state follows the engine: steps, progress, ask, done, fail", () => {
  let s = ui.initialState();
  let v = ui.viewFor(s);
  assert.strictEqual(s.screen, "welcome");
  assert.deepStrictEqual(v.buttons.map(b => b.id), ["continue", "notnow"]);
  const feed = "STEP\t1\t5\tChecking Ollama\nLINE\tOllama is already on this Mac.\nSTEP\t4\t5\tGetting the Gemma model ready (gemma3:4b)\nPROGRESS\t42\tDownloading Gemma... 42%\nPROGRESS\t-\tPreparing Gemma..\n";
  let got = ui.newEvents(feed, 0);
  assert.strictEqual(got.seen, 5);
  for (const ev of got.events.slice(0, 4)) s = ui.reduce(s, ev);
  v = ui.viewFor(s);
  assert.strictEqual(v.step, "Step 4 of 5");
  assert.strictEqual(v.pct, 42);
  assert.strictEqual(v.bar, true);
  s = ui.reduce(s, got.events[4]);
  assert.strictEqual(ui.viewFor(s).pct, null);
  s = ui.reduce(s, ui.parseEvent("ASK\trestart\tRestart Ollama now so it reads OLLAMA_ORIGINS?"));
  v = ui.viewFor(s);
  assert.strictEqual(s.screen, "ask");
  assert.deepStrictEqual(v.buttons.map(b => b.id), ["restart", "decline"]);
  s = ui.reduce(s, { type: "ANSWERED", yes: true });
  assert.strictEqual(s.screen, "working");
  s = ui.reduce(s, ui.parseEvent("DONE\tLumi Thorough Mode installed."));
  assert.strictEqual(ui.viewFor(s).heading, "Installation complete");
  s = ui.reduce(s, { type: "READY" });
  assert.match(ui.viewFor(s).heading, /let's get started/);
  let e = ui.reduce(ui.initialState(), ui.parseEvent("FAIL\tGemma couldn't finish downloading right now.\tCheck your internet connection, then run this installer again.\t~/Library/Logs/Lumi/install.log"));
  v = ui.viewFor(e);
  assert.strictEqual(e.screen, "error");
  assert.match(v.note, /~\/Library\/Logs\/Lumi\/install\.log/);
  assert.deepStrictEqual(v.buttons.map(b => b.id), ["retry", "log"]);
  const gone = ui.reduce(ui.reduce(ui.initialState(), ui.parseEvent("STEP\t2\t5\tConnecting Lumi and Ollama")), { type: "ENGINE_GONE" });
  assert.strictEqual(gone.screen, "error");
  const all = Object.values(ui.viewFor(gone)).concat(JSON.stringify(ui.viewFor(ui.initialState()))).join(" ");
  assert.doesNotMatch(all, /system override|hardware|medical|failed|fatal/i);
});

test("palette is slate, cream, sage and soft blue, never black", () => {
  assert.deepStrictEqual(ui.PALETTE.slate, [0x1E, 0x22, 0x2A]);
  assert.deepStrictEqual(ui.PALETTE.cream, [0xE5, 0xE9, 0xF0]);
  assert.deepStrictEqual(ui.PALETTE.sage, [0xA3, 0xBE, 0x8C]);
  assert.deepStrictEqual(ui.PALETTE.blue, [0x6A, 0x8C, 0xAF]);
  const src = fs.readFileSync(path.join(__dirname, "../installer/mac/installer-ui.js"), "utf8");
  assert.doesNotMatch(src, /blackColor|\[0, 0, 0\]/);
  assert.match(src, /NSAppearanceNameDarkAqua/);
});

/* A stand-in for the JXA ObjC bridge: every unknown member is a callable proxy. */
function fakeBridge(tmp) {
  const calls = [];
  const classes = {};
  function node(name) {
    const store = new Map();
    const fn = function () { calls.push(name + "()"); return node(name + "()"); };
    return new Proxy(fn, {
      get(t, prop) {
        if (prop === Symbol.toPrimitive || prop === "toString" || prop === "valueOf") return () => name;
        if (store.has(prop)) return store.get(prop);
        if (typeof prop === "symbol") return undefined;
        if (name === "$" && prop === "NSTemporaryDirectory") return () => tmp + "/";
        if (name === "$" && prop === "NSHomeDirectory") return () => tmp + "/home";
        if (name === "$" && classes[prop]) return node("class:" + prop);
        calls.push(name + "." + String(prop));
        return node(name + "." + String(prop));
      },
      set(t, prop, value) { store.set(prop, value); calls.push(name + "." + String(prop) + "="); return true; },
      apply(t, self, args) { calls.push(name + "(" + args.length + ")"); return node(name + "(...)"); }
    });
  }
  const dollar = new Proxy(function () {}, {
    apply(t, self, args) { return args[0]; },
    get(t, prop) { return node("$")[prop]; }
  });
  const ObjC = {
    import() {},
    unwrap(v) { return typeof v === "string" ? v : ""; },
    registerSubclass(def) { classes[def.name] = def; }
  };
  return { $: dollar, ObjC, classes, calls };
}

test("fake AppKit run: welcome, Continue, live steps, restart button answers y, completion", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lumi-jxa-"));
  const bridge = fakeBridge(tmp);
  global.$ = bridge.$;
  global.ObjC = bridge.ObjC;
  const files = {};
  let started = 0;
  let running = true;
  const views = [];
  const io = {
    write: (p, text) => { files[p] = text; },
    read: (p) => files[p] || "",
    start: () => { started++; return { fake: true }; },
    running: () => running,
    stop: () => { running = false; },
    openLog: () => {},
    onPaint: (v, s) => views.push({ v, s })
  };
  try {
    ui.main(tmp + "/Resources", io);
    const ctl = bridge.classes.LumiInstallController;
    assert.ok(ctl, "controller registered");
    const tick = () => ctl.methods["tick:"].implementation(null);
    const click = (i) => ctl.methods["clicked:"].implementation({ tag: i });
    tick();
    assert.strictEqual(views[views.length - 1].s.screen, "welcome");
    click(0);
    assert.strictEqual(started, 1);
    const ev = Object.keys(files).find(k => k.endsWith("/events"));
    const ans = Object.keys(files).find(k => k.endsWith("/answers"));
    assert.ok(ev && ans);
    files[ev] += "STEP\t1\t5\tChecking Ollama\nLINE\tOllama is already on this Mac.\nSTEP\t4\t5\tGetting the Gemma model ready (gemma3:4b)\nPROGRESS\t63\tDownloading Gemma... 63%\n";
    tick();
    let last = views[views.length - 1];
    assert.strictEqual(last.v.step, "Step 4 of 5");
    assert.strictEqual(last.v.pct, 63);
    files[ev] += "ASK\trestart\tRestart Ollama now so it reads OLLAMA_ORIGINS?\n";
    tick();
    assert.strictEqual(views[views.length - 1].s.screen, "ask");
    click(0);
    assert.strictEqual(files[ans], "y\n");
    files[ev] += "STEP\t5\t5\tChecking that Lumi can talk to Gemma\nDONE\tLumi Thorough Mode installed.\n";
    running = false;
    tick();
    assert.strictEqual(views[views.length - 1].s.screen, "done");
    for (let i = 0; i < 140; i++) tick();
    assert.strictEqual(views[views.length - 1].s.screen, "ready");
  } finally {
    delete global.$;
    delete global.ObjC;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("fake AppKit run: Not now on the restart question answers n, and a stopped engine shows the gentle error", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lumi-jxa-"));
  const bridge = fakeBridge(tmp);
  global.$ = bridge.$;
  global.ObjC = bridge.ObjC;
  const files = {};
  let running = true;
  const views = [];
  const io = {
    write: (p, text) => { files[p] = text; }, read: (p) => files[p] || "",
    start: () => ({}), running: () => running, stop: () => {}, openLog: () => {},
    onPaint: (v, s) => views.push({ v, s })
  };
  try {
    ui.main(tmp + "/Resources", io);
    const ctl = bridge.classes.LumiInstallController;
    const tick = () => ctl.methods["tick:"].implementation(null);
    const click = (i) => ctl.methods["clicked:"].implementation({ tag: i });
    tick(); click(0);
    const ev = Object.keys(files).find(k => k.endsWith("/events"));
    const ans = Object.keys(files).find(k => k.endsWith("/answers"));
    files[ev] += "STEP\t3\t5\tStarting Ollama\nASK\trestart\tRestart Ollama now so it reads OLLAMA_ORIGINS?\n";
    tick();
    click(1);
    assert.strictEqual(files[ans], "n\n");
    files[ev] += "FAIL\tOllama is already open, so it hasn't read Lumi's connection setting yet.\tLeaving Ollama running. Quit and reopen it once when you are ready.\t~/Library/Logs/Lumi/install.log\n";
    running = false;
    tick();
    const last = views[views.length - 1];
    assert.strictEqual(last.s.screen, "error");
    assert.match(last.v.note, /Library\/Logs\/Lumi\/install\.log/);
    assert.match(last.v.body, /Leaving Ollama running/);
  } finally {
    delete global.$;
    delete global.ObjC;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("real-Mac fixes: no NSAttributedString, arch-aware centering, native launch, safe test mode", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "installer", "mac", "installer-ui.js"), "utf8");
  const code = src.replace(/\/\*[\s\S]*?\*\//g, "");
  assert.ok(!/NSAttributedString/.test(code), "JXA cannot construct NSAttributedString");
  assert.ok(!/alignment\s*=\s*\d/.test(code), "text alignment must use the arch-aware CENTER value");
  assert.match(code, /executableArchitecture\) === 16777228\) CENTER = 1/);
  assert.match(code, /box\(\$\.NSMakeRect\(0, 0, W, H\), color\(PALETTE\.slate\)/, "slate backdrop under every screen");
  const runFn = code.slice(code.indexOf("function run(argv)"));
  assert.ok(runFn.indexOf("if (testDir)") > -1 && runFn.indexOf("if (testDir)") < runFn.indexOf("Terminal"), "test runs never fall back to the real installer");
  const testBranch = src.slice(src.indexOf("if (testDir) {\n    /* Never ordered in"), src.indexOf("} else {\n    win.center"));
  assert.ok(testBranch.length > 0 && !/orderFront|makeKey|activateIgnoringOtherApps/.test(testBranch), "test mode never shows or activates the window");
  const plist = fs.readFileSync(path.join(__dirname, "..", "installer", "mac", "Info.plist"), "utf8");
  assert.match(plist, /<key>LSArchitecturePriority<\/key>\s*<array>\s*<string>arm64<\/string>/);
  const launcher = fs.readFileSync(path.join(__dirname, "..", "installer", "mac", "launcher.sh"), "utf8");
  assert.match(launcher, /sysctl\.proc_translated/);
  assert.match(launcher, /exec \/usr\/bin\/arch -arm64 \/bin\/bash "\$0" "\$@"/);
});

test("the installers carry the add-on's current version, never a stale label", async () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(EXT, "manifest.json"), "utf8"));
  const getText = async (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
  const getBytes = async (p) => new Uint8Array(fs.readFileSync(path.join(ROOT, p)));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lumi-ver-"));
  for (const [name, build] of [["i.zip", () => install.buildMacZip(getText, getBytes, "")], ["u.zip", () => install.buildUninstallMacZip(getText, getBytes)]]) {
    fs.writeFileSync(path.join(dir, name), await build());
    const out = spawnSync("python3", ["-c", "import sys,zipfile\nz=zipfile.ZipFile(sys.argv[1])\nfor n in z.namelist():\n  if n.endswith(('Info.plist','.command')): sys.stdout.write(z.read(n).decode())", path.join(dir, name)], { encoding: "utf8" });
    assert.strictEqual(out.status, 0, out.stderr);
    assert.ok(!out.stdout.includes("__LUMI_VERSION__"), name + " still has the placeholder");
    assert.ok(!/installer 1\.9\.2\.0|<string>1\.9\.2\.0/.test(out.stdout), name + " still says 1.9.2.0");
    assert.ok(out.stdout.includes("<string>" + manifest.version + "</string>"), name + " plist lacks " + manifest.version);
  }
  fs.rmSync(dir, { recursive: true, force: true });
});

test("the Mac zip explains the macOS Not Opened block with a Terminal line that skips the quarantine flag", () => {
  const note = fs.readFileSync(path.join(ROOT, "installer/mac/If-macOS-says-Not-Opened.txt"), "utf8");
  assert.match(note, /curl -fsSL -o ~\/Downloads\/Install-Lumi-mac\.zip https:\/\/github\.com\/Glaferg\/lumi-blocker\/releases\/latest\/download\/Install-Lumi-mac\.zip/);
  assert.match(note, /xattr -dr com\.apple\.quarantine/);
  assert.match(note, /Open Anyway/);
  assert.ok(install.MAC_APP_FILES.some((f) => f.name === "If macOS says Not Opened.txt"));
});
