#!/usr/bin/env node
/**
 * LAUNCH READINESS — TTS THREE ROUTES (queue row 15.0)
 *
 * Contract under test (Boss directive: DO NOT CHANGE TTS CODE):
 *   Route 1  kokoro      — Python worker (src/voice/kokoro-worker.py, kokoro-onnx)
 *   Route 2  webspeech   — OS Web Speech API (window.speechSynthesis)
 *   Route 3  piper       — same Python worker, action "piper_tts", ONNX voices
 *
 * Two things are asserted, and nothing else:
 *   A. REACHABILITY — for each route: the owner function exists in the shipped
 *      selector, the IPC channel is whitelisted in preload AND has an
 *      ipcMain.handle registration, and the on-disk asset (worker / model dir)
 *      the route needs is present.
 *   B. FALLBACK ORDER — the selector is EXECUTED (extracted verbatim from the
 *      shipped source, run against stubs) and must fall through in the one
 *      documented order: enhanced → espeak → native → kokoro → piper →
 *      webspeech. A route that handles playback must STOP the chain.
 *
 * Output contract from the queue row: three explicit PASS/SKIP lines, each
 * SKIP carrying the reason the route is skipped.
 *
 * Run: node --test src/tests/e2e/tts-routes.test.js
 * (node:test on purpose — vitest's include is src/tests/unit/** only, and a
 *  self-invoking e2e file under vitest reports "No test suite found".)
 */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..", "..", "..");
const F = {
  selector: path.join(ROOT, "src/renderer/js/tts-speak-functions.js"),
  worker: path.join(ROOT, "src/voice/kokoro-worker.py"),
  preload: path.join(ROOT, "src/preload.js"),
  kokoroHandler: path.join(ROOT, "src/main/audio-workers.js"),
  piperHandler: path.join(ROOT, "src/ipc/tts-stt-utility-handlers.js"),
  piperVoices: path.join(ROOT, "resources/piper/voices"),
};

const read = (p) => fs.readFileSync(p, "utf8");
const selectorSrc = read(F.selector);

// ── single owner for "pull one function body out of the shipped source" ──────
// Brace scan that ignores quotes, template literals and comments, so a "}" in a
// string can never truncate the body and silently weaken the assertions below.
function extractFunction(src, header) {
  const start = src.indexOf(header);
  assert.notStrictEqual(start, -1, `selector no longer declares ${header}`);
  let i = src.indexOf("{", start);
  assert.notStrictEqual(i, -1, `${header} has no body`);
  const bodyStart = i;
  let depth = 0;
  let quote = null;
  for (; i < src.length; i++) {
    const c = src[i];
    const n = src[i + 1];
    if (quote) {
      if (c === "\\") {
        i++;
        continue;
      }
      if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") {
      quote = c;
      continue;
    }
    if (c === "/" && n === "/") {
      i = src.indexOf("\n", i);
      if (i < 0) break;
      continue;
    }
    if (c === "/" && n === "*") {
      i = src.indexOf("*/", i + 2);
      if (i < 0) break;
      i++;
      continue;
    }
    if (c === "{") depth++;
    else if (c === "}") {
      depth--;
      if (depth === 0) return src.slice(bodyStart, i + 1);
    }
  }
  throw new Error(`unbalanced braces extracting ${header}`);
}

