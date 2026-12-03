"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const release = require("../tools/release-zip.js");
const ui = require("../installer/mac/uninstaller-ui.js");

const ROOT = path.join(__dirname, "..");
const getText = async (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
const getBytes = async (p) => new Uint8Array(fs.readFileSync(path.join(ROOT, p)));
const macEngine = path.join(ROOT, "installer/Uninstall Lumi.command");
const winScript = path.join(ROOT, "installer/windows/Uninstall-Lumi.ps1");

function sh(cmd, args, opts = {}) {
  return spawnSync(cmd, args, { encoding: "utf8", ...opts });
}

test("Uninstall Lumi.command dry-run and shellcheck", () => {
  const dry = sh("bash", [macEngine, "--dry-run"]);
  assert.strictEqual(dry.status, 0, dry.stderr + dry.stdout);
  assert.match(dry.stdout, /ollama rm gemma3:4b/);
  assert.match(dry.stdout, /firefox-ctl@gabriel\.local/);
  assert.match(dry.stdout, /LaunchAgents\/com\.lumi\.ollama-origins\.plist/);
  assert.match(dry.stdout, /would not touch documents, Firefox profiles, Cold Turkey/);
  assert.match(dry.stdout, /about:addons/);
  assert.match(dry.stdout, /never \/Applications\/Ollama\.app/);
  assert.match(dry.stdout, /Lumi uninstall dry-run complete\./);
  assert.doesNotMatch(dry.stdout, /sudo|brew |python3/);
  const check = sh("shellcheck", [macEngine, path.join(ROOT, "installer/mac/uninstall-launcher.sh")]);
  assert.strictEqual(check.status, 0, check.stdout + check.stderr);
  const js = sh(process.execPath, ["--check", path.join(ROOT, "installer/mac/uninstaller-ui.js")]);
  assert.strictEqual(js.status, 0, js.stderr);
});

test("Mac dry-run in a fake home lists Lumi files and does not delete them", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "lumi-un-dry-"));
  const planted = [
    path.join(home, "Library/LaunchAgents/com.lumi.ollama-origins.plist"),
    path.join(home, "Library/Application Support/Lumi/ollama-origins.sh"),
    path.join(home, "Library/Application Support/Lumi/ollama-origin.txt"),
    path.join(home, "Library/Application Support/Mozilla/NativeMessagingHosts/firefox_ctl.json"),
    path.join(home, ".firefox-ctl/host.sh"),
    path.join(home, "Applications/Ollama.app/Contents/Info.plist"),
    path.join(home, "Documents/keep-me.txt"),
    path.join(home, "Library/Application Support/Cold Turkey/block.db"),
    path.join(home, "Library/Application Support/Firefox/Profiles/abcd.default/prefs.js"),
    path.join(home, "Library/Application Support/LumiTabBridge/keep.txt")
  ];
  for (const f of planted) {
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, "keep\n");
  }
  const dry = sh("bash", [macEngine, "--dry-run"], { env: { ...process.env, HOME: home } });
  assert.strictEqual(dry.status, 0, dry.stderr + dry.stdout);
  assert.match(dry.stdout, /ollama-origins\.plist/);
  assert.match(dry.stdout, /Ollama in your Applications folder/);
  assert.doesNotMatch(dry.stdout, /would remove .*Documents/);
  assert.doesNotMatch(dry.stdout, /would remove .*Cold Turkey/);
  assert.doesNotMatch(dry.stdout, /would remove .*Firefox\/Profiles/);
  assert.doesNotMatch(dry.stdout, /would remove .*LumiTabBridge/);
  for (const f of planted) assert.ok(fs.existsSync(f), "dry-run deleted " + f);
  fs.rmSync(home, { recursive: true, force: true });
});

