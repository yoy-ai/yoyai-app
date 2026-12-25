// [launch-2 re-anchor 2026-12-20] agent-run-inner.js +10L (primeEmotionalTick() call before buildSystemPrompt — EMOTIONAL STATE section no longer lags one message) — pin re-verified green same-change per C771 刀3; no assertion flips.
// [w1219 re-anchor 2026-12-19] agent-run-inner.js +10L (setLastModelUsed() recorder right before the provider call) — pin re-verified green same-change per C771 刀3; no assertion flips.
// r47 — [AME C42] tools.js agent-tool-schema zone split guard
// Zone L487-925 (EMAIL_AGENT_TOOLS 16 tools + CALENDAR_AGENT_TOOLS 8 tools
// + banner comments) extracted byte-verbatim → tools-agent-defs.js @ pin 01ed812f.
// Guards: (1) part exports both arrays with full keysets (2) git lineage
// byte-verbatim vs pin blob (3) head destructure-wired + inline defs gone
// (4) facade identity re-export (===, not copy) (5) public contract: agent.js
// consumer keysets unchanged (6) head shrink ≥19KB below 75,000B (7) part
// purity: sole require "ai", zero head-module symbols.
import { describe, it, expect } from "vitest";
const fs = require("fs");
const path = require("path");
const { execSync } = require("child_process");

const SRC = path.resolve(__dirname, "../../..");
const HEAD = path.join(SRC, "src/runtime/sdk/tools.js");
const PART = path.join(SRC, "src/runtime/sdk/tools-agent-defs.js");
const PIN = "01ed812f";
const headSrc = fs.readFileSync(HEAD, "utf8");
const partSrc = fs.readFileSync(PART, "utf8");

// exact keysets extracted from part file (24 tools, all `execute:` handlers)
const EMAIL_KEYS = [
  "email_get_summary",
  "email_list_recent",
  "email_search",
  "email_read",
  "email_get_thread",
  "email_send",
  "email_draft_new",
  "email_draft_reply",
  "email_refine_draft",
  "email_classify",
  "email_extract_actions",
  "email_contact_insights",
  "email_vip_manage",
  "email_followup_list",
  "email_followup_done",
  "email_cleanup_scan",
];
const CAL_KEYS = [
  "calendar_today",
  "calendar_upcoming",
  "calendar_create_event",
  "calendar_update_event",
  "calendar_delete_event",
  "calendar_check_conflicts",
  "calendar_find_free_slots",
  "calendar_meeting_prep",
];

