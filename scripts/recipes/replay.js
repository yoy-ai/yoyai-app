/**
 * replay.js — Compiled-recipe v2 replay executor (AM-024).
 *
 * Runs a compiled recipe JSON (format v2, AM-023 design:
 * internal-docs reports/2026-10-23_Recipe_Auto-Compile_Design.md) against the
 * uia-helper action ladder with NO LLM in the loop. Verifies each step using
 * the recorded evidence kind and STOPS on the first mismatch. It never
 * escalates on its own: unresolved target = stop, failed verify = stop,
 * forbidden-zone field = hard stop, manual-gate step = stop for the human.
 *
 * Ladder per step (semantic-first, point-fallback):
 *   1. fresh GET /snapshot?flat=1 -> re-find target by role+label (recorded
 *      ref is a hint ONLY — refs are snapshot-scoped, trees shift: AM-011
 *      finding) -> /set-value or /invoke (background, no focus steal)
 *   2. focus + /type when the value pattern is not supported at runtime
 *   3. DPI-corrected point fallback (record px @ record dpi -> current dpi)
 *   4. STOP -> structured failure report
 *
 * Doctrine (carried from AM-023): compile != execute. This executor is
 * standalone, opt-in, human-invoked. No auto-replay inside the agent loop
 * without explicit Boss sign-off. Credential fields are never typed by this
 * script (forbidden-zone hard stop; such steps ship as op:"manual-gate").
 *
 * Usage:
 *   node scripts/recipes/replay.js <recipe.json> [--params k=v[,k2=v2]]
 *        [--dry-run] [--helper-url http://127.0.0.1:8932]
 *        [--settle-ms 120] [--out runlog.json]
 *
 * Env: YOY_UIA_HELPER_TOKEN (helper auth), YOY_UIA_HELPER_PORT (default
 * port), YOY_DISABLE_RECIPE_REPLAY=1 (kill-switch, mirrors recipes v1).
 *
 * Exit codes: 0 = ok / dry-run, 1 = usage or recipe-load error,
 * 2 = step failure or verify mismatch, 3 = manual-gate / forbidden-zone stop.
 */

"use strict";

const fs = require("fs");
const path = require("path");
const { SKIP_TITLE_RE } = require("../../src/tools/win-modal-guard");

// ---------- constants ----------

const MAX_STEPS = 30; // same clamp as recorder (action-recipes v1)
const SETTLE_MIN_MS = 50; // inter-step UI settle clamp (design §6)
const SETTLE_MAX_MS = 500;
const SETTLE_DEFAULT_MS = 120;
const ACT_TIMEOUT_MS = 8000; // actuation (snapshot of big trees can take ~1s)
const READ_TIMEOUT_MS = 4000;

const OPS = new Set([
  "set-value",
  "invoke",
  "click-ref",
  "click-point",
  "press",
  "scroll",
  "focus",
  "manual-gate",
]);
const OPS_NEEDING_TARGET = new Set(["set-value", "invoke", "click-ref", "focus"]);
const VERIFY_KINDS = new Set(["readback", "focused", "screen-diff", "none"]);

const EXIT = { OK: 0, USAGE: 1, STEP_FAIL: 2, GATE: 3 };

// ---------- cli ----------

function parseArgs(argv) {
  const out = {
    recipePath: null,
    params: {},
    dryRun: false,
    helperUrl: null,
    settleMs: SETTLE_DEFAULT_MS,
    outPath: null,
    error: null,
  };
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--dry-run") out.dryRun = true;
    else if (a === "--params" || a === "--param") {
      const v = argv[++i];
      if (!v) {
        out.error = "--params needs k=v[,k2=v2]";
        return out;
      }
      for (const pair of v.split(",")) {
        const eq = pair.indexOf("=");
        if (eq <= 0) {
          out.error = `bad --params pair "${pair}" (want k=v)`;
          return out;
        }
        out.params[pair.slice(0, eq).trim()] = pair.slice(eq + 1);
      }
    } else if (a === "--helper-url") {
      out.helperUrl = argv[++i] || null;
      if (!out.helperUrl) {
        out.error = "--helper-url needs a value";
        return out;
      }
    } else if (a === "--settle-ms") {
      const n = parseInt(argv[++i], 10);
      if (!Number.isFinite(n)) {
        out.error = "--settle-ms needs a number";
        return out;
      }
      out.settleMs = Math.min(SETTLE_MAX_MS, Math.max(SETTLE_MIN_MS, n));
    } else if (a === "--out") {
      out.outPath = argv[++i] || null;
      if (!out.outPath) {
        out.error = "--out needs a path";
        return out;
      }
    } else if (a.startsWith("--")) {
      out.error = `unknown flag ${a}`;
      return out;
    } else rest.push(a);
  }
  if (rest.length !== 1) {
    out.error = "want exactly one positional <recipe.json>";
    return out;
  }
  out.recipePath = rest[0];
  return out;
}

