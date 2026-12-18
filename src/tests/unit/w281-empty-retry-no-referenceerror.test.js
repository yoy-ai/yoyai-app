/**
 * W281 regression guard — renderer empty/dead-bubble auto-retry must not throw.
 *
 * HISTORY (2026-10-28): src/renderer/js/index-inline-stream-done.js built the
 * dedup key with `_lastMsg`, but the only `const _lastMsg` lived in a NESTED
 * block ~12 lines below. So on every empty/dead-bubble path the handler threw
 * `ReferenceError: _lastMsg is not defined` — the dead bubble was already
 * removed and the typing indicator hidden, then the throw aborted the retry
 * and the error never surfaced. Live proof: main.log
 *   2026-10-28T05:35:18.490Z [Renderer:❌ ERROR] Uncaught (in promise)
 *   Error: _lastMsg is not defined
 * User-visible symptom: message sent (desktop OR phone via Chat Link) and then
 * silence — no reply, no error.
 *
 * [2026-11-14] #1905 hoisted _liveBubble() above this block — function-scoped
 * at runtime, so the harness injects it as a free variable instead.
 *
 * [2026-11-18] HARNESS SCOPE FIX (follow-up to #3673, which split the inline
 * empty-bubble path into _sdMaybeAutoRetryEmpty(_liveBubbleFn, _finalText, data)
 * + _sdConsumeRetryBudget() + _sdFireEmptyRetry()). This guard went red on main
 * for three reasons, ALL of them harness-scope bugs and NONE of them product
 * bugs:
 *   1. it executed only the bare `if (!_finalText && ...)` block, so
 *      `_liveBubbleFn` — a real PARAMETER, bound by the production call site
 *      `_sdMaybeAutoRetryEmpty(_liveBubble, _finalText, data)` — looked like an
 *      undeclared free variable;
 *   2. that block now delegates to _sdConsumeRetryBudget/_sdFireEmptyRetry, and
 *      the old fixed injection list had no idea they existed;
 *   3. the "no bare `_lastMsg` before declaration" scan counted the PARAMETER
 *      declarations `function _sdConsumeRetryBudget(_lastMsg)` as uses.
 * The guard now extracts the real owning function PLUS its transitive module
 * helpers and calls it with the same argument shapes production uses, so scope
 * is resolved the same way the runtime resolves it. It is STRONGER than before:
 * it also asserts the dead-bubble path was actually entered (ret === true), so a
 * harness that silently falls through can no longer pass, and the `_lastMsg`
 * scan is now scoped to the declaring function instead of the whole file.
 */

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const FILE = path.resolve(__dirname, "../../renderer/js/index-inline-stream-done.js");