test("Mac --yes removes only allowlisted Lumi files in a fake home", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "lumi-un-yes-"));
  const lumi = [
    path.join(home, "Library/LaunchAgents/com.lumi.ollama-origins.plist"),
    path.join(home, "Library/Application Support/Lumi/ollama-origins.sh"),
    path.join(home, "Library/Application Support/Lumi/ollama-origin.txt"),
    path.join(home, "Library/Application Support/Mozilla/NativeMessagingHosts/firefox_ctl.json"),
    path.join(home, ".firefox-ctl/host.sh")
  ];
  const decoys = [
    path.join(home, "Documents/keep-me.txt"),
    path.join(home, "Library/Application Support/Cold Turkey/block.db"),
    path.join(home, "Library/Application Support/Firefox/Profiles/abcd.default/prefs.js"),
    path.join(home, "Library/Application Support/LumiTabBridge/keep.txt"),
    path.join(home, "Applications/Ollama.app/Contents/Info.plist")
  ];
  for (const f of lumi.concat(decoys)) {
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, "x\n");
  }
  const run = sh("bash", [macEngine, "--yes", "--keep-ollama"], { env: { ...process.env, HOME: home } });
  assert.strictEqual(run.status, 0, run.stderr + run.stdout);
  assert.match(run.stdout, /Lumi has been removed/);
  assert.match(run.stdout, /about:addons/);
  for (const f of lumi) assert.ok(!fs.existsSync(f), "still present " + f);
  for (const f of decoys) assert.ok(fs.existsSync(f), "decoy removed " + f);

  const home2 = fs.mkdtempSync(path.join(os.tmpdir(), "lumi-un-ollama-"));
  const app = path.join(home2, "Applications/Ollama.app/Contents/Info.plist");
  const decoy = path.join(home2, "Documents/keep-me.txt");
  fs.mkdirSync(path.dirname(app), { recursive: true });
  fs.writeFileSync(app, "x\n");
  fs.mkdirSync(path.dirname(decoy), { recursive: true });
  fs.writeFileSync(decoy, "x\n");
  const rm = sh("bash", [macEngine, "--yes", "--remove-ollama"], { env: { ...process.env, HOME: home2 } });
  assert.strictEqual(rm.status, 0, rm.stderr + rm.stdout);
  assert.ok(!fs.existsSync(path.join(home2, "Applications/Ollama.app")));
  assert.ok(fs.existsSync(decoy));
  fs.rmSync(home, { recursive: true, force: true });
  fs.rmSync(home2, { recursive: true, force: true });
});

test("uninstaller window copy: confirm, optional Ollama, add-on reminder", () => {
  let s = ui.initialState();
  let v = ui.viewFor(s);
  assert.strictEqual(s.screen, "welcome");
  assert.strictEqual(v.heading, "Remove Lumi?");
  assert.match(v.body, /Cold Turkey/);
  assert.match(v.body, /Firefox profile/);
  assert.match(v.note, /about:addons/);
  assert.deepStrictEqual(v.buttons.map(b => b.id), ["remove", "notnow"]);
  s = ui.reduce(s, ui.parseEvent("STEP\t2\t3\tRemoving Lumi's helper"));
  s = ui.reduce(s, ui.parseEvent("LINE\tThe Lumi helper has been removed."));
  v = ui.viewFor(s);
  assert.strictEqual(v.step, "Step 2 of 3");
  s = ui.reduce(s, ui.parseEvent("ASK\tollama\tAlso remove Ollama?"));
  v = ui.viewFor(s);
  assert.strictEqual(s.screen, "ask");
  assert.strictEqual(v.heading, "Also remove Ollama?");
  assert.deepStrictEqual(v.buttons.map(b => b.id), ["removeOllama", "leaveOllama"]);
  s = ui.reduce(s, { type: "ANSWERED", yes: false });
  assert.match(s.detail, /Leaving Ollama/);
  s = ui.reduce(s, ui.parseEvent("DONE\tLumi has been removed."));
  v = ui.viewFor(s);
  assert.strictEqual(v.heading, "Lumi has been removed");
  assert.match(v.body, /about:addons/);
  s = ui.reduce(s, { type: "READY" });
  assert.match(ui.viewFor(s).body, /about:addons/);
  assert.deepStrictEqual(ui.PALETTE.slate, [0x1E, 0x22, 0x2A]);
  const src = fs.readFileSync(path.join(ROOT, "installer/mac/uninstaller-ui.js"), "utf8");
  assert.doesNotMatch(src, /blackColor|\[0, 0, 0\]/);
});

