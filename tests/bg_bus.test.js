"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

function loadBus() {
  const sb = { console: { error() {} }, globalThis: null };
  sb.globalThis = sb;
  vm.createContext(sb);
  vm.runInContext(fs.readFileSync(path.join(__dirname, "../extension/bg-bus.js"), "utf8"), sb);
  return sb.LumiBus;
}

test("bus: a throwing subscriber does not stop later subscribers or the emitter", () => {
  const bus = loadBus();
  const seen = [];
  bus.on("checkin-answered", () => { throw new Error("mood boom"); });
  bus.on("checkin-answered", (p) => { seen.push(p && p.focused); });
  assert.doesNotThrow(() => bus.emit("checkin-answered", { focused: true }));
  assert.deepStrictEqual(seen, [true]);
});

test("bus: emitAsync isolates a rejecting subscriber", async () => {
  const bus = loadBus();
  const seen = [];
  bus.on("strike-added", async () => { throw new Error("gamer boom"); });
  bus.on("strike-added", async (p) => { seen.push(p && p.count); });
  await bus.emitAsync("strike-added", { count: 2 });
  assert.deepStrictEqual(seen, [2]);
});