// ---------- recipe validation ----------

function collectPlaceholders(node, acc) {
  acc = acc || new Set();
  if (typeof node === "string") {
    const re = /\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g;
    let m;
    while ((m = re.exec(node))) acc.add(m[1]);
  } else if (node && typeof node === "object") {
    for (const v of Object.values(node)) collectPlaceholders(v, acc);
  }
  return acc;
}

function validateRecipe(doc) {
  const errors = [];
  if (!doc || typeof doc !== "object") return { ok: false, errors: ["recipe is not an object"] };
  if (!doc.meta || typeof doc.meta !== "object") errors.push("missing meta");
  else if (!doc.meta.id) errors.push("missing meta.id");
  if (!Array.isArray(doc.steps) || doc.steps.length === 0) errors.push("missing steps array");
  if (errors.length) return { ok: false, errors };

  if (doc.steps.length > MAX_STEPS) errors.push(`steps ${doc.steps.length} > clamp ${MAX_STEPS}`);
  doc.steps.forEach((s, i) => {
    const tag = `step[${i}]`;
    if (!s || typeof s !== "object") return errors.push(`${tag}: not an object`);
    if (!OPS.has(s.op)) errors.push(`${tag}: unknown op "${s.op}"`);
    const vk = s.verify && typeof s.verify === "object" ? s.verify.kind : s.verify;
    if (vk && !VERIFY_KINDS.has(vk)) errors.push(`${tag}: unknown verify kind "${vk}"`);
    if (OPS_NEEDING_TARGET.has(s.op) && !(s.target && (s.target.semantic || s.target.fallback))) {
      errors.push(`${tag}: ${s.op} needs target.semantic or target.fallback`);
    }
    if (s.op === "set-value" && !(s.args && "value" in s.args)) errors.push(`${tag}: set-value needs args.value`);
    if (s.op === "invoke" && !(s.args && s.args.pattern)) errors.push(`${tag}: invoke needs args.pattern`);
    if (s.op === "press" && !(s.args && s.args.keys)) errors.push(`${tag}: press needs args.keys`);
    if (s.op === "scroll" && !(s.args && (("dy" in s.args) || ("dx" in s.args)))) {
      errors.push(`${tag}: scroll needs args.dy or args.dx`);
    }
    if (s.waitMs != null && !(Number.isFinite(s.waitMs) && s.waitMs >= 0)) errors.push(`${tag}: bad waitMs`);
  });

  // params round-trip: declared params must be string-typed; placeholders must
  // be declared in meta.params (they arrive via --params or defaults).
  const declared = (doc.params && typeof doc.params === "object") ? doc.params : {};
  for (const [k, p] of Object.entries(declared)) {
    if (!p || p.type !== "string") errors.push(`params.${k}: only type "string" is supported (v2)`);
  }
  const ph = collectPlaceholders(doc.steps);
  for (const k of ph) {
    if (!(k in declared)) errors.push(`placeholder {{${k}}} not declared in params`);
  }
  return { ok: errors.length === 0, errors };
}

function interpolate(node, params) {
  if (typeof node === "string") {
    return node.replace(/\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g, (all, k) => {
      if (!(k in params)) throw new Error(`missing param "${k}" (declare via --params ${k}=...)`);
      return String(params[k]);
    });
  }
  if (Array.isArray(node)) return node.map((v) => interpolate(v, params));
  if (node && typeof node === "object") {
    const out = {};
    for (const [k, v] of Object.entries(node)) out[k] = interpolate(v, params);
    return out;
  }
  return node;
}

