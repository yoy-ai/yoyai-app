#!/usr/bin/env node
// ═══════════════════════════════════════════════════════════════════
// LAUNCH READINESS — CHAT ROUND-TRIP HARNESS
// src/tests/e2e/chat-roundtrip.test.js
//
// WHY THIS EXISTS (debt row 11.0): there was no automated proof that
// "send a message" produces a model reply. Every existing suite proves a
// FRAGMENT — llm-pipeline.test.js proves the SDK call, fallback-routing-ux
// proves failover strings by grepping source, the panel tests prove widgets.
// Nothing proved the round trip end to end, so "chat works" was folklore.
//
// TWO STAGES, because conflating them is how a suite greens for the wrong
// reason. Stage 1 needs NO key and can FAIL; stage 2 needs a key and SKIPs
// without one. A keyless machine therefore still gets real protection
// against a broken renderer instead of a hollow "SKIP".
//
//   STAGE 1 (always runs, always decisive):
//     boot the real bubble factory headless, render a user bubble, and
//     render an assistant bubble from a FIXTURE reply. The fixture check is
//     reported as "render-only" and is NEVER counted as the round trip —
//     it proves the DOM path, not that a model replied.
//   STAGE 2 (needs a provider key, SKIPs cleanly without one):
//     one real turn to the routed provider, then (b) assistant bubble with
//     non-empty content, (c) provider+model recorded, (d) no uncaught error.
//
// WHAT IS REAL HERE (nothing under test is reimplemented):
//   1. Bubbles: src/renderer/js/index-tail-message.js is loaded VERBATIM
//      into a headless jsdom window and called through its own
//      addMessage()/addMessageUnsafe(). Same code the app ships.
//   2. Routing: src/runtime/sdk/providers.js selectModel — the same
//      selector the SDK agent and relay use.
//   3. The turn: a real HTTP turn to the routed provider. The request shape
//      mirrors relay-ai-methods._buildCallAIRequest because that builder is
//      a closure inside applyAIMethods and cannot be required directly.
//      callProvider() is the ONE owner in this file, so the request shape
//      cannot drift between assertions.
//
// WHAT IS SHIMMED (bounded, and stated so nobody is misled):
//   index-tail-message.js reads EIGHT globals it does not own. This list is
//   DERIVED, not eyeballed — two earlier revisions of this file claimed
//   "three" and then "five", and both were wrong (_lastStreamedText,
//   _ttsEnabled). Derivation: call addMessageUnsafe and add one stub per
//   "X is not defined" until it renders; the probe that does this lives beside
//   the harness. Re-derive the same way if the factory grows a dependency.
//     log, addTTSButton, autoScroll, speakText  → inert doubles
//     _lastStreamedText, _lastStreamedAt,       → the REAL cold-turn state
//     _lastSpokenText, _ttsEnabled                 (owned by index-inline-1.js
//       :76, set by index-inline-stream-done.js). "" / 0 / false are exactly
//       what the app holds before any streaming or speech, so the
//       duplicate-bubble guard and _maybeAutoSpeak behave as they do on a cold
//       turn. correct initial state, not a convenience fake — TTS must be OFF
//       headless because there is no speech engine in the test process.
//   Everything else (_formatMessageHtml, _extractThinking, _linkifyUrls,
//   _renderMedia, _attachBubbleChrome, ...) is defined INSIDE the file and
//   runs for real.
//
// SKIP CONTRACT: no provider key => print SKIP on stdout, exit 0 (STAGE 1
// verdict still decides the exit code, so a broken renderer is still red).
//
// DETERMINISM: stage 1 is fully deterministic. A live turn is asserted on
// SHAPE (non-empty, provider+model recorded, no uncaught error), never on the
// model's wording, so run-twice is stable.
//
// Run: node src/tests/e2e/chat-roundtrip.test.js [--json]
// ═══════════════════════════════════════════════════════════════════
"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const vm = require("vm");

const REPO = path.resolve(__dirname, "..", "..", "..");
const FIXED_PROMPT = "Reply with exactly one short sentence confirming you can hear me.";
const FIXTURE_REPLY = "[render-only fixture] the assistant bubble path is alive.";
const TURN_TIMEOUT_MS = 60_000;
const JSON_OUT = process.argv.includes("--json");

const checks = [];
let hardFail = 0;

