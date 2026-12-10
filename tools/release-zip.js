#!/usr/bin/env node
"use strict";
/*
 * 1.9.2.0: builds the installer release assets on the box. The add-on no
 * longer ships installers; these are uploaded to the public GitHub
 * release that install.js points at (LUMI_RELEASES).
 *
 *   node tools/release-zip.js OUT_DIR
 * writes OUT_DIR/Install-Lumi-mac.zip, OUT_DIR/Install-Lumi-windows.zip,
 * OUT_DIR/Uninstall-Lumi-mac.zip, and OUT_DIR/Uninstall-Lumi-windows.zip.
 * The Mac installer finds this Firefox's Lumi origin itself (read-only, from
 * the profile's prefs.js), so the asset is the same for every user.
 */
const fs = require("fs");
const path = require("path");
const ROOT = path.join(__dirname, "..");

  function crc32(bytes) {
    let c = ~0;
    for (let i = 0; i < bytes.length; i++) {
      c ^= bytes[i];
      for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
    return ~c >>> 0;
  }
  function u16(n) { return [n & 255, (n >> 8) & 255]; }
  function u32(n) { return [n & 255, (n >> 8) & 255, (n >> 16) & 255, (n >> 24) & 255]; }
  /*
   * Stored (uncompressed) entries with Unix modes, so Archive Utility keeps the
   * exec bit on the app launcher and the .command. Each entry is
   * { name, data: string | Uint8Array, mode }. A name ending in "/" is a folder.
   */
  function zipStoreMany(entries) {
    const enc = new TextEncoder();
    const chunks = [];
    const centrals = [];
    let offset = 0;
    for (const entry of entries) {
      const isDir = entry.name.endsWith("/");
      const data = isDir ? new Uint8Array(0)
        : (typeof entry.data === "string" ? enc.encode(entry.data) : new Uint8Array(entry.data));
      const nameBytes = enc.encode(entry.name);
      const crc = isDir ? 0 : crc32(data);
      const unixMode = entry.mode || (isDir ? 0o40755 : 0o100644);
      const attrs = ((unixMode & 0xffff) << 16) + (isDir ? 0x10 : 0);
      const local = new Uint8Array([].concat(
        u32(0x04034b50), u16(20), u16(0x0800), u16(0), u16(0), u16(0x21),
        u32(crc), u32(data.length), u32(data.length), u16(nameBytes.length), u16(0),
        Array.from(nameBytes)
      ));
      centrals.push(new Uint8Array([].concat(
        u32(0x02014b50), u16(0x031e), u16(20), u16(0x0800), u16(0), u16(0), u16(0x21),
        u32(crc), u32(data.length), u32(data.length), u16(nameBytes.length), u16(0), u16(0),
        u16(0), u16(0), u32(attrs >>> 0), u32(offset),
        Array.from(nameBytes)
      )));
      chunks.push(local, data);
      offset += local.length + data.length;
    }
    const centralSize = centrals.reduce((n, c) => n + c.length, 0);
    const end = new Uint8Array([].concat(
      u32(0x06054b50), u16(0), u16(0), u16(entries.length), u16(entries.length),
      u32(centralSize), u32(offset), u16(0)
    ));
    const parts = chunks.concat(centrals, [end]);
    const out = new Uint8Array(parts.reduce((n, c) => n + c.length, 0));
    let at = 0;
    for (const part of parts) { out.set(part, at); at += part.length; }
    return out;
  }

  /* One stored file with the Unix exec bit, so a double-click of the zip can run it. */
  function zipStore(name, text) {
    return zipStoreMany([{ name: name, data: text, mode: 0o100755 }]);
  }

  /* Install Lumi.app, laid out from files the add-on ships, plus the Terminal fallback. */
  const MAC_APP = "Install Lumi.app/Contents/";
  const MAC_APP_FILES = [
    { name: "Install Lumi.app/", dir: true },
    { name: MAC_APP, dir: true },
    { name: MAC_APP + "MacOS/", dir: true },
    { name: MAC_APP + "Resources/", dir: true },
    { name: MAC_APP + "Info.plist", src: "installer/mac/Info.plist", text: true },
    { name: MAC_APP + "PkgInfo", src: "installer/mac/PkgInfo", text: true },
    { name: MAC_APP + "MacOS/Install Lumi", src: "installer/mac/launcher.sh", text: true, mode: 0o100755 },
    { name: MAC_APP + "Resources/Install Lumi.command", engine: true, mode: 0o100755 },
    { name: MAC_APP + "Resources/installer-ui.js", src: "installer/mac/installer-ui.js", text: true },
    { name: MAC_APP + "Resources/Lumi.icns", src: "installer/mac/Lumi.icns" },
    { name: MAC_APP + "Resources/lumi-active.png", src: "extension/icons/active-128.png" },
    { name: MAC_APP + "Resources/lumi-happy.png", src: "extension/icons/happy-128.png" },
    { name: "Install Lumi.command", engine: true, mode: 0o100755 },
    { name: "If macOS says Not Opened.txt", src: "installer/mac/If-macOS-says-Not-Opened.txt", text: true }
  ];

  /* The installers carry the add-on's own version, so their label never goes stale. */
  async function stampVersion(getText, text) {
    const v = JSON.parse(await getText("extension/manifest.json")).version;
    return String(text).split("__LUMI_VERSION__").join(v);
  }

  async function buildMacZip(getText, getBytes, origin) {
    const engine = await stampVersion(getText, await buildCommandText(getText, origin));
    const entries = [];
    for (const f of MAC_APP_FILES) {
      if (f.dir) entries.push({ name: f.name, mode: 0o40755 });
      else if (f.engine) entries.push({ name: f.name, data: engine, mode: f.mode });
      else if (f.text) entries.push({ name: f.name, data: await stampVersion(getText, await getText(f.src)), mode: f.mode || 0o100644 });
      else entries.push({ name: f.name, data: await getBytes(f.src), mode: 0o100644 });
    }
    return zipStoreMany(entries);
  }

  async function buildCommandText(getText, origin) {
    const text = await getText("installer/Install Lumi.command");
    const o = typeof origin === "string" ? origin : "";
    if (/^moz-extension:\/\/[0-9a-f-]+$/i.test(o)) return text.split("__LUMI_ORIGIN__").join(o);
    return text;
  }



  const UNINSTALL_MAC_APP = "Uninstall Lumi.app/Contents/";
  const UNINSTALL_MAC_APP_FILES = [
    { name: "Uninstall Lumi.app/", dir: true },
    { name: UNINSTALL_MAC_APP, dir: true },
    { name: UNINSTALL_MAC_APP + "MacOS/", dir: true },
    { name: UNINSTALL_MAC_APP + "Resources/", dir: true },
    { name: UNINSTALL_MAC_APP + "Info.plist", src: "installer/mac/Uninstall-Info.plist", text: true },
    { name: UNINSTALL_MAC_APP + "PkgInfo", src: "installer/mac/PkgInfo", text: true },
    { name: UNINSTALL_MAC_APP + "MacOS/Uninstall Lumi", src: "installer/mac/uninstall-launcher.sh", text: true, mode: 0o100755 },
    { name: UNINSTALL_MAC_APP + "Resources/Uninstall Lumi.command", src: "installer/Uninstall Lumi.command", text: true, mode: 0o100755 },
    { name: UNINSTALL_MAC_APP + "Resources/uninstaller-ui.js", src: "installer/mac/uninstaller-ui.js", text: true },
    { name: UNINSTALL_MAC_APP + "Resources/Lumi.icns", src: "installer/mac/Lumi.icns" },
    { name: UNINSTALL_MAC_APP + "Resources/lumi-active.png", src: "extension/icons/active-128.png" },
    { name: UNINSTALL_MAC_APP + "Resources/lumi-happy.png", src: "extension/icons/happy-128.png" },
    { name: "Uninstall Lumi.command", src: "installer/Uninstall Lumi.command", text: true, mode: 0o100755 }
  ];

  const UNINSTALL_WIN_FILES = [
    { name: "Uninstall Lumi.cmd", src: "installer/windows/Uninstall Lumi.cmd", text: true, mode: 0o100755 },
    { name: "Launch-Uninstall-Lumi.vbs", src: "installer/windows/Launch-Uninstall-Lumi.vbs", text: true },
    { name: "Uninstall-Lumi.ps1", src: "installer/windows/Uninstall-Lumi.ps1", text: true }
  ];

  async function buildUninstallMacZip(getText, getBytes) {
    const entries = [];
    for (const f of UNINSTALL_MAC_APP_FILES) {
      if (f.dir) entries.push({ name: f.name, mode: 0o40755 });
      else if (f.text) entries.push({ name: f.name, data: await stampVersion(getText, await getText(f.src)), mode: f.mode || 0o100644 });
      else entries.push({ name: f.name, data: await getBytes(f.src), mode: 0o100644 });
    }
    return zipStoreMany(entries);
  }

  async function buildUninstallWinZip(getText, getBytes) {
    const entries = [];
    for (const f of UNINSTALL_WIN_FILES) {
      entries.push({ name: f.name, data: f.text ? await stampVersion(getText, await getText(f.src)) : await getBytes(f.src), mode: f.mode || 0o100644 });
    }
    return zipStoreMany(entries);
  }

  /* Refresh Install-Lumi-windows.zip from the vendored Windows setup folder. */
  const WIN_INSTALL_SKIP = new Set(["Install Lumi.zip.bin", "SOURCE.json"]);
  async function buildWinInstallEntries(getText, getBytes) {
    const list = [
      { name: "Install Lumi.cmd", src: "installer/windows/Install Lumi.cmd", text: true, mode: 0o100755 },
      { name: "Launch-Lumi.vbs", src: "installer/windows/Launch-Lumi.vbs", text: true },
      { name: "Install-Lumi.ps1", src: "installer/windows/Install-Lumi.ps1", text: true },
      { name: "Uninstall-Lumi.ps1", src: "installer/windows/Uninstall-Lumi.ps1", text: true },
      { name: "Uninstall Lumi.cmd", src: "installer/windows/Uninstall Lumi.cmd", text: true, mode: 0o100755 },
      { name: "Launch-Uninstall-Lumi.vbs", src: "installer/windows/Launch-Uninstall-Lumi.vbs", text: true },
      { name: "LumiHelper.exe", src: "installer/windows/LumiHelper.exe" }
    ];
    const lib = ["Addon.ps1","Animation.ps1","Firefox.ps1","Log.ps1","Messages.ps1","NativeHost.ps1","Ollama.ps1","Origins.ps1","Product.ps1","Settings.ps1","Ui.ps1","Uninstall.ps1"];
    const share = ["bring-a-tab-back.txt","consent.txt","default-settings.json","extension-ids.json","firefox-command.json","product.json"];
    for (const n of lib) list.push({ name: "lib/" + n, src: "installer/windows/lib/" + n, text: true });
    for (const n of share) list.push({ name: "share/" + n, src: "installer/windows/share/" + n, text: true });
    const entries = [];
    for (const f of list) {
      entries.push({ name: f.name, data: f.text ? await stampVersion(getText, await getText(f.src)) : await getBytes(f.src), mode: f.mode || 0o100644 });
    }
    return entries;
  }

  async function buildWinInstallZip(getText, getBytes) {
    return zipStoreMany(await buildWinInstallEntries(getText, getBytes));
  }

module.exports = { crc32, zipStoreMany, zipStore, MAC_APP_FILES, UNINSTALL_MAC_APP_FILES, UNINSTALL_WIN_FILES, buildMacZip, buildCommandText, buildUninstallMacZip, buildUninstallWinZip, buildWinInstallZip };

if (require.main === module) {
  (async () => {
    const out = process.argv[2];
    if (!out) { console.error("usage: node tools/release-zip.js OUT_DIR"); process.exit(2); }
    fs.mkdirSync(out, { recursive: true });
    const getText = async (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
    const getBytes = async (p) => new Uint8Array(fs.readFileSync(path.join(ROOT, p)));
    fs.writeFileSync(path.join(out, "Install-Lumi-mac.zip"), await buildMacZip(getText, getBytes, ""));
    const winInstall = await buildWinInstallZip(getText, getBytes);
    fs.writeFileSync(path.join(out, "Install-Lumi-windows.zip"), winInstall);
    fs.writeFileSync(path.join(ROOT, "installer/windows/Install Lumi.zip.bin"), winInstall);
    fs.writeFileSync(path.join(out, "Uninstall-Lumi-mac.zip"), await buildUninstallMacZip(getText, getBytes));
    fs.writeFileSync(path.join(out, "Uninstall-Lumi-windows.zip"), await buildUninstallWinZip(getText, getBytes));
    console.log("wrote " + out + "/Install-Lumi-mac.zip, Install-Lumi-windows.zip, Uninstall-Lumi-mac.zip, and Uninstall-Lumi-windows.zip");
  })().catch((e) => { console.error(e); process.exit(1); });
}