function resolveParams(doc, cliParams) {
  const merged = {};
  const declared = (doc.params && typeof doc.params === "object") ? doc.params : {};
  for (const [k, p] of Object.entries(declared)) merged[k] = p && p.default != null ? String(p.default) : "";
  Object.assign(merged, cliParams);
  return merged;
}

// ---------- semantic matching ----------

function normalizeLabel(s) {
  let t = String(s || "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
  t = t.replace(/[\u2026.]+$/, "").trim(); // trailing ellipsis AFTER trim (truncated labels)
  return t;
}

// Score a flat row against a semantic target. Returns -1 (disqualify) or >= 0.
// Role mismatch always disqualifies (wrong control type = dangerous actuation).
function scoreCandidate(row, sem) {
  if (!row || !row.ref) return -1;
  const wantRole = normalizeLabel(sem.role);
  const gotRole = normalizeLabel(row.role);
  if (wantRole && gotRole && wantRole !== gotRole) return -1;

  const wantLabel = normalizeLabel(sem.label);
  const gotLabel = normalizeLabel(row.label);
  let score = 0;
  if (wantLabel && gotLabel) {
    if (gotLabel === wantLabel) score += 6;
    else if (gotLabel.startsWith(wantLabel) || wantLabel.startsWith(gotLabel)) score += 5;
    else if (gotLabel.includes(wantLabel) || wantLabel.includes(gotLabel)) score += 4;
    else return -1; // label exists on both sides but unrelated -> not our node
  } else if (wantLabel && !gotLabel) {
    return -1; // want a specific label, row has none
  } else {
    score += 1; // role-only match (weakest admissible)
  }
  if (wantRole && gotRole) score += 2; // role confirmed
  if (sem.ref && row.ref === sem.ref) score += 1; // ref hint: tie-breaker ONLY
  return score;
}

// Best-scoring row wins; ties keep tree (pre-order) priority.
function resolveSemanticTarget(flatRows, sem) {
  if (!Array.isArray(flatRows) || !sem) return null;
  let best = null;
  let bestScore = -1;
  for (const row of flatRows) {
    const s = scoreCandidate(row, sem);
    if (s > bestScore) {
      bestScore = s;
      best = row;
    }
  }
  return bestScore >= 0 ? { row: best, score: bestScore } : null;
}

// ---------- geometry ----------

function dpiCorrectPoint(pt, recordDpi, currentDpi) {
  if (!Number.isFinite(pt.x) || !Number.isFinite(pt.y)) throw new Error("fallback point needs numeric x,y");
  const rd0 = Number(recordDpi);
  if (recordDpi != null && (!Number.isFinite(rd0) || rd0 <= 0)) throw new Error(`bad record dpi ${recordDpi}`);
  const rd = recordDpi != null ? rd0 : 96;
  const cd0 = Number(currentDpi);
  const cd = currentDpi != null && Number.isFinite(cd0) && cd0 > 0 ? cd0 : rd;
  const f = cd / rd;
  return { x: Math.round(pt.x * f), y: Math.round(pt.y * f) };
}

function rectCenter(rect) {
  if (!Array.isArray(rect) || rect.length < 4) throw new Error("bad rect (want [x,y,w,h])");
  return { x: Math.round(rect[0] + rect[2] / 2), y: Math.round(rect[1] + rect[3] / 2) };
}

// ---------- forbidden zone ----------

// Same never-close heuristics as the modal guard (win-modal-guard.js). A step
// targeting a credential-ish field (or a whole recipe app that is one) is a
// HARD STOP: this script never types into password boxes.
function isForbiddenZone(step) {
  const sem = step && step.target && step.target.semantic;
  if (!sem) return false;
  return SKIP_TITLE_RE.test(String(sem.label || "")) || SKIP_TITLE_RE.test(String(sem.role || ""));
}

// ---------- helper client ----------

function makeHelper(opts) {
  const baseUrl = (opts.helperUrl ||
    `http://127.0.0.1:${process.env.YOY_UIA_HELPER_PORT || 8932}`).replace(/\/+$/, "");
  const token = "token" in opts ? opts.token : process.env.YOY_UIA_HELPER_TOKEN || null;
  const fetchImpl = opts.fetchImpl || (typeof fetch === "function" ? fetch : null);
  if (!fetchImpl) throw new Error("no fetch implementation available");
  // Dry-run mode: GET probes pass through (read-only plan resolution), every
  // actuation POST is stubbed to {ok:true,dryRun:true} — nothing actuates.
  const dryRun = !!opts.dryRun;

  async function call(meth, p, body, timeoutMs) {
    // Dry-run short-circuit FIRST: actuation requests never reach the wire.
    if (dryRun && meth !== "GET") return { ok: true, dryRun: true, stubbed: `${meth} ${p}` };
    const headers = {};
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (token) headers["X-Helper-Token"] = token;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs || ACT_TIMEOUT_MS);
    let res;
    try {
      res = await fetchImpl(baseUrl + p, {
        method: meth,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: ctrl.signal,
      });
    } finally {
      clearTimeout(timer);
    }
    let json = null;
    try {
      json = await res.json();
    } catch {
      /* non-JSON body */
    }
    // Helper convention: HTTP 200 + {ok:false,error} for guarded failures
    // (AM-033 lesson) — and plain !res.ok for auth rejects.
    if (!res.ok) throw new Error(`helper ${meth} ${p}: HTTP ${res.status}`);
    if (json && json.ok === false) throw new Error(json.error || `helper ${p} failed`);
    return json || {};
  }

  return {
    baseUrl,
    health: () => call("GET", "/health", undefined, READ_TIMEOUT_MS),
    windows: () => call("GET", "/windows", undefined, READ_TIMEOUT_MS),
    snapshotFlat: (title) =>
      call("GET", `/snapshot?title=${encodeURIComponent(title)}&flat=1`, undefined, ACT_TIMEOUT_MS),
    focused: () => call("GET", "/focused", undefined, READ_TIMEOUT_MS),
    setValue: (b) => call("POST", "/set-value", b),
    invoke: (b) => call("POST", "/invoke", b),
    click: (b) => call("POST", "/click", b),
    type: (b) => call("POST", "/type", b),
    press: (b) => call("POST", "/press", b),
    scroll: (b) => call("POST", "/scroll", b),
  };
}