test("Uninstall-Lumi-mac.zip and Uninstall-Lumi-windows.zip have the app layout and exec bits", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lumi-un-zip-"));
  const macZip = path.join(dir, "Uninstall-Lumi-mac.zip");
  const winZip = path.join(dir, "Uninstall-Lumi-windows.zip");
  fs.writeFileSync(macZip, await release.buildUninstallMacZip(getText, getBytes));
  fs.writeFileSync(winZip, await release.buildUninstallWinZip(getText, getBytes));
  const py = sh("python3", ["-c", `
import json, sys, zipfile, plistlib
mac = zipfile.ZipFile(sys.argv[1])
win = zipfile.ZipFile(sys.argv[2])
assert mac.testzip() is None and win.testzip() is None
info = {i.filename: {"mode": (i.external_attr >> 16), "size": i.file_size} for i in mac.infolist()}
plist = plistlib.loads(mac.read("Uninstall Lumi.app/Contents/Info.plist"))
print(json.dumps({"mac": list(info), "modes": info, "plist": {"name": plist.get("CFBundleName"), "exe": plist.get("CFBundleExecutable"), "id": plist.get("CFBundleIdentifier")}, "win": win.namelist(), "engine": mac.read("Uninstall Lumi.app/Contents/Resources/Uninstall Lumi.command").decode()[:80]}))
`, macZip, winZip]);
  assert.strictEqual(py.status, 0, py.stderr);
  const r = JSON.parse(py.stdout);
  for (const n of [
    "Uninstall Lumi.app/",
    "Uninstall Lumi.app/Contents/Info.plist",
    "Uninstall Lumi.app/Contents/MacOS/Uninstall Lumi",
    "Uninstall Lumi.app/Contents/Resources/Uninstall Lumi.command",
    "Uninstall Lumi.app/Contents/Resources/uninstaller-ui.js",
    "Uninstall Lumi.app/Contents/Resources/Lumi.icns",
    "Uninstall Lumi.command"
  ]) assert.ok(r.mac.includes(n), n);
  assert.strictEqual(r.modes["Uninstall Lumi.app/Contents/MacOS/Uninstall Lumi"].mode, 0o100755);
  assert.strictEqual(r.modes["Uninstall Lumi.app/Contents/Resources/Uninstall Lumi.command"].mode, 0o100755);
  assert.strictEqual(r.plist.exe, "Uninstall Lumi");
  assert.strictEqual(r.plist.id, "local.gabriel.lumi.uninstall");
  for (const n of ["Uninstall Lumi.cmd", "Launch-Uninstall-Lumi.vbs", "Uninstall-Lumi.ps1"]) {
    assert.ok(r.win.includes(n), n);
  }
  for (const f of release.UNINSTALL_MAC_APP_FILES) {
    if (!f.src) continue;
    assert.ok(fs.existsSync(path.join(ROOT, f.src)), f.src);
  }
  fs.rmSync(dir, { recursive: true, force: true });
});

test("README documents the uninstallers and about:addons", () => {
  const readme = fs.readFileSync(path.join(ROOT, "README.md"), "utf8");
  assert.match(readme, /Uninstall-Lumi-mac\.zip/);
  assert.match(readme, /Uninstall-Lumi-windows\.zip/);
  assert.match(readme, /Uninstall Lumi\.app/);
  assert.match(readme, /about:addons/);
  assert.match(readme, /Cold Turkey/);
  assert.match(readme, /Uninstall Lumi.*Start menu/s);
});

