"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.join(__dirname, "..");
const EXT = path.join(ROOT, "extension");

function element(id, extra) {
  const el = Object.assign({
    id, textContent: "", hidden: false, value: "", checked: false, src: "", title: "",
    style: {}, dataset: {},
    classList: { toggle() {} },
    appendChild() {},
    setAttribute() {},
    addEventListener(type, fn) { this["on" + type] = fn; },
    dispatch(type, event) {
      const fn = this["on" + type];
      return fn ? fn(event || { target: this, preventDefault() {} }) : undefined;
    },
    closest(sel) {
      if (sel === "[data-minutes]" && this.dataset && this.dataset.minutes) return this;
      return null;
    }
  }, extra || {});
  return el;
}

function bootPopup(shared, requests) {
  const els = {};
  function make(id, extra) {
    if (!els[id]) els[id] = element(id, extra);
    return els[id];
  }
  const buttons = ["5", "10", "15", "30", "60"].map(m => {
    const b = element("m" + m, { dataset: { minutes: m } });
    return b;
  });
  const presets = make("presets");
  presets.query = buttons;
  const document = {
    getElementById: (id) => make(id),
    querySelector: () => null,
    querySelectorAll: (sel) => (sel === "[data-minutes]" ? buttons : []),
    createElement: () => make("node")
  };
  const browser = {
    runtime: {
      sendMessage() { return Promise.resolve({ active: false, phase: "resting", level: "balanced" }); },
      openOptionsPage() {}
    },
    storage: {
      local: {
        get: async (key) => (typeof key === "string" ? { [key]: shared[key] } : {}),
        set: async (obj) => { Object.assign(shared, obj); }
      }
    },
    permissions: {
      request(opts) {
        requests.push(opts);
        return Promise.resolve(false);
      }
    }
  };
  const sandbox = {
    document, console, setTimeout, clearTimeout, URL,
    browser, chrome: browser, globalThis: null
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(EXT, "watch-logic.js"), "utf8"), sandbox, { filename: "watch-logic.js" });
  vm.runInContext(fs.readFileSync(path.join(EXT, "popup.js"), "utf8"), sandbox, { filename: "popup.js" });
  return { els, buttons, presets };
}

test("a declined page-access ask is remembered by the next popup", async () => {
  const shared = {};
  const requests = [];
  const first = bootPopup(shared, requests);
  await first.presets.dispatch("click", { target: first.buttons[0], preventDefault() {} });
  await new Promise(r => setTimeout(r, 0));
  assert.strictEqual(requests.length, 1);
  assert.strictEqual([].concat(requests[0].origins).join(","), "<all_urls>");
  assert.strictEqual(shared.accessAsked, true);

  const second = bootPopup(shared, requests);
  await new Promise(r => setTimeout(r, 0));
  await second.presets.dispatch("click", { target: second.buttons[0], preventDefault() {} });
  assert.strictEqual(requests.length, 1, "the reopened popup asked again");

  const asked = [];
  const els = {};
  function make(id) {
    if (!els[id]) els[id] = element(id);
    return els[id];
  }
  const document = {
    getElementById: (id) => make(id),
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: () => make("node")
  };
  const sandbox = {
    document, console, setInterval() { return 0; }, clearInterval() {}, setTimeout, clearTimeout, URL,
    fetch: async () => { throw new Error("no fetch"); },
    globalThis: null,
    browser: {
      permissions: { request(opts) { asked.push(opts); return Promise.resolve(false); } },
      runtime: { sendMessage: async () => ({ prefs: { defaultMinutes: 15, level: "balanced" } }) }
    }
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  for (const name of ["watch-logic.js", "similar-logic.js", "calibration-logic.js", "options.js"]) {
    vm.runInContext(fs.readFileSync(path.join(EXT, name), "utf8"), sandbox, { filename: name });
  }
  await new Promise(r => setTimeout(r, 0));
  const cover = els["cover-on"];
  cover.checked = true;
  await cover.dispatch("change");
  assert.strictEqual(asked.length, 1);
  assert.strictEqual([].concat(asked[0].origins).join(","), "<all_urls>");
});