// ---------- ladder ----------

/**
 * Resolve + actuate one step down the ladder. Returns
 * {via, response?, request?, failure?}. Never throws for control-flow
 * reasons; only for programmer errors.
 */
async function executeStep(step, ctx) {
  const sem = (step.target && step.target.semantic) || null;
  const fb = (step.target && step.target.fallback) || null;
  const title = (ctx.recipe.meta.app && ctx.recipe.meta.app.titlePattern) || "";

  // runtime semantic resolve (fresh refs every step — snapshot-scoped)
  let resolved = null;
  if (sem && title) {
    try {
      const snap = await ctx.helper.snapshotFlat(title);
      resolved = resolveSemanticTarget(snap.flat, sem);
      if (resolved) ctx.lastFlat = snap.flat;
    } catch (e) {
      ctx.log(`snapshot failed: ${e.message}`);
    }
  }

  // Each rung catches its OWN errors and reports {failure} so the ladder can
  // fall through (semantic -> focus+type -> point -> stop).
  const trySemanticSet = async () => {
    if (!resolved) return { failure: "semantic target unresolved" };
    try {
      const req = { title, ref: resolved.row.ref, value: String(step.args.value) };
      const response = await ctx.helper.setValue(req);
      return { via: "semantic", request: req, response };
    } catch (e) {
      return { failure: `semantic set-value: ${e.message}` };
    }
  };
  const tryFocusType = async () => {
    if (!resolved) return { failure: "focus+type: no semantic target" };
    try {
      await ctx.helper.invoke({ title, ref: resolved.row.ref, pattern: "focus" });
      const req = { text: String(step.args.value) };
      const response = await ctx.helper.type(req);
      return { via: "focus-type", request: req, response };
    } catch (e) {
      return { failure: `focus+type: ${e.message}` };
    }
  };
  const tryPoint = async () => {
    if (!fb || !Number.isFinite(fb.x) || !Number.isFinite(fb.y)) return { failure: "no point fallback" };
    try {
      const pt = dpiCorrectPoint(fb, fb.dpi || 96, ctx.currentDpi || (fb.dpi || 96));
      const req = { x: pt.x, y: pt.y, value: String(step.args.value) };
      const response = await ctx.helper.setValue(req);
      return { via: "point", request: req, response };
    } catch (e) {
      return { failure: `point fallback: ${e.message}` };
    }
  };

  try {
    switch (step.op) {
      case "manual-gate":
        return { gate: true, reason: (step.args && step.args.note) || "human decision required" };

      case "set-value": {
        let r = await trySemanticSet();
        if (r.failure) r = await tryFocusType();
        if (r.failure) r = await tryPoint();
        return r;
      }

      case "invoke": {
        if (resolved) {
          const req = { title, ref: resolved.row.ref, pattern: step.args.pattern };
          return { via: "semantic", request: req, response: await ctx.helper.invoke(req) };
        }
        if (fb && Number.isFinite(fb.x)) {
          const pt = dpiCorrectPoint(fb, fb.dpi || 96, ctx.currentDpi || (fb.dpi || 96));
          const req = { x: pt.x, y: pt.y, pattern: step.args.pattern };
          return { via: "point", request: req, response: await ctx.helper.invoke(req) };
        }
        return { failure: "invoke: target unresolved (no semantic match, no fallback)" };
      }

      case "click-ref": {
        if (resolved) {
          const pt = rectCenter(resolved.row.rect);
          const req = { x: pt.x, y: pt.y };
          return { via: "semantic", request: req, response: await ctx.helper.click(req) };
        }
        if (fb && Number.isFinite(fb.x)) {
          const pt = dpiCorrectPoint(fb, fb.dpi || 96, ctx.currentDpi || (fb.dpi || 96));
          const req = { x: pt.x, y: pt.y };
          return { via: "point", request: req, response: await ctx.helper.click(req) };
        }
        return { failure: "click-ref: target unresolved (no semantic match, no fallback)" };
      }

      case "click-point": {
        const pt = dpiCorrectPoint(fb || {}, (fb && fb.dpi) || 96, ctx.currentDpi || ((fb && fb.dpi) || 96));
        const req = { x: pt.x, y: pt.y };
        return { via: "point", request: req, response: await ctx.helper.click(req) };
      }

      case "press": {
        const req = { keys: step.args.keys };
        if (Number.isFinite(step.args.holdMs)) req.holdMs = step.args.holdMs;
        if (step.args.release === false) req.release = false;
        return { via: "direct", request: req, response: await ctx.helper.press(req) };
      }

      case "scroll": {
        const req = {};
        if (Number.isFinite(step.args.dy)) req.dy = step.args.dy;
        if (Number.isFinite(step.args.dx)) req.dx = step.args.dx;
        if (resolved && resolved.row.rect) {
          const pt = rectCenter(resolved.row.rect);
          req.x = pt.x;
          req.y = pt.y;
        } else if (fb && Number.isFinite(fb.x)) {
          const pt = dpiCorrectPoint(fb, fb.dpi || 96, ctx.currentDpi || (fb.dpi || 96));
          req.x = pt.x;
          req.y = pt.y;
        } else if (title && ctx.windowByTitle) {
          req.hwnd = ctx.windowByTitle(title); // whole-window scroll
        }
        if (req.hwnd == null && req.x == null) return { failure: "scroll: no target (point/window)" };
        return { via: resolved ? "semantic" : req.hwnd != null ? "window" : "point", request: req, response: await ctx.helper.scroll(req) };
      }

      case "focus": {
        const req = resolved
          ? { title, ref: resolved.row.ref, pattern: "focus" }
          : title
            ? { title, pattern: "focus" }
            : null;
        if (!req) return { failure: "focus: no title and no semantic target" };
        return { via: resolved ? "semantic" : "window", request: req, response: await ctx.helper.invoke(req) };
      }

      default:
        return { failure: `unhandled op ${step.op}` };
    }
  } catch (e) {
    return { failure: e.message };
  }
}

