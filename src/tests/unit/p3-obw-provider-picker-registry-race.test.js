/**
 * p3-obw-provider-picker-registry-race.test.js
 *
 * FOUND BY A KEYLESS FIRST-RUN E2E (Charles, 2026-12-07, UAT inst-charles-e2e-b3 @ main a086729b3):
 *   On a fresh install with NO key the onboarding wizard's provider dropdown held only
 *   "Select your provider…" — minutes after launch — while the API tab's list (#new-key-provider)
 *   already had all 32 providers. A first-time user could not choose a provider, so could not enter
 *   a key. And with an empty key field the "Test key" button was disabled with a blank status box:
 *   a greyed-out button on the product's first screen with no reason.
 *
 * CAUSE: obwPopulateProvSelect() ran ONCE when Step 4 opened. The API-tab list is filled from the
 * registry asynchronously, so on first run it was still empty at that moment; the curated fallback
 * never fired because the placeholder already occupied one slot (`options.length === 0` was false).
 *
 * CONTRACT PINNED HERE
 *   1. registry not ready → the curated six are offered AT ONCE (never a dead end) and the registry
 *      keeps being polled
 *   2. when the registry arrives → the picker is rebuilt to the registry's set, in its order
 *      (Boss 2026-11-22: mirror the API tab), and a deliberate earlier choice is kept
 *   3. once mirrored, later polls are no-ops
 *   4. an empty key field explains the disabled button instead of showing a blank box
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

const WIZ = path.resolve(__dirname, "../../renderer/js/onboarding-wizard.js");
const src = fs.readFileSync(WIZ, "utf8");

/** Extract one top-level function (brace-matched, string/comment aware). */
function fnSource(name) {
  const start = src.indexOf("function " + name + "(");
  expect(start).toBeGreaterThan(-1);
  let i = src.indexOf("{", start);
  let depth = 0;
  let mode = null;
  for (; i < src.length; i++) {
    const c = src[i];
    const n = src[i + 1];
    if (mode === "//") {
      if (c === "\n") mode = null;
      continue;
    }
    if (mode === "/*") {
      if (c === "*" && n === "/") {
        mode = null;
        i++;
      }
      continue;
    }
    if (mode === "'" || mode === '"' || mode === "`") {
      if (c === "\\") {
        i++;
        continue;
      }
      if (c === mode) mode = null;
      continue;
    }
    if (c === "/" && n === "/") {
      mode = "//";
      i++;
      continue;
    }
    if (c === "/" && n === "*") {
      mode = "/*";
      i++;
      continue;
    }
    if (c === "'" || c === '"' || c === "`") {
      mode = c;
      continue;
    }
    if (c === "{") depth++;
    else if (c === "}") {
      depth--;
      if (depth === 0) return src.slice(start, i + 1);
    }
  }
  throw new Error("unbalanced " + name);
}

/** The wizard's REAL state block (P2 single owner). The harness runs this in the vm so it
    drives the same state object the app does — no hand-mirrored loose globals to drift. */
function stateBlockSource() {
  const start = src.indexOf("var _obwState = {");
  expect(start).toBeGreaterThan(-1);
  // [P2 Phase 3, 2026-12-23] the legacy window._obw* accessor IIFE — the "})();" terminator this
  // slice used to cut at — is gone. The state block now ends where the provider tutorial data starts.
  const end = src.indexOf("var OBW_PROV = {", start);
  expect(end).toBeGreaterThan(start);
  return src.slice(start, end);
}

function makeSelect(initial = []) {
  return {
    options: [{ value: "", textContent: "Select your provider…" }, ...initial],
    value: "",
    _attrs: {},
    appendChild(o) {
      this.options.push(o);
    },
    remove(i) {
      this.options.splice(i, 1);
    },
    setAttribute(k, v) {
      this._attrs[k] = v;
    },
    getAttribute(k) {
      return this._attrs[k] === undefined ? null : this._attrs[k];
    },
  };
}

function harness({ registryOptions = [], obwProv = null } = {}) {
  const sel = makeSelect();
  const reg = makeSelect(registryOptions);
  const scheduled = [];
  const ctx = {
    document: {
      getElementById: (id) => (id === "obw-prov-sel" ? sel : id === "new-key-provider" ? reg : null),
      createElement: () => ({ value: "", textContent: "" }),
    },
    setTimeout: (fn, ms) => {
      scheduled.push({ fn, ms });
    },
    OBW_ORDER: ["openai", "anthropic", "google"],
    OBW_PROV: {
      openai: { e: "🟢", n: "OpenAI (GPT)" },
      anthropic: { e: "🟠", n: "Anthropic (Claude)" },
      google: { e: "🔵", n: "Google (Gemini)" },
    },
  };
  vm.createContext(ctx);
  vm.runInContext(stateBlockSource(), ctx); // P2: the real single state owner
  ctx._obwState.prov = obwProv;
  vm.runInContext(fnSource("obwPopulateProvSelect") + "\n" + fnSource("obwFillProvOptions"), ctx);
  return { ctx, sel, reg, scheduled };
}

