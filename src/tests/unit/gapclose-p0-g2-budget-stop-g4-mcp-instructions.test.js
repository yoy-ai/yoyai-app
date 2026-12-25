"use strict";
/**
 * GapClose P0 (2026-12-01) — OpenManus/OpenMausBot verified-gap closing pins.
 *
 * G2 — BUDGET_STOPS ≠ ACCOUNT_STOPS (OpenMausBot turn-stop semantics).
 *   classifyError() keeps context-limit inside NON_RETRYABLE_QUOTA — that is
 *   the tier1-verify contract (the SAME payload fails on every key, so
 *   retrying is pointless; ACO trims upstream instead). But the two PARKING
 *   consumers treated that class as an ACCOUNT death:
 *     1) buildCascadeSkipSet() → markEntryTerminal(failedEntry, 15-30min)
 *     2) UniversalFailover → PARK_RULES → quotaCooldowns (30min)
 *   A context-limit blowout is payload-size evidence, never key-health
 *   evidence: the parked key would succeed instantly on a smaller request.
 *   Parking it removes a healthy key from the ring for half an hour.
 *
 * G4 — MCP server instructions (OpenManus app/tool/mcp.py:127-128 seam).
 *   The MCP initialize result carries an `instructions` field (usage
 *   guidance the server author wants in the client's prompt). YOY received
 *   the field and dropped it on the floor on BOTH transports (stdio +
 *   Streamable HTTP). Now: captured (bounded 2000 chars/server), exposed via
 *   getServerInstructions(), and appended to the system prompt on BOTH
 *   build paths (cold + cache-hit) AFTER staticPrefix computation, so a
 *   server connecting mid-session is reflected without cache-key surgery.
 */

const path = require("path");
const fs = require("fs");
const os = require("os");

const AGENT_HELPERS = path.join(__dirname, "../../runtime/sdk/agent-helpers");
const FAILOVER = path.join(__dirname, "../../ai/failover");
const REPO = path.resolve(__dirname, "..", "..", "..");

const { buildCascadeSkipSet, isEntryTerminalDead, clearAllEntryTerminal } = require(AGENT_HELPERS);
const { classifyError, isContextLimitError, ERROR_CLASS, UniversalFailover } = require(FAILOVER);

const ctxLimitErr = () => new Error("context_length_exceeded: maximum context length is 128000 tokens");
const quotaErr = () => new Error("Insufficient balance or no resource package. Please recharge. code 1301");
const KEY = { provider: "zai-coding", model: "glm-5.3", key: "zai-key-TESTp0g2==" };

describe("P0a G2: BUDGET_STOPS never parks a healthy key", () => {
  beforeEach(() => {
    clearAllEntryTerminal();
  });

  it("isContextLimitError: canonical context-limit codes true; quota/null false", () => {
    expect(isContextLimitError(ctxLimitErr())).toBe(true);
    expect(isContextLimitError(new Error("This model's maximum context length is 200000 tokens"))).toBe(true);
    expect(isContextLimitError(new Error("string_above_max_length"))).toBe(true);
    expect(isContextLimitError(quotaErr())).toBe(false);
    expect(isContextLimitError(null)).toBe(false);
  });

  it("tier1 contract unchanged: context-limit still NON_RETRYABLE_QUOTA (class NOT split)", () => {
    expect(classifyError(ctxLimitErr())).toBe(ERROR_CLASS.NON_RETRYABLE_QUOTA);
  });

  it("buildCascadeSkipSet(context-limit): entry skipped for THIS turn but NOT parked", () => {
    const skip = buildCascadeSkipSet({ failedEntry: KEY, error: ctxLimitErr() });
    expect(skip.has(KEY)).toBe(true); // turn-scope skip preserved
    expect(isEntryTerminalDead(KEY)).toBe(false); // ← RED on main: 15-30min park removed a healthy key
  });

  it("guard (no over-fix): real quota death still parks the entry", () => {
    buildCascadeSkipSet({ failedEntry: KEY, error: quotaErr() });
    expect(isEntryTerminalDead(KEY)).toBe(true);
  });

  it("UniversalFailover(context-limit): NO quota cooldown recorded", async () => {
    const uf = new UniversalFailover({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "p0g2-")) });
    const r = await uf.callWithFailover(
      [{ provider: "zai-coding", model: "glm-5.3", key: "zai-key-TESTomb1==", priority: 1 }],
      [],
      {},
      async () => {
        throw ctxLimitErr();
      },
    );
    expect(r.success).toBe(false); // request still fails (deterministic payload) …
    expect(uf.quotaCooldowns.size).toBe(0); // … but no key parked ← RED on main: 30min cooldown
  });

  it("guard (no over-fix): UniversalFailover real quota still parks", async () => {
    const uf = new UniversalFailover({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "p0g2-")) });
    await uf.callWithFailover(
      [{ provider: "zai-coding", model: "glm-5.3", key: "zai-key-TESTomb2==", priority: 1 }],
      [],
      {},
      async () => {
        throw quotaErr();
      },
    );
    expect(uf.quotaCooldowns.size).toBe(1);
  });
});