/** Brace-match from `startIdx`; returns the index of the line that closes it. */
function matchBrace(lines, startIdx) {
  let depth = 0;
  let seen = false;
  for (let i = startIdx; i < lines.length; i++) {
    const stripped = lines[i]
      .replace(/\/\/.*$/, "")
      .replace(/\/\*.*?\*\//g, "")
      .replace(/"([^"\\]|\\.)*"/g, '""')
      .replace(/'([^'\\]|\\.)*'/g, "''")
      .replace(/`([^`\\]|\\.)*`/g, "``");
    for (const ch of stripped) {
      if (ch === "{") {
        depth++;
        seen = true;
      } else if (ch === "}") {
        depth--;
        if (seen && depth === 0) return i;
      }
    }
  }
  return -1;
}

/** Extract a top-level `function NAME(...) { ... }` verbatim from the real file. */
function extractFunction(lines, name) {
  const re = new RegExp(`^(?:async\\s+)?function\\s+${name}\\s*\\(`);
  const start = lines.findIndex((l) => re.test(l));
  if (start < 0) return null;
  const end = matchBrace(lines, start);
  if (end < 0) return null;
  return { source: lines.slice(start, end + 1).join("\n"), start, end };
}

/** Nearest top-level function whose body contains `idx`. */
function enclosingFunction(lines, idx) {
  for (let i = idx; i >= 0; i--) {
    const m = lines[i].match(/^(?:async\s+)?function\s+([\w$]+)\s*\(([^)]*)\)/);
    if (!m) continue;
    const end = matchBrace(lines, i);
    if (end >= idx) return { name: m[1], start: i, end, params: m[2] };
  }
  return null;
}

/**
 * Pull the owning function of the empty/dead-bubble block plus every `_sd*`
 * helper it calls, transitively — nothing is re-typed by hand.
 */
function buildHarness(src) {
  const lines = src.split("\n");
  const blockLine = lines.findIndex((l) => l.includes("if (!_finalText &&"));
  expect(blockLine, "empty/dead-bubble block not found in stream-done renderer").toBeGreaterThan(-1);

  const owner = enclosingFunction(lines, blockLine);
  expect(owner, "could not find the function that owns the empty/dead-bubble block").toBeTruthy();

  const found = new Map();
  const add = (name) => {
    const got = extractFunction(lines, name);
    if (!got) return false;
    found.set(name, got.source);
    return true;
  };
  add(owner.name);
  for (let pass = 0; pass < 5; pass++) {
    let added = false;
    const joined = [...found.values()].join("\n");
    for (const m of joined.matchAll(/\b(_sd[A-Za-z0-9_]+)\s*\(/g)) {
      if (found.has(m[1])) continue;
      if (add(m[1])) added = true;
    }
    if (!added) break;
  }
  return { entry: owner.name, source: [...found.values()].join("\n\n"), helpers: [...found.keys()] };
}

function runBlock(harness) {
  const calls = { removed: 0, hidTyping: 0, resend: 0, warned: [] };
  const mkEl = (tag) => ({
    tag,
    value: "",
    querySelector: () => null,
    closest: () => null,
    remove() {
      calls.removed++;
    },
  });
  const bubble = mkEl("div");
  const input = mkEl("input");
  const document = {
    querySelector: (sel) => (sel.includes("assistant:last-child") ? bubble : null),
    getElementById: (id) => (id === "message-input" ? input : null),
  };
  const window = {};
  const console = { warn: (...a) => calls.warned.push(a.join(" ")) };
  const showToast = () => {};
  const hideTypingIndicator = () => calls.hidTyping++;
  const log = () => {};
  const sendMessage = () => calls.resend++;
  const _liveBubble = (el) => el; // exactly what the production call site passes as arg 1
  const _sdWarnedKeys = new Set();

  const body = `${harness.source}\nreturn ${harness.entry}(_liveBubble, "", { error: "stream" });`;
  const fn = new Function(
    "document",
    "window",
    "console",
    "showToast",
    "hideTypingIndicator",
    "log",
    "sendMessage",
    "_liveBubble",
    "_sdWarnedKeys",
    "_lastUserMessageText",
    body,
  );
  const ret = fn(
    document,
    window,
    console,
    showToast,
    hideTypingIndicator,
    log,
    sendMessage,
    _liveBubble,
    _sdWarnedKeys,
    "hello",
  );
  return { calls, window, ret };
}

describe("W281 renderer empty-bubble auto-retry", () => {
  it("executes the dead-bubble path without a ReferenceError and reaches the retry", () => {
    const harness = buildHarness(fs.readFileSync(FILE, "utf8"));
    let outcome;
    try {
      outcome = runBlock(harness);
    } catch (e) {
      throw new Error(
        `${harness.entry} (helpers: ${harness.helpers.join(", ")}) threw ${e.name}: ${e.message} — an undeclared identifier in the empty-response path kills the retry silently`,
      );
    }
    expect(outcome.ret, "the empty/dead-bubble path must actually be entered").toBe(true);
    expect(outcome.calls.removed, "dead bubble should be removed").toBe(1);
    expect(outcome.calls.hidTyping, "typing indicator should be hidden").toBe(1);
    expect(outcome.calls.resend, "the retry must actually re-send (this is what was lost)").toBe(1);
    expect(outcome.window._yoyAutoRetriedTexts.has("hello"), "dedup key must be registered").toBe(true);
  });

  it("passes the live-bubble resolver at the REAL call site (harness-injected args are not evidence)", () => {
    const src = fs.readFileSync(FILE, "utf8");
    const lines = src.split("\n");

    // The harness above injects `_liveBubble` as an argument, so it CANNOT fail
    // on a production that stopped passing it — a no-arg call site would bind
    // undefined and the empty-retry would silently never fire. Only a check on
    // the real call site closes that hole. Nothing re-typed by hand.
    const calls = [...src.matchAll(/\b_sdMaybeAutoRetryEmpty\s*\(([^)]*)\)/g)].filter(
      (m) => !/^\s*(?:async\s+)?function\b/.test(lines[src.slice(0, m.index).split("\n").length - 1]),
    );
    expect(calls.length, "the production call site(s) of _sdMaybeAutoRetryEmpty").toBeGreaterThan(0);

    let bound = 0;
    for (const m of calls) {
      const firstArg = m[1].split(",")[0].trim();
      if (firstArg === "_liveBubble") bound++;
    }
    expect(bound, "every real call site must pass the live-bubble resolver `_liveBubble` as arg 1").toBe(calls.length);
  });

  it("has no bare `_lastMsg` reference before its own declaration in the same scope", () => {
    const src = fs.readFileSync(FILE, "utf8");
    const lines = src.split("\n");

    const declIdx = lines.findIndex((l) => /^\s*(?:const|let|var)\s+_lastMsg\b/.test(l));
    expect(declIdx, "`_lastMsg` declaration not found in stream-done renderer").toBeGreaterThan(-1);

    const host = enclosingFunction(lines, declIdx);
    expect(host, "could not locate the function that declares `_lastMsg`").toBeTruthy();

    // A parameter of the declaring function is itself a declaration, not a use.
    if (/\b_lastMsg\b/.test(host.params)) return;

    const earlierUse = lines.slice(host.start, declIdx).findIndex((l) => /\b_lastMsg\b/.test(l) && !/^\s*\/\//.test(l));
    expect(earlierUse, "`_lastMsg` used before it is declared (the W281 bug)").toBe(-1);
  });
});