test("Windows uninstaller parses, dry-runs, and removes only the Lumi folder", () => {
  const parse = sh("pwsh", ["-NoProfile", "-Command", `
$errs = $null
$null = [System.Management.Automation.Language.Parser]::ParseFile('${winScript.replace(/'/g, "''")}', [ref]$null, [ref]$errs)
if ($errs) { $errs | ForEach-Object { $_.ToString() }; exit 1 }
`]);
  assert.strictEqual(parse.status, 0, parse.stdout + parse.stderr);

  const home = fs.mkdtempSync(path.join(os.tmpdir(), "lumi-un-win-"));
  const local = path.join(home, "AppData/Local");
  const roaming = path.join(home, "AppData/Roaming");
  const root = path.join(local, "Lumi");
  const programs = path.join(roaming, "Microsoft/Windows/Start Menu/Programs");
  fs.mkdirSync(path.join(root, "logs"), { recursive: true });
  fs.writeFileSync(path.join(root, "helper.txt"), "lumi\n");
  fs.writeFileSync(path.join(root, "install-state.json"), JSON.stringify({
    ollamaInstalledByLumi: true,
    ollamaProgramDir: path.join(home, "AppData/Local/Programs/Ollama"),
    originsSaved: false
  }));
  const ollamaDir = path.join(home, "AppData/Local/Programs/Ollama");
  fs.mkdirSync(ollamaDir, { recursive: true });
  fs.writeFileSync(path.join(ollamaDir, "ollama.exe"), "fake\n");
  fs.mkdirSync(programs, { recursive: true });
  fs.writeFileSync(path.join(programs, "Lumi Setup.lnk"), "shortcut\n");
  fs.writeFileSync(path.join(programs, "Uninstall Lumi.lnk"), "shortcut\n");
  const decoys = [
    path.join(home, "Documents/keep-me.txt"),
    path.join(home, "AppData/Roaming/Mozilla/Firefox/Profiles/abcd.default/prefs.js"),
    path.join(home, "AppData/Local/Cold Turkey/block.db")
  ];
  for (const f of decoys) {
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, "keep\n");
  }

  const env = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    LOCALAPPDATA: local,
    APPDATA: roaming
  };
  const dry = sh("pwsh", ["-NoProfile", "-File", winScript, "-DryRun", "-InstallRoot", root], { env });
  assert.strictEqual(dry.status, 0, dry.stderr + dry.stdout);
  assert.match(dry.stdout, /Lumi uninstall dry-run complete/);
  assert.match(dry.stdout, /about:addons/);
  assert.match(dry.stdout, /Cold Turkey/);
  assert.ok(fs.existsSync(path.join(root, "helper.txt")));

  const bad = sh("pwsh", ["-NoProfile", "-File", winScript, "-Yes", "-Silent", "-InstallRoot", path.join(home, "Documents")], { env });
  assert.notStrictEqual(bad.status, 0);
  assert.ok(fs.existsSync(path.join(home, "Documents/keep-me.txt")));

  const apply = sh("pwsh", ["-NoProfile", "-File", winScript, "-Yes", "-Silent", "-KeepOllama", "-InstallRoot", root], { env });
  assert.strictEqual(apply.status, 0, apply.stderr + apply.stdout);
  assert.match(apply.stdout, /Lumi has been removed/);
  assert.ok(!fs.existsSync(root), "Lumi tree still present");
  assert.ok(!fs.existsSync(path.join(programs, "Lumi Setup.lnk")));
  assert.ok(fs.existsSync(ollamaDir), "Ollama was removed without a yes");
  for (const f of decoys) assert.ok(fs.existsSync(f), "decoy removed " + f);

  // Recreate a Lumi folder and remove Ollama when asked.
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(path.join(root, "install-state.json"), JSON.stringify({
    ollamaInstalledByLumi: true,
    ollamaProgramDir: ollamaDir
  }));
  fs.writeFileSync(path.join(root, "helper.txt"), "lumi\n");
  const all = sh("pwsh", ["-NoProfile", "-File", winScript, "-Yes", "-Silent", "-RemoveOllama", "-InstallRoot", root], { env });
  assert.strictEqual(all.status, 0, all.stderr + all.stdout);
  assert.ok(!fs.existsSync(root));
  assert.ok(!fs.existsSync(ollamaDir));
  for (const f of decoys) assert.ok(fs.existsSync(f), "decoy removed after ollama " + f);
  fs.rmSync(home, { recursive: true, force: true });
});