// [2026-12-10 re-anchor, Hugo — MCP children never killed on quit (ledger A6 dock-tray-quit)]
// guard-drift NOTE: this file pins src/mcp/mcp-manager.js. That file gained stopAll() — the
// quit-path counterpart of stopServer(). The shutdown orchestrator has always guarded its
// MCP branch with `if (mcp && mcp.stopAll)`, but the method never existed, so un-reaped MCP
// children kept the process alive after a native App Menu Quit. Re-anchored per the
// guard-drift union rule: the source-pin assertions below are untouched, no assertion flips.
const MCPMGR_SRC = fs.readFileSync(path.join(REPO, "src/mcp/mcp-manager.js"), "utf8");
const SPB_SRC = fs.readFileSync(path.join(REPO, "src/runtime/sdk/system-prompt-builder.js"), "utf8");

describe("P0b G4: MCP server instructions captured + injected", () => {
  it("capture seam: initResult.instructions → server.instructions on BOTH transports", () => {
    const hits = MCPMGR_SRC.match(/server\.instructions\s*=\s*_boundServerInstructions\(initResult\)/g) || [];
    expect(hits.length).toBeGreaterThanOrEqual(2); // stdio _connectServer + connectHTTP
  });

  it("bounded capture: 2000-char hard cap + visible truncation marker", () => {
    expect(MCPMGR_SRC).toMatch(/SERVER_INSTRUCTIONS_MAX_CHARS\s*=\s*2000/);
    expect(MCPMGR_SRC).toMatch(/instructions truncated/);
  });

  it("exposure: getServerInstructions() getter exists on MCPManager", () => {
    expect(MCPMGR_SRC).toMatch(/getServerInstructions\(\)\s*\{/);
  });

  it("cleanup parity: stopServer clears instructions alongside tools", () => {
    expect(MCPMGR_SRC).toMatch(/server\.instructions\s*=\s*null/);
  });

  it("injection: system-prompt-builder appends MCP guidance on BOTH build paths", () => {
    const calls = SPB_SRC.match(/_appendMcpServerInstructions\(/g) || [];
    expect(calls.length).toBeGreaterThanOrEqual(3); // 1 definition + cold path + cache-hit path
    expect(SPB_SRC).toMatch(/system\s*=\s*_appendMcpServerInstructions\(system\)/);
    expect(SPB_SRC).toMatch(/out\s*=\s*_appendMcpServerInstructions\(out\)/);
  });

  it("injection sits AFTER staticPrefix computation (per-turn, never baked into the cache)", () => {
    const coldCallIdx = SPB_SRC.indexOf("system = _appendMcpServerInstructions(system)");
    const staticIdx = SPB_SRC.indexOf("_sysPromptCache.staticPrefix = _cutAtPerTurnTail(system)");
    expect(staticIdx).toBeGreaterThan(-1);
    expect(coldCallIdx).toBeGreaterThan(staticIdx);
  });
});

// [guard-drift re-anchor 2026-12-19] pinned source touched by the mcp toggle/enable fix;
// no byte/geometry assertion in this file moved — verified by running the suite.

// [guard-drift re-anchor 2026-12-21] pinned source src/runtime/sdk/system-prompt-builder.js touched by the setup-context block wire-in;
// no assertion in this file moved — verified by running the suite.

// [guard-drift re-anchor 2026-12-21] pinned source touched by the cache-split unify
// (_cutAtPerTurnTail now delegates to the shared DYNAMIC_HEADINGS scanner in
// src/ai/prompt-cache-split.js, so the internal static-prefix cut and the provider
// cache split agree on where the byte-stable head ends).
// No byte/geometry assertion in this file moved — verified green by running the suite.
