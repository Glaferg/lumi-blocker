"use strict";
/*
 * One judging queue per purpose (check-ins, pre-session tabs, vacation labels,
 * page verdict memo). No browser APIs, so it can be unit-tested.
 *  - One judgment at a time per tab. Asking again for the same key while it is
 *    in flight joins that flight instead of asking the model twice.
 *  - A different key for a busy tab waits, and only the newest one waits.
 *  - A flight with no answer after retryMs is treated as lost: the next request
 *    starts over. A late answer still arrives, marked current: false.
 *  - serial: true runs every tab's jobs one after another (background labels).
 *  - The answer is handed back, never written into a record the queue holds.
 *    The caller looks up its current record when the answer arrives.
 */
(function (root) {
  const DEFAULT_RETRY_MS = 60000;

  function create(opts) {
    opts = opts || {};
    const now = typeof opts.now === "function" ? opts.now : () => Date.now();
    const retryMs = Number(opts.retryMs) > 0 ? Number(opts.retryMs) : DEFAULT_RETRY_MS;
    const serial = !!opts.serial;
    const flights = new Map();   // tab id -> { key, startedAt, seq, promise }
    const waiting = new Map();   // tab id -> { key, run, resolve }
    const memo = new Map();      // key -> { verdict, at }
    let chain = Promise.resolve();
    let seq = 0;

    function live(f) { return !!(f && now() - f.startedAt < retryMs); }

    function start(tabId, key, run) {
      const id = ++seq;
      const go = async () => {
        let verdict = null, error = null;
        try { verdict = await run(); } catch (e) { error = e; }
        return { verdict, error, key };
      };
      let p;
      if (serial) { p = chain.then(go); chain = p.catch(() => {}); }
      else p = go();
      const flight = { key, startedAt: now(), seq: id, promise: null };
      flight.promise = p.then((out) => {
        const current = flights.get(tabId) === flight;
        if (current) flights.delete(tabId);
        const next = current ? waiting.get(tabId) : null;
        if (next) {
          waiting.delete(tabId);
          next.resolve(start(tabId, next.key, next.run).promise);
        }
        return Object.assign(out, { current, tabId });
      });
      flights.set(tabId, flight);
      return { started: true, promise: flight.promise };
    }

    /* run: async () => verdict. Returns { started, joined, queued, promise }.
     * The promise resolves to { verdict, error, key, current, tabId }. */
    function request(tabId, key, run) {
      const f = flights.get(tabId);
      if (live(f) && f.key === key) return { started: false, joined: true, promise: f.promise };
      if (live(f)) {
        const old = waiting.get(tabId);
        if (old && old.key === key) return { started: false, queued: true, promise: old.promise };
        let resolve;
        const promise = new Promise(r => { resolve = r; });
        if (old) old.resolve({ verdict: null, error: null, key: old.key, current: false, tabId, dropped: true });
        waiting.set(tabId, { key, run, resolve, promise });
        return { started: false, queued: true, promise };
      }
      const w = waiting.get(tabId);
      waiting.delete(tabId);
      const s = start(tabId, key, run);
      if (w) w.resolve(w.key === key ? s.promise
        : { verdict: null, error: null, key: w.key, current: false, tabId, dropped: true });
      return s;
    }

    function inFlight(tabId, key) {
      const f = flights.get(tabId);
      if (!live(f)) return false;
      return key == null || f.key === key;
    }
    function flightAge(tabId) {
      const f = flights.get(tabId);
      return f ? now() - f.startedAt : null;
    }
    function forget(tabId) {
      flights.delete(tabId);
      const w = waiting.get(tabId);
      if (w) w.resolve({ verdict: null, error: null, key: w.key, current: false, tabId, dropped: true });
      waiting.delete(tabId);
    }

    function remember(key, verdict) { if (key) memo.set(key, { verdict, at: now() }); }
    function recall(key, maxAgeMs) {
      const m = key ? memo.get(key) : null;
      if (!m) return null;
      if (Number(maxAgeMs) > 0 && now() - m.at > Number(maxAgeMs)) return null;
      return m.verdict;
    }
    function forgetKey(key) { memo.delete(key); }
    function clearMemo() { memo.clear(); }
    function memoSize() { return memo.size; }

    return { request, inFlight, flightAge, forget, remember, recall, forgetKey, clearMemo, memoSize, retryMs };
  }

  const api = { create, DEFAULT_RETRY_MS };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.JudgeQueue = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