// Single owner for verdict reporting: every assertion goes through here so
// the printed transcript, the --json payload and the exit code cannot disagree.
function check(name, cond, detail) {
  const ok = !!cond;
  if (!ok) hardFail++;
  checks.push({ name, ok, detail: detail == null ? "" : String(detail).slice(0, 240) });
  if (!JSON_OUT) {
    console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${detail ? " — " + String(detail).slice(0, 160) : ""}`);
  }
  return ok;
}

// ── 1. Provider key discovery ───────────────────────────────────────────────
// Targeted paths only. Never walks or greps a home directory: it reads ONE
// documented config location per candidate. Knowing where the config lives is
// not the same as scanning home.
function resolveConfig() {
  const candidates = [];
  if (process.env.YOY_E2E_CONFIG) candidates.push({ file: process.env.YOY_E2E_CONFIG, why: "YOY_E2E_CONFIG" });
  if (process.env.YOY_DATA_DIR)
    candidates.push({ file: path.join(process.env.YOY_DATA_DIR, "config.json"), why: "YOY_DATA_DIR" });
  if (process.env.YOY_INSTANCE) {
    candidates.push({
      file: path.join(os.homedir(), "YOY", process.env.YOY_INSTANCE, "config.json"),
      why: "YOY_INSTANCE",
    });
  }
  // Canonical per-agent data dir (see src/runtime/paths.js) — one path, no search.
  candidates.push({ file: path.join(os.homedir(), "YOY", "David", "config.json"), why: "canonical David" });

  for (const c of candidates) {
    try {
      if (!fs.existsSync(c.file)) continue;
      return { config: JSON.parse(fs.readFileSync(c.file, "utf8")), source: `${c.why} (${c.file})` };
    } catch {
      // Malformed config is not a key-present signal; fall through to the next
      // documented location. The SKIP line names where we looked.
    }
  }
  return { config: null, source: "none of: YOY_E2E_CONFIG, YOY_DATA_DIR, YOY_INSTANCE, canonical data dir" };
}

// Local runtimes (ollama / lm studio) need no key — they are reachable or they
// are not. Excluded here so a keyless cloud machine SKIPs honestly instead of
// half-running against a daemon that may not be installed.
const KEYLESS_PROVIDERS = new Set(["ollama", "lmstudio", "lm-studio", "local"]);

function pickKeyEntry(config) {
  const keys = (config && Array.isArray(config.apiKeys) ? config.apiKeys : []).filter(
    (k) => k && k.provider && k.key && !KEYLESS_PROVIDERS.has(String(k.provider).toLowerCase()),
  );
  if (keys.length === 0) return null;
  // Deterministic: config order is the app's own priority order (SmartRouter
  // sorts it). First wins so run-twice is identical.
  return keys[0];
}

// ── 2. Headless boot — the real renderer bubble factory in jsdom ───────────
function bootChatSurface() {
  const { JSDOM } = require("jsdom");
  const factoryPath = path.join(REPO, "src/renderer/js/index-tail-message.js");
  const factorySrc = fs.readFileSync(factoryPath, "utf8");
  // _normMsgTs / _applyMsgTime are owned by message-time.js, which
  // index.html loads BEFORE this factory (:15566). Load the REAL owner here
  // — not a stub — because the factory hard-calls _normMsgTs at :775; without
  // it addMessage() catches the ReferenceError, degrades to a raw bubble with
  // no .message-bubble, and the assistant-bubble assertion silently reads 0
  // chars. A stub would hide the same failure the app would show.
  const msgTimePath = path.join(REPO, "src/renderer/js/message-time.js");
  const msgTimeSrc = fs.readFileSync(msgTimePath, "utf8");

  const dom = new JSDOM(
    '<!doctype html><html><body><div id="messages"></div><div id="message-input"></div></body></html>',
    // url is required: about:blank is an opaque origin and localStorage
    // throws "not available for opaque origins" out of the render path.
    { runScripts: "outside-only", pretendToBeVisual: true, url: "http://localhost/" },
  );
  const win = dom.window;

  // The three globals the factory does not own (see header).
  const logLines = [];
  win.log = (m) => logLines.push(String(m));
  win.addTTSButton = () => {};
  win.autoScroll = true;
  win._lastStreamedText = ""; // real cold-turn state (index-inline-1.js:76)
  win._lastStreamedAt = 0; //   real cold-turn state — no stream yet
  win._lastSpokenText = ""; //  real cold-turn state — nothing spoken yet
  win._ttsEnabled = false; //   headless: no speech engine, so TTS is off
  win.speakText = () => {}; //  inert double — must not talk during a test
  win.YOY = {}; // no IPC in a headless turn; the factory guards every use

  const ctx = dom.getInternalVMContext();
  vm.runInContext(msgTimeSrc, ctx, { filename: msgTimePath });
  vm.runInContext(factorySrc, ctx, { filename: factoryPath });

  const addMessage = ctx.addMessage || win.addMessage;
  if (typeof addMessage !== "function") {
    throw new Error("boot failed: index-tail-message.js did not expose addMessage");
  }
  return { dom, win, addMessage, logLines };
}

// ── 3. The turn — real routing + one real provider request ─────────────────
const ENDPOINTS = {
  anthropic: "https://api.anthropic.com/v1/messages",
  openai: "https://api.openai.com/v1/chat/completions",
  xai: "https://api.x.ai/v1/chat/completions",
  groq: "https://api.groq.com/openai/v1/chat/completions",
  mistral: "https://api.mistral.ai/v1/chat/completions",
  deepseek: "https://api.deepseek.com/v1/chat/completions",
  openrouter: "https://openrouter.ai/api/v1/chat/completions",
  together: "https://api.together.xyz/v1/chat/completions",
  google: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
  gemini: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
};

// ONE owner for the outbound request shape (mirrors
// relay-ai-methods._buildCallAIRequest). The live call and the transcript both
// read this, so they cannot disagree.
function callProvider({ provider, model, apiKey, baseUrl, prompt }) {
  const p = String(provider).toLowerCase();
  const isAnthropic = p === "anthropic" || p === "anthropic-claude";
  const endpoint =
    baseUrl && /^https?:/.test(baseUrl)
      ? baseUrl.replace(/\/$/, "") + (isAnthropic ? "/v1/messages" : "/chat/completions")
      : ENDPOINTS[p];

  if (!endpoint) return Promise.resolve({ error: `no endpoint known for provider "${provider}"` });

  const headers = { "Content-Type": "application/json" };
  let body;
  if (isAnthropic) {
    headers["x-api-key"] = apiKey;
    headers["anthropic-version"] = "2023-06-01";
    body = { model, max_tokens: 256, messages: [{ role: "user", content: prompt }] };
  } else {
    headers.Authorization = `Bearer ${apiKey}`;
    body = { model, max_tokens: 256, messages: [{ role: "user", content: prompt }] };
  }

  return fetch(endpoint, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(TURN_TIMEOUT_MS),
  })
    .then(async (res) => {
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        return { error: `HTTP ${res.status}: ${(data && data.error && data.error.message) || "no message"}` };
      }
      const text =
        (data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content) ||
        (data.content && data.content[0] && data.content[0].text) ||
        "";
      return {
        text: String(text || ""),
        // Provider-echoed model is the strongest available proof the request
        // reached the model we actually routed to.
        echoedModel: data.model || data.model_name || "",
        provider,
        model,
      };
    })
    .catch((e) => ({ error: e && e.message ? e.message : String(e) }));
}

// ── 4. Main ────────────────────────────────────────────────────────────────
async function main() {
  const { config, source } = resolveConfig();
  const entry = pickKeyEntry(config);

  if (!JSON_OUT) {
    console.log("CHAT ROUND-TRIP — launch readiness proof");
    console.log(`  stage 1: render (no key needed)`);
    console.log(
      `  stage 2: live turn — ${entry ? `provider=${entry.provider} model=${entry.model || "(default)"}` : "no key, will SKIP"}`,
    );
    console.log(`  config:  ${source}`);
    console.log("");
  }

  // ── STAGE 1 — boots and renders, no key required, decisive ──
  let surface;
  try {
    surface = bootChatSurface();
  } catch (e) {
    check("stage 1: boot headless chat surface", false, (e && e.message) || e);
    return finish({ turns: [], uncaught: [] });
  }
  check("stage 1: boot headless chat surface + real addMessage", true, "jsdom + index-tail-message.js");

  // (a) user bubble
  const userBubble = surface.addMessage(FIXED_PROMPT, "user", [], null);
  const userBubbles = surface.win.document.querySelectorAll("#messages .message.user");
  check(
    "(a) user bubble appears with the exact prompt",
    userBubbles.length === 1 && userBubble && (userBubble.textContent || "").includes(FIXED_PROMPT),
    `${userBubbles.length} user bubble(s)`,
  );

  // RENDER-ONLY: proves the assistant DOM path without claiming a model replied.
  // Removed immediately so it cannot contaminate the (b) assertion below.
  const fixtureBubble = surface.addMessage(FIXTURE_REPLY, "assistant", [], null);
  const fixtureRaw = (fixtureBubble && fixtureBubble.querySelector(".message-bubble")?.dataset?.rawText) || "";
  check(
    "stage 1: assistant bubble RENDERS (fixture, render-only — not a reply)",
    !!fixtureBubble && fixtureRaw.trim().length > 0,
    `${fixtureRaw.trim().length} chars`,
  );
  if (fixtureBubble && fixtureBubble.remove) fixtureBubble.remove();

  const noKeyReason = `no provider key present (looked in: ${source})`;
  if (!entry) {
    if (!JSON_OUT) console.log(`  SKIP  stage 2: ${noKeyReason}`);
    return finish({ turns: [], uncaught: [], skipReason: noKeyReason });
  }

  // ── STAGE 2 — one real turn ──
  const uncaught = [];
  const onUncaught = (e) => uncaught.push(String((e && e.message) || e));
  process.on("uncaughtException", onUncaught);
  process.on("unhandledRejection", onUncaught);

  const { selectModel } = require(path.join(REPO, "src/runtime/sdk/providers"));
  const routed = selectModel({ apiKeys: [entry] }, FIXED_PROMPT) || {};
  const provider = routed.provider || entry.provider;
  const model = routed.modelName || routed.model || entry.model || "";

  const turn = await callProvider({
    provider,
    model,
    apiKey: entry.key,
    baseUrl: entry.baseUrl || entry.endpoint || "",
    prompt: FIXED_PROMPT,
  });

  const transcript = [{ role: "user", text: FIXED_PROMPT, provider: null, model: null }];

  if (turn.error) {
    // A key that exists but does not work is a real finding, not a skip: it
    // means the launch-readiness claim "chat works" is false right now.
    check("stage 2: provider answered", false, turn.error);
    transcript.push({ role: "assistant", text: "", provider, model, error: turn.error });
    surface.addMessage(`⚠️ ${turn.error}`, "assistant", [], null);
    process.off("uncaughtException", onUncaught);
    process.off("unhandledRejection", onUncaught);
    return finish({ turns: transcript, uncaught });
  }
  check("stage 2: provider answered", true, `${provider}/${model} in ${turn.text.length} chars`);

  // (b) assistant bubble with non-empty content
  const assistantBubble = surface.addMessage(turn.text, "assistant", [], { provider, model });
  const assistantBubbles = surface.win.document.querySelectorAll("#messages .message.assistant");
  const assistantRaw = (assistantBubble && assistantBubble.querySelector(".message-bubble")?.dataset?.rawText) || "";
  check(
    "(b) assistant bubble arrives with non-empty content",
    assistantBubbles.length === 1 && assistantRaw.trim().length > 0,
    `${assistantBubbles.length} assistant bubble(s), ${assistantRaw.trim().length} chars`,
  );

  // (c) assistant message records provider+model
  const record = { role: "assistant", text: assistantRaw, provider, model, echoedModel: turn.echoedModel };
  transcript.push(record);
  const echoedAgrees = !turn.echoedModel || turn.echoedModel === model;
  check(
    "(c) assistant message records provider+model",
    !!record.provider && !!record.model && echoedAgrees,
    `recorded ${record.provider}/${record.model}${turn.echoedModel ? ` (provider echoed ${turn.echoedModel})` : " (no echo)"}`,
  );

  // (d) no uncaught error during the turn
  process.off("uncaughtException", onUncaught);
  process.off("unhandledRejection", onUncaught);
  check("(d) no uncaught error during the turn", uncaught.length === 0, uncaught.join(" | "));

  return finish({ turns: transcript, uncaught });
}

function finish({ turns, uncaught, skipReason }) {
  const passed = checks.filter((c) => c.ok).length;
  const result = hardFail > 0 ? "FAIL" : skipReason ? "SKIP" : "PASS";
  if (JSON_OUT) {
    console.log(
      JSON.stringify({ result, skipReason: skipReason || null, checks, transcript: turns, uncaught }, null, 2),
    );
  } else {
    console.log("");
    console.log("── TRANSCRIPT OF THE REAL TURN ─────────────────────────────");
    if (turns.length === 0) console.log("  (no turn — stage 2 skipped)");
    for (const t of turns) {
      const who = t.role === "user" ? "USER" : "YOY ";
      const meta = t.provider ? `  [${t.provider}/${t.model}]` : "";
      console.log(`${who}${meta}`);
      console.log(`     ${String(t.text || t.error || "").replace(/\n/g, "\n     ")}`);
    }
    console.log("───────────────────────────────────────────────────────────");
    console.log(`RESULT: ${result} (${passed}/${checks.length} checks, stage 1 verdict is binding)`);
  }
  process.exit(hardFail === 0 ? 0 : 1);
}

main().catch((e) => {
  check("harness: unexpected failure", false, (e && e.stack) || String(e));
  finish({ turns: [], uncaught: [] });
});