describe("first-run wizard: the provider picker must never be a dead end", () => {
  it("1. registry not ready → curated six at once, and a poll is scheduled", () => {
    const h = harness();
    h.ctx.obwPopulateProvSelect();
    const vals = h.sel.options.slice(1).map((o) => o.value);
    expect(vals).toEqual(["openai", "anthropic", "google"]); // never placeholder-only
    expect(h.scheduled.length).toBe(1);
    expect(h.scheduled[0].ms).toBe(500);
    expect(h.ctx._obwState.provRegPolls).toBe(1);
    expect(h.sel.getAttribute("data-obw-registry")).toBeNull(); // curated is a stop-gap, not "mirrored"
  });

  it("2. registry arrives → rebuilt to the registry's set, in order, deliberate choice kept", () => {
    const h = harness({ obwProv: "openai" });
    h.ctx.obwPopulateProvSelect(); // curated first
    h.reg.options.push(
      { value: "mistral", textContent: "Mistral — Le Chat" },
      { value: "openai", textContent: "OpenAI (GPT) — All-rounder" },
      { value: "deepseek", textContent: "DeepSeek — Coding" },
    );
    h.ctx.obwPopulateProvSelect(); // poll fires, registry is here now
    const vals = h.sel.options.slice(1).map((o) => o.value);
    expect(vals).toEqual(["mistral", "openai", "deepseek"]); // the registry's order, not the curated one
    expect(h.sel.options[2].textContent).toContain("OpenAI (GPT)"); // curated name wins when known
    expect(h.sel.options[1].textContent).toContain("Mistral"); // unknown-to-OBW_PROV providers still listed by label
    expect(h.sel.getAttribute("data-obw-registry")).toBe("1");
    expect(h.sel.value).toBe("openai"); // a deliberate earlier choice survives the rebuild
  });

  it("3. once mirrored, later polls are no-ops (no duplicate rebuild)", () => {
    const h = harness({ registryOptions: [{ value: "openai", textContent: "OpenAI (GPT)" }] });
    h.ctx.obwPopulateProvSelect();
    const n = h.sel.options.length;
    h.reg.options.push({ value: "groq", textContent: "Groq" });
    h.ctx.obwPopulateProvSelect();
    expect(h.sel.options.length).toBe(n);
    expect(h.sel.options.slice(1).map((o) => o.value)).toEqual(["openai"]);
  });

  it("4. an empty key field explains the disabled Test button — never a blank box", () => {
    const fn = fnSource("obwKeyChanged");
    expect(fn).toContain("Paste your API key first");
    expect(fn).toContain("Keep going");
    // the old silent branch must be gone
    expect(fn).not.toMatch(/!key && !_obwProv\)\s*\{\s*box\.className = "obw-test-result";\s*box\.textContent = "";/);
    // the existing precondition messages stay (obwTestKey still explains each one)
    const test = fnSource("obwTestKey");
    expect(test).toContain("❌ Paste your API key first.");
    expect(test).toContain("Choose which provider this key belongs to");
  });

  it("5. a provider's raw JSON error body is shown as a sentence, never as JSON (Gemini on a keyless instance)", () => {
    const ctx = {};
    vm.createContext(ctx);
    vm.runInContext(fnSource("obwHumanizeKeyError"), ctx);
    const raw =
      '{\n  "error": {\n    "code": 400,\n    "message": "API key not valid. Please pass a valid API key.",\n    "status": "INVALID_ARGUMENT"\n  }\n}';
    expect(ctx.obwHumanizeKeyError(raw)).toBe(
      "API key not valid. Please pass a valid API key. — double-check it and try again.",
    );
    expect(ctx.obwHumanizeKeyError("The key didn't pass the live test — double-check it and try again.")).toBe(
      "The key didn't pass the live test — double-check it and try again.",
    ); // human text untouched
    expect(ctx.obwHumanizeKeyError('{"message":"Incorrect API key provided"}')).toBe(
      "Incorrect API key provided — double-check it and try again.",
    );
    expect(ctx.obwHumanizeKeyError("{not json")).toMatch(/rejected this key/);
    expect(ctx.obwHumanizeKeyError("")).toMatch(/didn't pass the live test/);
    // and the test path uses it
    expect(fnSource("obwTestKey")).toContain("obwHumanizeKeyError(msg)");
  });
});
