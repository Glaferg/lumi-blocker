"use strict";
const test = require("node:test");
const assert = require("node:assert");
const DC = require("../extension/distraction-cache.js");

test("2.1.9 cache: keeps container, group, window; drops private-only junk and caps the list", () => {
  let list = [];
  list = DC.addEntry(list, { url: "https://vids.test/a", title: "A", at: 1, cookieStoreId: "firefox-container-2", groupId: 7, windowId: 1, index: 3 });
  list = DC.addEntry(list, { url: "about:blank", at: 2 });
  list = DC.addEntry(list, { url: "https://vids.test/b", at: 3, cookieStoreId: "firefox-default", groupId: -1 });
  assert.strictEqual(list.length, 2);
  assert.deepStrictEqual(list[0], { url: "https://vids.test/a", title: "A", at: 1, cookieStoreId: "firefox-container-2", groupId: 7, windowId: 1, index: 3 });
  assert.ok(!("cookieStoreId" in list[1]) && !("groupId" in list[1]));
  list = DC.addEntry(list, { url: "https://vids.test/a", at: 9, cookieStoreId: "firefox-container-2" });
  assert.strictEqual(list.length, 2, "same page in same container replaces the older row");
  list = DC.addEntry(list, { url: "https://vids.test/a", at: 10, cookieStoreId: "firefox-container-3" });
  assert.strictEqual(list.length, 3, "another container is another tab");
  for (let i = 0; i < 150; i++) list = DC.addEntry(list, { url: "https://x.test/" + i, at: 20 + i });
  assert.strictEqual(list.length, DC.MAX_ENTRIES);
});

test("2.1.9 cache: only opted-in, non-private, real closes of a tab still on its start page", () => {
  const base = { on: true, closed: true, url: "https://vids.test/a", startUrl: "https://vids.test/a" };
  assert.strictEqual(DC.shouldSave(base), true);
  assert.strictEqual(DC.shouldSave(Object.assign({}, base, { on: false })), false);
  assert.strictEqual(DC.shouldSave(Object.assign({}, base, { private: true })), false);
  assert.strictEqual(DC.shouldSave(Object.assign({}, base, { closed: false })), false);
  assert.strictEqual(DC.shouldSave(Object.assign({}, base, { startUrl: "" })), false, "a tab opened during the session is not saved");
  assert.strictEqual(DC.shouldSave(Object.assign({}, base, { url: "https://other.test/" })), false);
});

test("2.1.9 cache: restore plan keeps window order and groups tabs from one old group", () => {
  const plan = DC.planRestore([
    { url: "https://b.test/", at: 2, windowId: 1, index: 5, groupId: 4 },
    { url: "https://a.test/", at: 1, windowId: 1, index: 2, groupId: 4 },
    { url: "https://c.test/", at: 3, windowId: 1, index: 9 }
  ]);
  assert.deepStrictEqual(plan.rows.map(r => r.url), ["https://a.test/", "https://b.test/", "https://c.test/"]);
  assert.deepStrictEqual(plan.groupIds, [4]);
});