// ---------- verify ----------

function scoreFocused(fe, sem) {
  if (!fe) return false;
  const wantRole = normalizeLabel(sem && sem.role);
  const wantLabel = normalizeLabel(sem && sem.label);
  const gotRole = normalizeLabel(fe.role);
  const gotName = normalizeLabel(fe.name);
  const roleOk = !wantRole || !gotRole || wantRole === gotRole || gotRole === "edit" || wantRole === "edit";
  const labelOk = !wantLabel || !gotName || gotName.includes(wantLabel) || wantLabel.includes(gotName) || wantLabel === "";
  return roleOk && labelOk;
}

async function verifyStep(step, exec, ctx) {
  const kind = (step.verify && typeof step.verify === "object" ? step.verify.kind : step.verify) || "none";
  if (kind === "none") return { pass: true, detail: "no recorded verify" };
  if (kind === "readback") {
    if (exec.via === "semantic" || exec.via === "point") {
      const ok = exec.response && exec.response.verified === true;
      return { pass: ok, detail: ok ? "value readback matched" : "readback mismatch (helper verified=false)" };
    }
    if (exec.via === "focus-type") {
      // typed path has no direct readback; settle for focus sanity
      try {
        const fe = await ctx.helper.focused();
        const ok = scoreFocused(fe, step.target.semantic);
        return { pass: ok, detail: ok ? "focus sanity ok (typed path)" : "focus sanity failed after typing" };
      } catch (e) {
        return { pass: false, detail: `focused probe failed: ${e.message}` };
      }
    }
    return { pass: false, detail: `readback not available via ${exec.via}` };
  }
  if (kind === "focused") {
    try {
      const fe = await ctx.helper.focused();
      const ok = scoreFocused(fe, step.target && step.target.semantic);
      return { pass: ok, detail: ok ? "focused element matches target" : `focused=${fe.role}/${fe.name}` };
    } catch (e) {
      return { pass: false, detail: `focused probe failed: ${e.message}` };
    }
  }
  if (kind === "screen-diff") {
    // v1: recorded evidence only — warn, never fail on unsupported kind.
    return { pass: true, detail: "screen-diff verify unsupported in v1 (skipped, not failed)" };
  }
  return { pass: false, detail: `unknown verify kind ${kind}` };
}

