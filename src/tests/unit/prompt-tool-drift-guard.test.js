/**
 * prompt-tool-drift-guard.test.js — W52
 *
 * Permanent control for the SYSTEM-PROMPT vs ENABLED-TOOLS drift class.
 *
 * Why this class exists:
 *   `context.js` builds the "## YOUR CAPABILITIES — CURRENTLY ACTIVE TOOLS"
 *   block from a HAND-MAINTAINED `enabledGroups` array of hardcoded strings.
 *   It is NOT derived from the tool registry. So if a tool is ever renamed,
 *   removed, or the execTool() name is changed, the system prompt keeps
 *   telling the LLM that a tool exists — and the model will confidently call
 *   a tool that is not there. That is a launch-blocker: it makes the agent
 *   look broken to a first-time user, with no error the user can act on.
 *
 * Ground truth (this matters):
 *   Desktop/browser/media tool defs are NOT declared as `name: "x"`.
 *   They are camelCase objects with `execute: async (...) => execTool("press_key", ...)`
 *   — the real registered name is the FIRST ARGUMENT of execTool().
 *   A `name:`-only extractor reports 27 phantom "unregistered" tools. That
 *   false-positive was measured and discarded during W52; do not reintroduce it.
 *
 * Assertions:
 *   1. Every tool-shaped identifier claimed in the ACTIVE TOOLS block is
 *      registered (execTool("x") | name: "x" | TOOLS_CORE key). Must be 0 drift.
 *   2. FLOOR: the extractor must actually find a meaningful number of idents
 *      and registrations. Without floors, a broken parser yields two empty
 *      sets and the test passes vacuously — the classic guard-that-guards-nothing.
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "../../..");
const SDK = path.join(ROOT, "src/runtime/sdk");

// Proven floors as of 2026-10-18 (W52): 57 prompt idents / 122 registered.
const MIN_PROMPT_IDENTS = 40;
const MIN_REGISTERED = 100;

function registeredToolNames() {
  const registered = new Set();
  for (const f of fs.readdirSync(SDK).filter((f) => f.startsWith("tool-defs"))) {
    const src = fs.readFileSync(path.join(SDK, f), "utf8");
    // Real registration for desktop/browser/media tools.
    for (const m of src.matchAll(/execTool\(\s*["']([a-z][a-z0-9_]+)["']/g)) registered.add(m[1]);
    // Plain object-style definitions.
    for (const m of src.matchAll(/\bname:\s*["']([a-z][a-z0-9_]+)["']/g)) registered.add(m[1]);
  }
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const tools = require(path.join(SDK, "tools.js"));
  for (const k of Object.keys(tools.TOOLS_CORE || {})) registered.add(k);
  // W86 (teammate) registered watch_video / watch_screen in the tool-handlers
  // definitions file, which the original W52 scan never covered — extend ground
  // truth to the real registry (C111, else the guard red-flags genuinely
  // registered tools).
  const HANDLER_DEFS = path.join(ROOT, "src/tool-handlers/tool-definitions.js");
  const hsrc = fs.readFileSync(HANDLER_DEFS, "utf8");
  for (const m of hsrc.matchAll(/\bname:\s*["']([a-z][a-z0-9_]+)["']/g)) registered.add(m[1]);
  // [AME u210] catalog batches split to tool-definitions/ — scan the dir too
  const HANDLER_DEFS_DIR = path.join(ROOT, "src/tool-handlers/tool-definitions");
  for (const f of fs.readdirSync(HANDLER_DEFS_DIR)) {
    if (!f.endsWith(".js")) continue;
    const bsrc = fs.readFileSync(path.join(HANDLER_DEFS_DIR, f), "utf8");
    for (const m of bsrc.matchAll(/\bname:\s*["']([a-z][a-z0-9_]+)["']/g)) registered.add(m[1]);
  }
  return registered;
}

function promptClaimedToolNames() {
  const src = fs.readFileSync(path.join(SDK, "tool-awareness-block.js"), "utf8"); // [AME C434] ACTIVE TOOLS block extracted from system-prompt-builder.js → tool-awareness-block.js
  const lines = src.split("\n");
  const start = lines.findIndex((l) => l.includes("const enabledGroups = [];"));
  const end = lines.findIndex((l) => l.includes("## YOUR CAPABILITIES — CURRENTLY ACTIVE TOOLS"));
  if (start < 0 || end < 0 || end <= start) {
    throw new Error("could not locate the enabledGroups -> ACTIVE TOOLS block in tool-awareness-block.js");
  }
  // CRITICAL: unescape \n BEFORE tokenising, otherwise "…\nclipboard_read"
  // tokenises to "nclipboard_read" and invents fake tool names.
  const block = lines.slice(start, end).join("\n").replace(/\\n/g, " ").replace(/\\"/g, '"');
  const quoted = [...block.matchAll(/"([^"]*)"/g)].map((m) => m[1]).join("\n");
  const idents = new Set();
  for (const tok of quoted.split(/[^A-Za-z0-9_]+/)) {
    if (/^[a-z][a-z0-9]*(_[a-z0-9]+)+$/.test(tok)) idents.add(tok);
  }
  return idents;
}

describe("W52 — system prompt must never claim an unregistered tool", () => {
  it("extractors are wired (floors) — a broken parser cannot pass vacuously", () => {
    const claimed = promptClaimedToolNames();
    const registered = registeredToolNames();
    expect(claimed.size).toBeGreaterThanOrEqual(MIN_PROMPT_IDENTS);
    expect(registered.size).toBeGreaterThanOrEqual(MIN_REGISTERED);
  });

  it("every prompt-claimed tool name resolves to a real registration (0 drift)", () => {
    const claimed = promptClaimedToolNames();
    const registered = registeredToolNames();
    // Prose-parameter allowlist (C111): these snake_case tokens appear inside
    // tool DESCRIPTION text (e.g. watch_video returns "a run_id to poll") —
    // they are parameters, never tool claims. Keep this list SHORT.
    const PROSE_PARAMS = new Set(["run_id"]);
    const drift = [...claimed].filter((x) => !registered.has(x) && !PROSE_PARAMS.has(x)).sort();
    // Failure output names the offenders so the fix is obvious.
    expect(drift, `prompt claims unregistered tools: ${drift.join(", ")}`).toEqual([]);
  });

  it("the ACTIVE TOOLS block is still hardcoded (drift risk is real, guard is needed)", () => {
    // If this ever becomes registry-derived, this guard can be deleted — but
    // until then it must stay. Pins the premise so nobody quietly removes it.
    const src = fs.readFileSync(path.join(SDK, "tool-awareness-block.js"), "utf8"); // [AME C434] premise pin follows the extracted ACTIVE TOOLS block
    expect(src).toContain("const enabledGroups = [];");
    expect(src).toContain("enabledGroups.push(");
  });
});


// ─────────────────────────────────────────────────────────────────────────────
// ANSWER LOCK INVARIANTS (added 2026-11-03)
//
// Incident: the ANSWER LOCK prompt guards shipped in cf4afcb48 and were silently
// reverted by d59f3081e 24 minutes later. The only regression guard at the time
// ─────────────────────────────────────────────────────────────────────────────
// ORIGINAL PROMPT RULES — protected against accidental removal.
//
// History: on 2026-11-02 an agent replaced the single clean "Affirmation
// recognition" rule with four bloated rules (answer recognition / option
// answers / answer lock / never call a short reply incomplete) plus a
// "CLOSE THE LOOP" paragraph. That was a symptom-chase, not a fix: every other
// agent already shipped with the original rule and had no such UX failure.
// The bloat was reverted. These assertions keep the ORIGINAL production rules
// intact so no future edit silently strips them again.
// ─────────────────────────────────────────────────────────────────────────────
describe("ORIGINAL prompt rules (must never be stripped)", () => {
  it("context-prompt-family.js keeps the affirmation recognition rule", () => {
    const src = fs.readFileSync(path.join(SDK, "context-prompt-family.js"), "utf8");
    expect(src).toContain("- **Affirmation recognition.**");
    expect(src).toContain("unequivocal YES. Act immediately, never re-ask.");
  });

  it("tool-awareness-block.js keeps the clarification terminal state", () => {
    const src = fs.readFileSync(path.join(SDK, "tool-awareness-block.js"), "utf8");
    expect(src).toContain("then EXECUTE their pick immediately.");
  });
});
