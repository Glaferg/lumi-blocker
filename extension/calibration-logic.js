"use strict";
/*
 * lumi-calibration/1 import and export.
 * Pure rules: strict schema, additive merge, hard allowlist left untouched.
 * Page text, full URLs, and timestamps are never stored.
 */
(function (root) {
  const W = (typeof module !== "undefined" && module.exports) ? require("./watch-logic.js") : root.WatchLogic;
  const S = (typeof module !== "undefined" && module.exports) ? require("./similar-logic.js") : root.SimilarLogic;

  const FORMAT = "lumi-calibration/1";
  const KEYS = ["format", "name", "created", "distractionSites", "focusSites", "exceptions", "distractionTerms", "focusTerms"];
  const OPTIONAL = ["status", "cutoffs", "lumiOpinion"];
  const TERM_RE = /^[a-z0-9]{2,40}$/;
  const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/;
  const MAX_LIST = 500;
  const MAX_TERMS = 400;
  const MAX_WEIGHT = 1000;

  function fail(error) { return { ok: false, error: error }; }

  function plain(value) {
    return !!value && typeof value === "object" && !Array.isArray(value);
  }

  function validCreated(s) {
    if (typeof s !== "string" || !ISO_RE.test(s)) return false;
    const d = new Date(s);
    if (Number.isNaN(d.getTime())) return false;
    const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})/.exec(s);
    const month = Number(m[2]), day = Number(m[3]), hour = Number(m[4]), min = Number(m[5]), sec = Number(m[6]);
    if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || min > 59 || sec > 59) return false;
    return true;
  }

  function hostList(list, label) {
    if (!Array.isArray(list)) return fail(label + " must be a list of sites.");
    if (list.length > MAX_LIST) return fail(label + " has too many sites.");
    const out = [];
    for (const item of list) {
      if (typeof item !== "string") return fail(label + " must contain only site names.");
      const n = W.normalizePattern(item);
      if (!n) return fail(label + " has a site that isn't a hostname: " + item.trim().slice(0, 80));
      if (!out.includes(n)) out.push(n);
    }
    return { ok: true, hosts: out };
  }

  function termMap(obj, label) {
    if (!plain(obj)) return fail(label + " must be an object of word weights.");
    const keys = Object.keys(obj);
    if (keys.length > MAX_TERMS) return fail(label + " has too many words.");
    const terms = {};
    for (const k of keys) {
      if (k === "__proto__" || k === "constructor" || k === "prototype")
        return fail(label + " has a word this file can't use.");
      if (!TERM_RE.test(k)) return fail(label + " has a word that isn't a lowercase token: " + String(k).slice(0, 40));
      const stemmed = S.stem(k);
      if (!TERM_RE.test(stemmed)) return fail(label + " has a word that isn't a lowercase token: " + k);
      const w = obj[k];
      if (typeof w !== "number" || !Number.isFinite(w) || w <= 0 || w > MAX_WEIGHT)
        return fail(label + " has a weight that isn't a positive number: " + k);
      terms[stemmed] = (terms[stemmed] || 0) + w;
    }
    return { ok: true, terms: terms };
  }

  function usableTerms(terms, data) {
    const stop = new Set((data && data.stopwords) || []);
    const out = {};
    for (const t in terms) if (!stop.has(t)) out[t] = terms[t];
    return out;
  }

  function prepared(file, data) {
    const out = {
      format: file.format,
      name: file.name,
      created: file.created,
      distractionSites: file.distractionSites,
      focusSites: file.focusSites,
      exceptions: file.exceptions,
      distractionTerms: usableTerms(file.distractionTerms, data),
      focusTerms: usableTerms(file.focusTerms, data)
    };
    if (file.status) out.status = file.status;
    if (file.cutoffs) out.cutoffs = file.cutoffs;
    if (file.lumiOpinion) out.lumiOpinion = file.lumiOpinion;
    return out;
  }

  function cutoffBlock(value) {
    if (!Object.prototype.hasOwnProperty.call(value, "cutoffs")) return { ok: true, cutoffs: null };
    const raw = value.cutoffs;
    if (!plain(raw)) return fail("cutoffs needs to be an object.");
    const levels = {
      light: ["close", "leave", "margin"],
      balanced: ["close", "leave", "margin"],
      thorough: ["close", "clearNo"]
    };
    const out = {};
    for (const k of Object.keys(raw)) {
      if (!levels[k]) return fail("cutoffs has a field this version doesn't use: " + k);
    }
    for (const level of Object.keys(levels)) {
      if (!Object.prototype.hasOwnProperty.call(raw, level)) continue;
      const block = raw[level];
      if (!plain(block)) return fail("cutoffs." + level + " needs to be an object.");
      const item = {};
      for (const key of Object.keys(block)) {
        if (levels[level].indexOf(key) === -1)
          return fail("cutoffs." + level + " has a field this version doesn't use: " + key);
        const n = block[key];
        if (typeof n !== "number" || !Number.isFinite(n) || n <= 0 || n > 1)
          return fail("cutoffs." + level + "." + key + " needs to be a number from 0 to 1.");
        item[key] = n;
      }
      if (Object.keys(item).length) out[level] = item;
    }
    return { ok: true, cutoffs: out };
  }

  function parse(value) {
    if (!plain(value)) return fail("This file isn't a calibration file.");
    const keys = Object.keys(value);
    if (keys.indexOf("__proto__") !== -1) return fail("This file isn't a calibration file.");
    const format = value.format;
    if (format !== FORMAT) {
      if (typeof format === "string" && format.indexOf("lumi-calibration/") === 0)
        return fail("This calibration version isn't supported.");
      return fail("This file isn't a lumi-calibration/1 file.");
    }
    for (const k of keys) {
      if (KEYS.indexOf(k) === -1 && OPTIONAL.indexOf(k) === -1)
        return fail("This file has a field this version doesn't use: " + k);
    }
    let status = "";
    if (Object.prototype.hasOwnProperty.call(value, "status")) {
      if (value.status !== "draft" && value.status !== "final")
        return fail("status needs to be draft or final.");
      status = value.status;
    }
    for (const k of KEYS) {
      if (!Object.prototype.hasOwnProperty.call(value, k)) return fail("This file is missing " + k + ".");
    }
    if (typeof value.name !== "string" || !value.name.trim() || value.name.trim().length > 80 || /[\u0000-\u001f]/.test(value.name))
      return fail("The name needs to be a short line of text.");
    if (!validCreated(value.created)) return fail("The created date needs to be an ISO date.");
    const distractionSites = hostList(value.distractionSites, "distractionSites");
    if (!distractionSites.ok) return distractionSites;
    const focusSites = hostList(value.focusSites, "focusSites");
    if (!focusSites.ok) return focusSites;
    const exceptions = hostList(value.exceptions, "exceptions");
    if (!exceptions.ok) return exceptions;
    const distractionTerms = termMap(value.distractionTerms, "distractionTerms");
    if (!distractionTerms.ok) return distractionTerms;
    const focusTerms = termMap(value.focusTerms, "focusTerms");
    if (!focusTerms.ok) return focusTerms;
    const cuts = cutoffBlock(value);
    if (!cuts.ok) return cuts;
    const file = {
      format: FORMAT,
      name: value.name.trim(),
      created: value.created,
      distractionSites: distractionSites.hosts,
      focusSites: focusSites.hosts,
      exceptions: exceptions.hosts,
      distractionTerms: distractionTerms.terms,
      focusTerms: focusTerms.terms
    };
    let lumiOpinion = null;
    if (Object.prototype.hasOwnProperty.call(value, "lumiOpinion")) {
      const opinion = hostList(value.lumiOpinion, "lumiOpinion");
      if (!opinion.ok) return opinion;
      lumiOpinion = opinion.hosts;
    }
    if (status) file.status = status;
    if (cuts.cutoffs) file.cutoffs = cuts.cutoffs;
    if (lumiOpinion) file.lumiOpinion = lumiOpinion;
    return { ok: true, file: file };
  }

  function onAllowlist(data, host) {
    return !!S.allowReason(data, "https://" + host + "/");
  }

  function baseSettings(ctx) {
    const saved = ctx && ctx.settings;
    const had = saved && Array.isArray(saved.sites);
    return {
      sites: had ? saved.sites.slice() : ((ctx.data && ctx.data.defaultSites) || []).slice(),
      exceptions: saved && Array.isArray(saved.exceptions) ? saved.exceptions.slice() : [],
      similar: !saved || saved.similar !== false,
      lumiOpinion: saved && Array.isArray(saved.lumiOpinion) ? saved.lumiOpinion.slice() : []
    };
  }

  function freshProfile(profile) {
    const next = profile ? JSON.parse(JSON.stringify(profile)) : S.emptyProfile();
    if (!next.distract) next.distract = S.emptyProfile().distract;
    if (!next.safe) next.safe = S.emptyProfile().safe;
    if (!next.signals) next.signals = [];
    if (!Array.isArray(next.focusSites)) next.focusSites = [];
    if (!next.distract.terms) next.distract.terms = {};
    if (!next.safe.terms) next.safe.terms = {};
    return next;
  }

  function mergeTerms(side, terms) {
    const keys = Object.keys(terms);
    if (!keys.length) return 0;
    let added = 0;
    if (!side.termHits) side.termHits = {};
    for (const t of keys) {
      side.terms[t] = (side.terms[t] || 0) + terms[t];
      side.termHits[t] = Math.max(side.termHits[t] || 0, 2);
      added += terms[t];
    }
    side.terms = S.pruneTerms(side.terms);
    side.weight = (side.weight || 0) + added;
    side.count = (side.count || 0) + 1;
    return keys.length;
  }

  function plan(file, ctx) {
    const settings = baseSettings(ctx);
    const profile = freshProfile(ctx && ctx.profile);
    const watch = ctx && ctx.watch ? JSON.parse(JSON.stringify(ctx.watch)) : null;
    const now = ctx && ctx.now || 0;
    const active = !!(watch && watch.active && watch.endsAt > now);
    const data = ctx && ctx.data;
    const skippedAllow = [];
    const addSites = [];
    const alreadySites = [];
    for (const host of file.distractionSites) {
      if (onAllowlist(data, host)) { skippedAllow.push(host); continue; }
      if (settings.sites.includes(host)) alreadySites.push(host);
      else { settings.sites.push(host); addSites.push(host); }
    }
    if (settings.sites.length > MAX_LIST) return fail("That would make the watch list too long.");
    const addExceptions = [];
    const alreadyExceptions = [];
    for (const host of file.exceptions) {
      if (settings.exceptions.includes(host)) alreadyExceptions.push(host);
      else { settings.exceptions.push(host); addExceptions.push(host); }
    }
    if (settings.exceptions.length > MAX_LIST) return fail("That would make the exception list too long.");
    const protectedHosts = settings.exceptions.slice();
    if (active && watch.patterns) {
      for (const host of addSites) {
        if (protectedHosts.includes(host)) continue;
        if (watch.exceptions && watch.exceptions.includes(host)) continue;
        if (!watch.patterns.includes(host)) watch.patterns.push(host);
      }
      if (watch.patterns.length > MAX_LIST) return fail("That would make the watch list too long.");
    }
    const addOpinion = [];
    const alreadyOpinion = [];
    const skippedOpinion = [];
    for (const host of file.lumiOpinion || []) {
      if (onAllowlist(data, host)) { skippedOpinion.push(host); continue; }
      if (settings.lumiOpinion.includes(host)) alreadyOpinion.push(host);
      else { settings.lumiOpinion.push(host); addOpinion.push(host); }
    }
    if (settings.lumiOpinion.length > MAX_LIST) return fail("That would make Lumi's Opinion too long.");
    const addFocus = [];
    const alreadyFocus = [];
    for (const host of file.focusSites) {
      if (profile.focusSites.includes(host)) alreadyFocus.push(host);
      else { profile.focusSites.push(host); addFocus.push(host); }
    }
    if (profile.focusSites.length > MAX_LIST) return fail("That would make the focus list too long.");
    return {
      ok: true,
      settings: settings,
      profile: profile,
      watch: watch,
      active: active,
      skippedAllow: skippedAllow,
      addSites: addSites,
      alreadySites: alreadySites,
      addExceptions: addExceptions,
      alreadyExceptions: alreadyExceptions,
      addFocus: addFocus,
      alreadyFocus: alreadyFocus,
      addOpinion: addOpinion,
      alreadyOpinion: alreadyOpinion,
      skippedOpinion: skippedOpinion
    };
  }

  function applyTerms(profile, file, data, addFocus, now) {
    mergeTerms(profile.distract, file.distractionTerms);
    for (const host of addFocus) {
      profile = S.fold(profile, {
        polarity: "safe",
        text: host.replace(/\./g, " "),
        weight: 1,
        host: host,
        now: now || 0,
        data: data
      });
    }
    if (!Array.isArray(profile.focusSites)) profile.focusSites = [];
    mergeTerms(profile.safe, file.focusTerms);
    return profile;
  }

  function rememberExemplar(list, text, weight) {
    const t = String(text || "").replace(/\s+/g, " ").trim();
    if (!t) return;
    const key = t.toLowerCase();
    const hit = list.find(e => String(e.text).toLowerCase() === key);
    if (hit) {
      if (weight > hit.weight) hit.weight = weight;
      return;
    }
    list.push({ text: t, weight: weight > 0 ? weight : 1 });
  }

  function withExemplars(profile, file, data) {
    const next = profile;
    if (!next.exemplars) next.exemplars = { distract: [], safe: [] };
    if (!next.exemplars.distract) next.exemplars.distract = [];
    if (!next.exemplars.safe) next.exemplars.safe = [];
    for (const host of file.distractionSites) {
      if (onAllowlist(data, host)) continue;
      rememberExemplar(next.exemplars.distract, host.replace(/[.\-]+/g, " "), 2);
    }
    for (const host of file.focusSites)
      rememberExemplar(next.exemplars.safe, host.replace(/[.\-]+/g, " "), 2);
    return next;
  }

  function sentences(file, planned) {
    const lines = [];
    const mark = file.status === "draft" ? " · Draft" : (file.status === "final" ? " · Final" : "");
    lines.push(file.name + " · " + file.created + mark);
    if (planned.addSites.length)
      lines.push("Adds " + planned.addSites.length + " " + (planned.addSites.length === 1 ? "site" : "sites") + " to the watch list: " + planned.addSites.join(", ") + ".");
    else lines.push("No new distraction sites.");
    if (planned.alreadySites.length)
      lines.push("Already on the watch list: " + planned.alreadySites.join(", ") + ".");
    if (planned.skippedAllow.length)
      lines.push("Left on the calm list, and not added: " + planned.skippedAllow.join(", ") + ". The calm list itself is not changed.");
    const both = file.distractionSites.filter(h => file.focusSites.includes(h) && planned.skippedAllow.indexOf(h) === -1);
    if (both.length)
      lines.push("On both lists, so a watch still closes them: " + both.join(", ") + ".");
    if (planned.addFocus.length)
      lines.push("Teaches " + planned.addFocus.length + " focus " + (planned.addFocus.length === 1 ? "site" : "sites") + ": " + planned.addFocus.join(", ") + ".");
    else lines.push("No new focus sites.");
    const dTerms = Object.keys(file.distractionTerms).length;
    const fTerms = Object.keys(file.focusTerms).length;
    if (dTerms) lines.push("Adds " + dTerms + " distraction " + (dTerms === 1 ? "word" : "words") + ".");
    if (fTerms) lines.push("Adds " + fTerms + " focus " + (fTerms === 1 ? "word" : "words") + ".");
    if (file.cutoffs)
      lines.push("Names cutoffs for reference. Import does not change the lines a watch uses.");
    if (planned.addOpinion && planned.addOpinion.length)
      lines.push("Adds " + planned.addOpinion.length + " " + (planned.addOpinion.length === 1 ? "site" : "sites") + " to Lumi's Opinion: " + planned.addOpinion.join(", ") + ".");
    if (planned.skippedOpinion && planned.skippedOpinion.length)
      lines.push("Left off Lumi's Opinion, because they stay on the calm list: " + planned.skippedOpinion.join(", ") + ".");
    if (planned.addExceptions.length) {
      lines.push("Saves " + planned.addExceptions.length + " " + (planned.addExceptions.length === 1 ? "exception" : "exceptions") + ": " + planned.addExceptions.join(", ") + ".");
      if (planned.active)
        lines.push("This session keeps the exceptions it started with. The new ones are used next time.");
    }
    if (!planned.addSites.length && !planned.addFocus.length && !planned.addExceptions.length && !dTerms && !fTerms)
      lines.push("Nothing new to add. Your profile already has all of this.");
    return lines;
  }

  function preview(value, ctx) {
    const parsed = parse(value);
    if (!parsed.ok) return parsed;
    const file = prepared(parsed.file, ctx && ctx.data);
    const planned = plan(file, ctx || {});
    if (!planned.ok) return planned;
    return {
      ok: true,
      name: parsed.file.name,
      created: parsed.file.created,
      lines: sentences(file, planned),
      addSites: planned.addSites,
      addFocus: planned.addFocus,
      addExceptions: planned.addExceptions,
      skippedAllow: planned.skippedAllow
    };
  }

  function apply(value, ctx) {
    const parsed = parse(value);
    if (!parsed.ok) return parsed;
    const file = prepared(parsed.file, ctx && ctx.data);
    const planned = plan(file, ctx || {});
    if (!planned.ok) return planned;
    let profile = planned.profile;
    const beforeFocus = (ctx && ctx.profile && ctx.profile.focusSites) || [];
    const addFocus = file.focusSites.filter(h => beforeFocus.indexOf(h) === -1);
    profile.focusSites = beforeFocus.slice();
    for (const host of file.focusSites) if (!profile.focusSites.includes(host)) profile.focusSites.push(host);
    profile = applyTerms(profile, file, ctx && ctx.data, addFocus, ctx && ctx.now);
    profile = withExemplars(profile, file, ctx && ctx.data);
    return {
      ok: true,
      profile: profile,
      settings: planned.settings,
      watch: planned.watch,
      lines: sentences(file, planned),
      skippedAllow: planned.skippedAllow
    };
  }

  function roundWeight(n) {
    return Math.round(n * 10000) / 10000;
  }

  function exportTerms(terms) {
    const out = {};
    const keys = Object.keys(terms || {}).filter(t => TERM_RE.test(t) && typeof terms[t] === "number" && terms[t] > 0);
    keys.sort();
    for (const t of keys.slice(0, MAX_TERMS)) out[t] = roundWeight(terms[t]);
    return out;
  }

  function exportProfile(ctx) {
    const settings = baseSettings(ctx || {});
    const profile = freshProfile(ctx && ctx.profile);
    const now = (ctx && ctx.now) || Date.now();
    return {
      format: FORMAT,
      name: "Your profile",
      created: new Date(now).toISOString(),
      distractionSites: settings.sites.slice(),
      focusSites: profile.focusSites.slice(),
      exceptions: settings.exceptions.slice(),
      lumiOpinion: (settings.lumiOpinion || []).slice(),
      distractionTerms: exportTerms(profile.distract.terms),
      focusTerms: exportTerms(profile.safe.terms)
    };
  }

  const api = { FORMAT, parse, preview, apply, exportProfile };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.CalibrationLogic = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