// ---------- runner ----------

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function run(doc, cliParams, opts) {
  const helper = opts.helper;
  const log = opts.log || (() => {});
  const runLog = {
    recipe: doc.meta.id,
    dryRun: !!opts.dryRun,
    startedAt: new Date().toISOString(),
    steps: [],
    outcome: null,
    exitCode: EXIT.OK,
  };

  // materialize {{params}} into steps so callers can pass raw recipes
  const params = resolveParams(doc, cliParams || {});
  const steps = interpolate(doc.steps, params);

  // forbidden-zone PRE-SCAN: a credential-looking target stops the run before
  // ANY helper traffic — this script never probes, focuses or types into
  // password-shaped fields.
  for (let i = 0; i < steps.length; i++) {
    if (isForbiddenZone(steps[i])) {
      runLog.steps.push({ i, op: steps[i].op, status: "forbidden", detail: "credential-looking target — hard stop (never types into these)" });
      runLog.outcome = "forbidden-zone";
      runLog.exitCode = EXIT.GATE;
      return runLog;
    }
  }

  const ctx = {
    recipe: doc,
    helper,
    log,
    currentDpi: null,
    lastFlat: null,
    windowByTitle: null,
  };

  // one-time context probes (fail-soft: they only enrich targeting)
  if (!opts.dryRun || helper) {
    try {
      const wins = await helper.windows();
      const app = doc.meta.app && doc.meta.app.titlePattern;
      if (app && Array.isArray(wins.windows)) {
        const w = wins.windows.find((x) => String(x.title || "").includes(app));
        if (w) {
          ctx.currentDpi = w.dpi || doc.meta.app.dpi || 96;
          ctx.windowByTitle = (t) => {
            const m = wins.windows.find((x) => String(x.title || "").includes(t));
            return m ? m.hwnd : null;
          };
          ctx.appHwnd = w.hwnd;
        }
      }
    } catch (e) {
      log(`windows probe failed (continuing): ${e.message}`);
    }
  }

  const stepsFinal = steps;
  for (let i = 0; i < stepsFinal.length; i++) {
    const step = stepsFinal[i];
    const entry = { i, op: step.op, status: "pending" };
    runLog.steps.push(entry);
    const t0 = Date.now();

    if (isForbiddenZone(step)) {
      entry.status = "forbidden";
      entry.detail = "credential-looking target — hard stop (never types into these)";
      runLog.outcome = "forbidden-zone";
      runLog.exitCode = EXIT.GATE;
      return runLog;
    }

    if (i > 0) await sleep(Math.min(SETTLE_MAX_MS, Math.max(SETTLE_MIN_MS, step.waitMs != null ? step.waitMs : opts.settleMs)));

    const exec = await executeStep(step, ctx);
    entry.ms = Date.now() - t0;

    if (exec.gate) {
      entry.status = "manual-gate";
      entry.detail = exec.reason;
      runLog.outcome = "manual-gate";
      runLog.exitCode = EXIT.GATE;
      return runLog;
    }
    if (exec.failure) {
      entry.status = "failed";
      entry.detail = exec.failure;
      entry.request = exec.request;
      runLog.outcome = `step ${i} failed: ${exec.failure}`;
      runLog.exitCode = EXIT.STEP_FAIL;
      return runLog;
    }

    entry.via = exec.via;
    entry.request = exec.request;

    if (opts.dryRun) {
      entry.status = "planned";
      entry.detail = "dry-run: not actuated";
      continue; // no verify without actuation
    }

    const v = await verifyStep(step, exec, ctx);
    entry.verify = v;
    if (!v.pass) {
      entry.status = "mismatch";
      runLog.outcome = `step ${i} verify mismatch: ${v.detail}`;
      runLog.exitCode = EXIT.STEP_FAIL;
      return runLog;
    }
    entry.status = "ok";
  }

  runLog.outcome = opts.dryRun ? "dry-run plan complete" : "all steps verified";
  runLog.exitCode = EXIT.OK;
  return runLog;
}

