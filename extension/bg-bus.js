"use strict";
/* Tiny in-process event bus for background modules.
 * One-way events only. A throwing subscriber is logged and skipped so the
 * emitter (check-ins, blocking, breaks) keeps running. */
(function (root) {
  const handlers = Object.create(null);

  function list(name) {
    if (!handlers[name]) handlers[name] = [];
    return handlers[name];
  }

  function on(name, fn) {
    if (typeof name !== "string" || !name || typeof fn !== "function") return function () {};
    list(name).push(fn);
    return function off() {
      const arr = handlers[name];
      if (!arr) return;
      const i = arr.indexOf(fn);
      if (i >= 0) arr.splice(i, 1);
    };
  }

  function runOne(name, fn, payload) {
    try {
      const out = fn(payload);
      if (out && typeof out.then === "function") {
        out.catch(function (e) {
          try { console.error("LumiBus subscriber failed", name, e); } catch (x) { /* ignore */ }
        });
      }
    } catch (e) {
      try { console.error("LumiBus subscriber failed", name, e); } catch (x) { /* ignore */ }
    }
  }

  function emit(name, payload) {
    const arr = (handlers[name] || []).slice();
    for (let i = 0; i < arr.length; i++) runOne(name, arr[i], payload);
  }

  async function emitAsync(name, payload) {
    const arr = (handlers[name] || []).slice();
    for (let i = 0; i < arr.length; i++) {
      try {
        await arr[i](payload);
      } catch (e) {
        try { console.error("LumiBus subscriber failed", name, e); } catch (x) { /* ignore */ }
      }
    }
  }

  root.LumiBus = { on: on, emit: emit, emitAsync: emitAsync };
})(typeof globalThis !== "undefined" ? globalThis : this);