// The six call sites, in the order the shipped selector calls them.
function routeChain() {
  const body = extractFunction(selectorSrc, "async function _dispatchTTSRoutes");
  return [...body.matchAll(/_(?:try|start)Route(\w+)\s*\(/g)].map((m) => m[1]);
}

const CHAIN = routeChain();
const DOCUMENTED_ORDER = ["Enhanced", "Espeak", "Native", "Kokoro", "Piper", "WebSpeech"];

// ── route reachability probes (each returns { status, evidence } ) ───────────
function probeKokoro() {
  const ev = [];
  if (!CHAIN.includes("Kokoro")) return { status: "SKIP", reason: "no _tryRouteKokoro call in selector" };
  ev.push("selector:_tryRouteKokoro");
  if (!/tts:kokoro-speak/.test(read(F.preload)))
    return { status: "SKIP", reason: "tts:kokoro-speak not whitelisted in preload" };
  ev.push("preload:tts:kokoro-speak");
  if (!/ipcMain\.handle\(\s*["']tts:kokoro-speak["']/.test(read(F.kokoroHandler)))
    return { status: "SKIP", reason: "no ipcMain.handle for tts:kokoro-speak" };
  ev.push("handler:audio-workers.js");
  if (!fs.existsSync(F.worker) || fs.statSync(F.worker).size < 1000)
    return { status: "SKIP", reason: "src/voice/kokoro-worker.py missing or stub-sized" };
  ev.push("worker:kokoro-worker.py");
  return { status: "PASS", reason: ev.join(" + ") };
}

function probeWebSpeech() {
  const ev = [];
  if (!CHAIN.includes("WebSpeech")) return { status: "SKIP", reason: "no _startRouteWebSpeech call in selector" };
  ev.push("selector:_startRouteWebSpeech");
  const body = extractFunction(selectorSrc, "async function _startRouteWebSpeech");
  if (!/window\.speechSynthesis/.test(body))
    return { status: "SKIP", reason: "WebSpeech route no longer touches window.speechSynthesis" };
  ev.push("api:window.speechSynthesis");
  if (CHAIN[CHAIN.length - 1] !== "WebSpeech")
    return { status: "SKIP", reason: `terminal position taken by ${CHAIN[CHAIN.length - 1]}` };
  ev.push("position:terminal");
  return { status: "PASS", reason: ev.join(" + ") };
}

function probePiper() {
  const ev = [];
  if (!CHAIN.includes("Piper")) return { status: "SKIP", reason: "no _tryRoutePiper call in selector" };
  ev.push("selector:_tryRoutePiper");
  if (!/tts:piper-speak/.test(read(F.preload)))
    return { status: "SKIP", reason: "tts:piper-speak not whitelisted in preload" };
  ev.push("preload:tts:piper-speak");
  if (!/ipcMain\.handle\(\s*["']tts:piper-speak["']/.test(read(F.piperHandler)))
    return { status: "SKIP", reason: "no ipcMain.handle for tts:piper-speak" };
  ev.push("handler:tts-stt-utility-handlers.js");
  if (!/def handle_piper_tts/.test(read(F.worker)))
    return { status: "SKIP", reason: "kokoro-worker.py has no handle_piper_tts" };
  ev.push("worker:handle_piper_tts");
  if (!fs.existsSync(F.piperVoices))
    return {
      status: "SKIP",
      reason:
        "resources/piper/voices absent — channel is wired but no ONNX voices ship, so piper_tts cannot produce audio",
    };
  ev.push("assets:resources/piper/voices");
  return { status: "PASS", reason: ev.join(" + ") };
}

// ── A. selector shape ───────────────────────────────────────────────────────
test("A1 selector calls the six routes in the one documented order", () => {
  assert.deepStrictEqual(CHAIN, DOCUMENTED_ORDER);
});

test("A2 web-speech is terminal — no route follows the last-resort engine", () => {
  assert.strictEqual(CHAIN[CHAIN.length - 1], "WebSpeech");
});

// ── B. behavioural fallback, executing the shipped selector ─────────────────
// The dispatcher's helpers are free identifiers, so build it with them as
// parameters — parameters keep the helper names byte-identical, and a seventh
// free identifier would throw ReferenceError instead of passing silently.
async function runWithStubs(handled) {
  const body = extractFunction(selectorSrc, "async function _dispatchTTSRoutes");
  const helpers = [
    "_tryRouteEnhanced",
    "_tryRouteEspeak",
    "_tryRouteNative",
    "_tryRouteKokoro",
    "_tryRoutePiper",
    "_startRouteWebSpeech",
  ];
  // Data params travel too — the shipped body reads savedVoice/_stChunks/ttsLang/fullCfg.
  const params = ["savedVoice", "_stChunks", "ttsLang", "fullCfg", ...helpers];
  const src = `async function dispatch(${params.join(", ")}) ${body}`;
  const dispatch = new Function(`${src}; return dispatch;`)();
  const calls = [];
  const routeName = (id) => id.replace(/^_(?:try|start)Route/, "");
  const stubs = helpers.map((name) => async () => {
    calls.push(name);
    // Compare the ROUTE name ("Piper"), not the helper identifier ("_tryRoutePiper").
    return handled.includes(routeName(name)) ? true : false;
  });
  await dispatch("ws::en-AU", ["one chunk"], "en", {}, ...stubs);
  return calls.map(routeName);
}

test("B1 all routes decline → every route is tried exactly once, in order", async () => {
  const calls = await runWithStubs([]);
  assert.deepStrictEqual(calls, DOCUMENTED_ORDER);
});

test("B2 kokoro unavailable → falls through to piper, web-speech untouched", async () => {
  const calls = await runWithStubs(["Piper"]);
  assert.deepStrictEqual(calls, ["Enhanced", "Espeak", "Native", "Kokoro", "Piper"]);
  assert.ok(!calls.includes("WebSpeech"), "web-speech must not run once piper handled playback");
});

test("B3 kokoro handles playback → chain STOPS (no eager fallback)", async () => {
  const calls = await runWithStubs(["Kokoro"]);
  assert.deepStrictEqual(calls, ["Enhanced", "Espeak", "Native", "Kokoro"]);
});

test("B4 kokoro + piper both unavailable → web-speech is the last resort", async () => {
  const calls = await runWithStubs(["WebSpeech"]);
  assert.deepStrictEqual(calls.slice(-3), ["Kokoro", "Piper", "WebSpeech"]);
});

// ── C. the deliverable: three explicit PASS/SKIP lines ──────────────────────
test("C1 three routes report PASS/SKIP with a reason (no silent pass)", () => {
  const routeResults = [
    ["kokoro", probeKokoro()],
    ["webspeech", probeWebSpeech()],
    ["piper", probePiper()],
  ];

  const lines = routeResults.map(([route, r]) => {
    if (r.status === "PASS") return `PASS route=${route} evidence=${r.reason}`;
    assert.ok(r.reason && r.reason.length > 10, `SKIP route=${route} must carry a real reason`);
    return `SKIP route=${route} reason=${r.reason}`;
  });

  // Visible in the runner output — this IS the row's done-criteria.
  for (const line of lines) console.log(line);

  assert.strictEqual(lines.length, 3);
  for (const line of lines) assert.match(line, /^(PASS|SKIP) route=(kokoro|webspeech|piper) /);
  const skips = lines.filter((l) => l.startsWith("SKIP "));
  for (const s of skips) assert.match(s, /reason=\S/);

  // Two of three routes are wired end-to-end; piper may legitimately SKIP on a
  // shipped tree without ONNX voices, but never silently — it prints a reason.
  assert.ok(
    lines.some((l) => l.startsWith("PASS route=kokoro")),
    "kokoro must be reachable",
  );
  assert.ok(
    lines.some((l) => l.startsWith("PASS route=webspeech")),
    "web-speech must be reachable",
  );
});