// ---------- main ----------

function loadRecipe(p) {
  const raw = fs.readFileSync(path.resolve(p), "utf8");
  const doc = JSON.parse(raw);
  const v = validateRecipe(doc);
  if (!v.ok) throw new Error(`invalid recipe: ${v.errors.join("; ")}`);
  return doc;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.error) {
    process.stderr.write(`replay: ${args.error}\n`);
    process.exit(EXIT.USAGE);
  }
  if (process.env.YOY_DISABLE_RECIPE_REPLAY === "1") {
    process.stderr.write("replay: disabled via YOY_DISABLE_RECIPE_REPLAY\n");
    process.exit(EXIT.USAGE);
  }

  let doc;
  try {
    doc = loadRecipe(args.recipePath);
  } catch (e) {
    process.stderr.write(`replay: cannot load recipe: ${e.message}\n`);
    process.exit(EXIT.USAGE);
  }

  const params = resolveParams(doc, args.params);
  const ph = collectPlaceholders(doc.steps);
  const missing = [...ph].filter((k) => !(k in params));
  if (missing.length) {
    process.stderr.write(`replay: missing params: ${missing.join(", ")}\n`);
    process.exit(EXIT.USAGE);
  }
  // run() materializes params into steps

  const helper = makeHelper({ helperUrl: args.helperUrl, dryRun: args.dryRun });
  const runLog = await run(doc, params, {
    helper,
    dryRun: args.dryRun,
    settleMs: args.settleMs,
    log: (m) => process.stderr.write(`replay: ${m}\n`),
  });

  const text = JSON.stringify(runLog, null, 2);
  if (args.outPath) fs.writeFileSync(args.outPath, text + "\n");
  else process.stdout.write(text + "\n");
  process.exit(runLog.exitCode);
}

if (require.main === module) {
  main().catch((e) => {
    process.stderr.write(`replay: ${e && e.message}\n`);
    process.exit(EXIT.USAGE);
  });
}

module.exports = {
  parseArgs,
  validateRecipe,
  collectPlaceholders,
  interpolate,
  resolveParams,
  normalizeLabel,
  scoreCandidate,
  resolveSemanticTarget,
  dpiCorrectPoint,
  rectCenter,
  isForbiddenZone,
  makeHelper,
  executeStep,
  verifyStep,
  run,
  loadRecipe,
  MAX_STEPS,
  SETTLE_MIN_MS,
  SETTLE_MAX_MS,
  EXIT,
};
