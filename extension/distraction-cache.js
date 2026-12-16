"use strict";
/* 2.1.9: "Cache previously open distractions". Pure rules for the saved list.
 * Distracting tabs that were already open when a session started are saved
 * here when Lumi closes them, so they can be restored later into the same
 * container and tab group where possible. Nothing from a private window is saved. */
(function (root) {
  const MAX_ENTRIES = 100;
  const DEFAULT_STORE = "firefox-default";

  function isWebUrl(url) { return typeof url === "string" && /^https?:\/\//i.test(url); }

  function cleanEntry(e) {
    if (!e || !isWebUrl(e.url)) return null;
    const out = { url: String(e.url).slice(0, 2048), title: String(e.title || "").slice(0, 300), at: Number(e.at) > 0 ? Number(e.at) : 0 };
    if (typeof e.cookieStoreId === "string" && e.cookieStoreId && e.cookieStoreId !== DEFAULT_STORE) out.cookieStoreId = e.cookieStoreId;
    if (Number.isInteger(e.groupId) && e.groupId >= 0) out.groupId = e.groupId;
    if (Number.isInteger(e.windowId)) out.windowId = e.windowId;
    if (Number.isInteger(e.index) && e.index >= 0) out.index = e.index;
    return out;
  }

  function sameTab(a, b) { return a.url === b.url && (a.cookieStoreId || "") === (b.cookieStoreId || ""); }

  /* Add one closed tab. A repeat of the same page in the same container replaces the older row. */
  function addEntry(list, entry) {
    const e = cleanEntry(entry);
    const cur = Array.isArray(list) ? list.map(cleanEntry).filter(Boolean) : [];
    if (!e) return cur;
    const next = cur.filter(x => !sameTab(x, e));
    next.push(e);
    return next.slice(-MAX_ENTRIES);
  }

  /* Should this close be saved? Only a real close (not a gentle in-place
   * message), opted in, not private, and only a tab that was open when the
   * session started and is still on that same page. */
  function shouldSave(opts) {
    if (!opts || opts.on !== true || opts.private) return false;
    if (!opts.closed) return false;
    if (!isWebUrl(opts.url) || !isWebUrl(opts.startUrl)) return false;
    return typeof opts.samePage === "function" ? !!opts.samePage(opts.url, opts.startUrl) : opts.url === opts.startUrl;
  }

  /* Restore order and grouping. Tabs from one old group go back together. */
  function planRestore(list) {
    const rows = (Array.isArray(list) ? list.map(cleanEntry).filter(Boolean) : []);
    rows.sort((a, b) => ((a.windowId || 0) - (b.windowId || 0)) || ((a.index || 0) - (b.index || 0)) || (a.at - b.at));
    const groups = {};
    for (const r of rows) if (Number.isInteger(r.groupId)) (groups[r.groupId] = groups[r.groupId] || []).push(r);
    return { rows, groupIds: Object.keys(groups).map(Number) };
  }

  const api = { MAX_ENTRIES, DEFAULT_STORE, cleanEntry, addEntry, shouldSave, planRestore };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.DistractionCache = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