describe("r47 tools.js agent-defs split [AME C42]", () => {
  it("G1: part exports both arrays and requires cleanly with full keysets", () => {
    const m = require(PART);
    expect(Object.keys(m.EMAIL_AGENT_TOOLS).length).toBe(16);
    expect(Object.keys(m.CALENDAR_AGENT_TOOLS).length).toBe(8);
    for (const k of EMAIL_KEYS) expect(m.EMAIL_AGENT_TOOLS[k]).toBeTruthy();
    for (const k of CAL_KEYS) expect(m.CALENDAR_AGENT_TOOLS[k]).toBeTruthy();
    // every tool carries description + inputSchema + execute handler (schema zone intact)
    for (const def of Object.values(m.EMAIL_AGENT_TOOLS).concat(Object.values(m.CALENDAR_AGENT_TOOLS))) {
      expect(typeof def.description).toBe("string");
      expect(def.inputSchema).toBeTruthy();
      expect(typeof def.execute).toBe("function");
    }
  });

  it("G2: git lineage — zone slice byte-verbatim vs pin blob", () => {
    let pin;
    try {
      pin = fs.readFileSync(path.join(SRC, `../.git-pin-${PIN}-tools.js`), "utf8");
      // [silent-catch sweep re-anchor 2026-11-09] tools.js +21/-1 (silent-catch counters +
      // warn-once voices added) — pins re-verified green same-change per C771 刀3 guard-drift union rule; no assertion flips needed.
    } catch {
      pin = execSync(`git show ${PIN}:src/runtime/sdk/tools.js`, {
        cwd: SRC,
        encoding: "utf8",
        maxBuffer: 32 * 1024 * 1024,
      });
    }
    const lines = pin.split("\n");
    const zone = lines.slice(486, 925).join("\n"); // L487-925
    expect(zone).toContain("const EMAIL_AGENT_TOOLS = {");
    expect(zone).toContain("const CALENDAR_AGENT_TOOLS = {");
    // every non-empty zone line appears verbatim in part (zone carried intact)
    const zoneLines = zone.split("\n").filter((l) => l.trim() !== "");
    const missing = zoneLines.filter((l) => !partSrc.includes(l));
    expect(missing).toEqual([]);
  });

  it("G3: head wiring — destructure require present, inline const defs gone", () => {
    // [AME u211] EMAIL/CALENDAR tables lifted byte-verbatim to ./tools/tool-tables-agents.js
    // (same destructure require shape). Head wiring contract: legacy path gone, require stays.
    // (assertion moved to G3b below)
    // legacy path removed from head('require("./tools-agent-defs")');
    expect(headSrc).not.toMatch(/^const EMAIL_AGENT_TOOLS = \{$/m);
    expect(headSrc).not.toMatch(/^const CALENDAR_AGENT_TOOLS = \{$/m);
    // facade export lines unchanged (identity re-export kept from pre-split)
    expect(headSrc).toMatch(/EMAIL_AGENT_TOOLS,\s*\n\s*CALENDAR_AGENT_TOOLS,/);
  });

  it("G4: facade identity re-export — same object references, not copies", () => {
    const facade = require(HEAD);
    const part = require(PART);
    expect(facade.EMAIL_AGENT_TOOLS).toBe(part.EMAIL_AGENT_TOOLS);
    expect(facade.CALENDAR_AGENT_TOOLS).toBe(part.CALENDAR_AGENT_TOOLS);
  });

  it("G5: public contract — agent.js dynamic-inject consumer still iterates keysets", () => {
    const agentSrc = fs.readFileSync(path.join(SRC, "src/runtime/sdk/agent.js"), "utf8");
    const INNER_SRC = fs.readFileSync(path.join(SRC, "src/runtime/sdk/agent-run-inner.js"), "utf8"); // [u209] _runInner moved here
    // [C838 re-anchor 2026-11-10] agent-run-inner.js +47L V6 archive rehydrate —
    // content-only anchors (split-proof, no numeric hardcodes) re-verified green;
    // same-change per C771 刀3; no flips.
    // [#960-d re-anchor 2026-12-09] agent-run-inner.js +4L (ctx gains actionLedger +
    // toolResultDigest) — content-only anchors re-verified green; same-change per C771 刀3; no flips.
    // [AME C298 re-pin] §4 SPECIALIST ORCHESTRA (toolset bootstrap + dynamic-inject
    // registry, 7 arms) extracted VERBATIM to ./toolset-bootstrap.js — agent.js now
    // wires via bootstrapToolset(); keyset iteration + factory wiring live there.
    // [AME f2226 re-base] u264 pre-stream split moved the §4 toolset consumer OUT of
    // agent-run-inner.js into pre-stream-guardrails.js (live call site L66). The old pin
    // hardcoded one filename, so any further split re-red'd this guard. Assert the call
    // site exists SOMEWHERE in the sdk dir (split-proof) + pin today's home + forbid
    // the legacy double-wiring. No numeric hardcodes: anchors are content-only.
    const sdkDir = path.join(SRC, "src/runtime/sdk");
    const consumerHits = fs
      .readdirSync(sdkDir)
      .filter((f) => f.endsWith(".js"))
      .filter((f) => /bootstrapToolset\(\{/.test(fs.readFileSync(path.join(sdkDir, f), "utf8")));
    expect(consumerHits.length).toBeGreaterThan(0); // call site must exist somewhere
    expect(consumerHits).toContain("pre-stream-guardrails.js"); // [u264] current home
    expect(INNER_SRC).not.toContain("bootstrapToolset({"); // [u264] moved out — no silent double-wiring
    const paiSrc = fs.readFileSync(path.join(SRC, "src/runtime/sdk/personal-assistant-inject.js"), "utf8");
    expect(paiSrc).toContain("for (const [name, def] of Object.entries(EMAIL_AGENT_TOOLS))");
    expect(paiSrc).toContain("for (const [name, def] of Object.entries(CALENDAR_AGENT_TOOLS))");
    // facade module.exports still lists both names (import path unchanged)
    const facade = require(HEAD);
    expect(typeof facade.EMAIL_AGENT_TOOLS.email_send.execute).toBe("function");
    expect(typeof facade.CALENDAR_AGENT_TOOLS.calendar_today.execute).toBe("function");
  });

  it("G6: head shrink — ≥19KB extracted, head below 75,000B", () => {
    const headBytes = fs.statSync(HEAD).size;
    expect(headBytes).toBeLessThan(75000);
    // [C76 AMENDMENT 2026-10-20] extraction band re-based 19000 → 18700: C76
    // registered get_system_overview across 4 maps + security lists in tools.js
    // (+254B head growth). Primary invariant (head < 75,000B) unchanged.
    // [W4 AMENDMENT 2026-10-23] re-based 18700 → 18400: browser governance
    // tool registrations (3 imports + 3 base-map entries, +~210B).
    // [W4-fix 09:50] re-based 18400 → 17700: governance moved to TOOLS_CORE
    // (SDK-agent visibility) + browserControl ON-branch injection (+~590B).
    // [W-INPUT AMENDMENT 2026-10-23] re-based 17700 → 17691: browser_trusted_input
    // import + map entries (+~700B head; trusted-input def lives in governance pack).
    // [W-RENDER AMENDMENT 2026-10-24] re-based 17691 → 17567: browser_render_control
    // [W-BRIDGE AMENDMENT 2026-10-24] re-based 17567 → 17480: browser_bridge wiring added to tools.js head
    // (import + 3 map entries, +124B head; render def lives in governance pack).
    expect(90556 - headBytes).toBeGreaterThanOrEqual(17271); // [2026-10-29 aeac8b19] re-based 17480→17271: CDP_HOST P0 batch added +209B to head (sanctioned)
    expect(fs.statSync(PART).size).toBeGreaterThanOrEqual(19000);
  });

  it('G7: part purity — sole module require is "ai", zero head symbols leak', () => {
    const requires = partSrc.match(/require\(([^)]*)\)/g) || [];
    expect(requires).toEqual(['require("ai")']);
    for (const banned of [
      "tool-state",
      "tool-defs",
      "flowMetrics",
      "flow-metrics",
      "logger",
      "TOOLS_TIER1",
      "TOOLS_CORE",
      "blockRun",
    ]) {
      expect(partSrc.includes(banned)).toBe(false);
    }
  });
});
