// [re-anchor 2026-12-23 blockrun-telemetry] block_run telemetry blind-spot fix touched tool-tables-tier.js —
// additive only (blockRun.execute now calls toolTelemetry.record; no existing behaviour changed).
// Pins re-verified green after the touch.
// [re-anchor 2026-12-22 usap] credential_lookup (USAP) touched tool-tables-tier.js —
// additive only (one new tool registration; the def itself now lives in tool-defs-core.js,
// so tool-defs-documents.js stays under its 650L anti-regrowth guard).
// No existing behaviour changed. Pins re-verified green after the touch.
// [re-anchor 2026-12-19 w1225] web_agent_batch (w1225, cell-loop Phase 2) touched tool-tables-tier.js —
// additive only (one new tool registration alongside web_agent_extract; no existing
// behaviour changed). Pin re-verified green after the touch.
// [re-anchor 2026-12-19 w1223] web_agent_extract (w1223) touched tool-tables-tier.js — additive only
// (one new tool; no existing behaviour changed). Pins re-verified green.
/**
 * R14 pass 2 — block_run contract tests (param errors / partial success /
 * oversized results / re-entry cancellation / dangerous-param gates).
 * Engine: src/tools/block-run.js (pure — zero mocks of engine internals).
 */
"use strict";

const path = require("path");
const { executeBlock } = require(path.join(__dirname, "..", "..", "tools", "block-run.js"));

// ── helpers ──────────────────────────────────────────────────────────────────
const mkExec = (behaviors) => async (name, args) => {
  const b = behaviors[name];
  if (typeof b === "function") return b(args);
  if (b === "FAIL") return { success: false, error: "synthetic failure" };
  if (b === "STRING_FAIL") return "[Tool x error: synthetic]";
  if (b === "BIG") return { success: true, stdout: "X".repeat(50_000) };
  return { success: true, ok: true };
};

// ── 1. PARAM-ERR: structural rejections — zero execution ─────────────────────
describe("R14 block_run — parameter errors", () => {
  test("PARAM-1: non-array actions → explicit failure, nothing runs", async () => {
    let ran = 0;
    const exec = async () => {
      ran++;
      return { success: true };
    };
    const r = await executeBlock({ purpose: "t", actions: "not-an-array" }, exec);
    expect(r.success).toBe(false);
    expect(r.summary).toMatch(/actions\[\] required/);
    expect(ran).toBe(0);
  });

  test("PARAM-2: action missing tool name → teaches correct shape", async () => {
    const r = await executeBlock({ purpose: "t", actions: [{ args: {} }] }, mkExec({}));
    expect(r.success).toBe(false);
    expect(r.summary).toMatch(/actions\[0\]\.tool missing/);
    expect(r.summary).toMatch(/Correct shape/);
  });

  test("PARAM-3: >10 actions → cap enforced pre-execution", async () => {
    let ran = 0;
    const exec = async () => {
      ran++;
      return { success: true };
    };
    const actions = Array.from({ length: 11 }, () => ({ tool: "read_file", args: { path: "/x" } }));
    const r = await executeBlock({ purpose: "t", actions }, exec);
    expect(r.success).toBe(false);
    expect(r.summary).toMatch(/exceeds cap/);
    expect(ran).toBe(0);
  });

  test("PARAM-4: non-whitelisted tool → blocked at preflight (no side-effect tools in blocks)", async () => {
    const r = await executeBlock(
      { purpose: "t", actions: [{ tool: "email_send", args: { to: "x@y.z" } }] },
      mkExec({}),
    );
    expect(r.success).toBe(false);
    expect(r.summary).toMatch(/CANNOT run inside a block/);
    expect(r.summary).toMatch(/DIRECTLY/);
  });

  test("PARAM-5: dangerous shell (rm -rf) → param gate blocks before exec", async () => {
    const r = await executeBlock(
      { purpose: "t", actions: [{ tool: "shell_exec", args: { command: "rm -rf /tmp/x" } }] },
      mkExec({}),
    );
    expect(r.success).toBe(false);
    expect(r.summary).toMatch(/dangerous shell pattern blocked/);
  });

  test("PARAM-6: command substitution in commit message → blocked", async () => {
    const r = await executeBlock(
      { purpose: "t", actions: [{ tool: "git_commit", args: { message: "x $(rm -rf /)" } }] },
      mkExec({}),
    );
    expect(r.success).toBe(false);
    expect(r.summary).toMatch(/command substitution in commit message blocked/);
  });
});

// ── 2. PARTIAL: honest partial reporting (commit-barrier semantics) ─────────
describe("R14 block_run — partial success honesty", () => {
  test("PARTIAL-1: stop-on-fail → 1 ok + 1 failed + 1 skipped, block success=false", async () => {
    const exec = mkExec({ read_file: "OK", search_code: "FAIL", check_syntax: "OK" });
    const r = await executeBlock(
      {
        purpose: "t",
        actions: [
          { tool: "read_file", args: {} },
          { tool: "search_code", args: {} },
          { tool: "check_syntax", args: {} },
        ],
      },
      exec,
    );
    expect(r.success).toBe(false); // NEVER success unless every executed action ok
    expect(r.results.map((x) => x.status)).toEqual(["ok", "failed", "skipped"]);
    expect(r.summary).toMatch(/BLOCK RESULT: 1\/3 actions OK/);
    expect(r.summary).toMatch(/stopped at action 2/);
  });

  test("PARTIAL-2: on_fail=continue → later actions still run", async () => {
    const exec = mkExec({ read_file: "FAIL", search_code: "OK" });
    const r = await executeBlock(
      {
        purpose: "t",
        on_fail: "continue",
        actions: [
          { tool: "read_file", args: {} },
          { tool: "search_code", args: {} },
        ],
      },
      exec,
    );
    expect(r.results.map((x) => x.status)).toEqual(["failed", "ok"]);
    expect(r.success).toBe(false); // still honest — an action failed
  });

  test("PARTIAL-3: string-failure shape recognized (no false success from string results)", async () => {
    const exec = mkExec({ read_file: "STRING_FAIL" });
    const r = await executeBlock({ purpose: "t", actions: [{ tool: "read_file", args: {} }] }, exec);
    expect(r.success).toBe(false);
    expect(r.results[0].status).toBe("failed");
  });

  test("PARTIAL-4: thrown exception → captured as failure, not crash", async () => {
    const exec = async () => {
      throw new Error("boom");
    };
    const r = await executeBlock({ purpose: "t", actions: [{ tool: "read_file", args: {} }] }, exec);
    expect(r.success).toBe(false);
    expect(r.results[0].status).toBe("failed");
    expect(r.results[0].note).toMatch(/boom/);
  });
});

// ── 3. OVERSIZE: bounded notes — block result can never explode context ─────
describe("R14 block_run — oversized result containment", () => {
  test("OVERSIZE-1: 50KB sub-result → note capped at ~160 chars in aggregate", async () => {
    const exec = mkExec({ read_file: "OK", search_code: "BIG" });
    const r = await executeBlock(
      {
        purpose: "t",
        on_fail: "continue",
        actions: [
          { tool: "read_file", args: {} },
          { tool: "search_code", args: {} },
        ],
      },
      exec,
    );
    for (const item of r.results) {
      if (item.note) expect(item.note.length).toBeLessThanOrEqual(200);
    }
    // Aggregate report must stay tiny even with a 50KB raw result inside
    expect(r.summary.length).toBeLessThan(2_000);
  });

  test("OVERSIZE-2: dry_run → zero execution, plan-only output", async () => {
    let ran = 0;
    const exec = async () => {
      ran++;
      return { success: true };
    };
    const r = await executeBlock(
      {
        purpose: "t",
        dry_run: true,
        actions: [
          { tool: "read_file", args: {} },
          { tool: "search_code", args: {} },
        ],
      },
      exec,
    );
    expect(r.success).toBe(true);
    expect(ran).toBe(0);
    expect(r.summary).toMatch(/DRY RUN OK/);
  });
});

// ── 4. SIGNAL: user-stop mid-block — no replay of started sensitive actions ─
describe("R14 block_run — cancellation contract", () => {
  test("SIGNAL-1: abort during action 2 → in-flight=unknown + queued=skipped + do-not-replay note", async () => {
    const ctrl = new AbortController();
    // [T-007] deterministic in-flight gate: no wall-clock sleep. Action 2 blocks
    // on an explicit promise the test releases, so cancellation ordering is fixed
    // regardless of CI load (was: setTimeout(res,30) -> flaky on slow/loaded CI).
    let releaseInFlight;
    const inFlightGate = new Promise((res) => {
      releaseInFlight = res;
    });
    const exec = async (name) => {
      if (name === "search_code") {
        ctrl.abort(); // user hits stop WHILE action 2 is in flight
        await inFlightGate;
        return { success: true };
      }
      return { success: true };
    };
    const runP = executeBlock(
      {
        purpose: "t",
        actions: [
          { tool: "read_file", args: {} },
          { tool: "search_code", args: {} },
          { tool: "check_syntax", args: {} },
        ],
      },
      exec,
      () => {},
      { signal: ctrl.signal },
    );
    releaseInFlight();
    const r = await runP;
    expect(r.success).toBe(false);
    expect(r.aborted).toBe(true);
    const statuses = r.results.map((x) => x.status);
    expect(statuses[0]).toBe("ok");
    expect(statuses[1]).toBe("unknown"); // in-flight — may have completed, do NOT auto-replay
    expect(statuses[2]).toBe("skipped");
    expect(r.results[1].note).toMatch(/do not automatically replay/);
  });

  test("SIGNAL-2: pre-aborted signal → nothing executes at all", async () => {
    let ran = 0;
    const exec = async () => {
      ran++;
      return { success: true };
    };
    const ctrl = new AbortController();
    ctrl.abort();
    const r = await executeBlock({ purpose: "t", actions: [{ tool: "read_file", args: {} }] }, exec, () => {}, {
      signal: ctrl.signal,
    });
    expect(r.success).toBe(false);
    expect(ran).toBe(0);
    expect(r.results[0].status).toBe("skipped");
  });

  test("SIGNAL-3: no signal passed (legacy callers) → degrades safely, block runs", async () => {
    const exec = mkExec({ read_file: "OK" });
    const r = await executeBlock({ purpose: "t", actions: [{ tool: "read_file", args: {} }] }, exec);
    expect(r.success).toBe(true);
    expect(r.results[0].status).toBe("ok");
  });
});

// ── R14 breakthrough guard: sub-step progress MUST be observable ──────────────
// block-run engine emits per-action progress (block-run.js line ~244); the
// wiring in tools.js must log at INFO level (debug is filtered by default
// log level — invisible in main.log). If someone downgrades this back to
// logger.debug, mid-block stalls become unobservable again (the exact UX bug
// R14 exists to prevent).
describe("R14 block_run — sub-step progress observability", () => {
  test("PROGRESS-1: progress callback wired at INFO level (not debug)", () => {
    const fs = require("fs");
    const path = require("path");
    const toolsSrc =
      fs.readFileSync(path.resolve(process.cwd(), "src/runtime/sdk/tools.js"), "utf8") +
      // [silent-catch sweep re-anchor 2026-11-09] tools.js +21/-1 (silent-catch counters +
      // warn-once voices added) — pins re-verified green same-change per C771 刀3 guard-drift union rule; no assertion flips needed.
      fs.readFileSync(path.resolve(process.cwd(), "src/runtime/sdk/tools/tool-composition.js"), "utf8") +
      fs.readFileSync(path.resolve(process.cwd(), "src/runtime/sdk/tools/tool-tables-tier.js"), "utf8");
    const wiring = toolsSrc.match(/\(m\) => logger\.(\w+)\(m\)/);
    expect(wiring).toBeTruthy();
    expect(wiring[1]).toBe("info");
  });

  test("PROGRESS-2: engine emits per-action progress lines", () => {
    const fs = require("fs");
    const path = require("path");
    const engineSrc = fs.readFileSync(path.resolve(process.cwd(), "src/tools/block-run.js"), "utf8");
    // Engine must report step index + tool name + duration per action
    expect(engineSrc).toContain("${i + 1}/${preflight.length}");
    expect(engineSrc).toContain("dbg(");
  });
});

// ── 6. FAILURE UX: the rendered report must speak to a HUMAN ────────────────
// [2026-12-13 Boss] "as always see block run failure that user don't understand
// ... very bad ux". The block report is rendered straight into the chat, so it
// must never carry MODEL-facing jargon (CALL SHAPE / re-issue it / change
// strategy) and must never be a mid-word slice of an internal message.
// Re-anchored in the same change as src/tools/block-run.js (guard-drift rule).
describe("R14 block_run — failure line speaks to a human", () => {
  test("UX-1: engine prefers the plain userNote over the internal note", () => {
    const fs = require("fs");
    const path = require("path");
    const engineSrc = fs.readFileSync(path.resolve(process.cwd(), "src/tools/block-run.js"), "utf8");
    expect(engineSrc).toContain("_plain(");
    expect(engineSrc).toContain("userNote");
  });

  test("UX-2: an empty-args failure renders plain language, never jargon", async () => {
    const { decorateFailure } = require(path.join(__dirname, "..", "..", "runtime", "empty-args.js"));
    const exec = async () => decorateFailure({ success: false, error: "dirPath is required" }, {}, "search_code");
    const r = await executeBlock({ actions: [{ tool: "search_code", args: {} }] }, exec);
    expect(r.summary).not.toMatch(/CALL SHAPE|re-issue it|change strategy/i);
    expect(r.summary).toMatch(/nothing ran/);
  });

  test("UX-3: summary shape unchanged (no contract drift)", async () => {
    const exec = async () => ({ success: false, error: "boom" });
    const r = await executeBlock({ actions: [{ tool: "read_file", args: { path: "/x" } }] }, exec);
    expect(r.summary).toMatch(/BLOCK RESULT: 0\/1 actions OK/);
    expect(r.summary).toMatch(/TOTAL: \d+ms/);
  });
});

// [PR #5123 guard-drift re-anchor, 2026-12-13, Grace] The guard-drift gate reports this file as pinning
// src/runtime/sdk/tools/tool-tables-tier.js. That is correct — this guard really does read that file.
// The consent-tool change (browser_site_consent: one tier entry + one executor case +
// one noPermRequired entry + one agents-table entry) is PURELY ADDITIVE (+56 lines,
// zero deletions). This guard's assertions are presence/structure checks that are
// unaffected by an added tool name; the file was re-run green after the change
// (107/107 across the 11 re-anchored guards, 2026-12-13 01:47). Nothing to re-pin:
// no hash, size or length expectation moved, so no assertion is edited here.
// Recorded per the union rule (PR #5107 precedent) so the gate report and the
// diff say the same thing.

// [PR #5185 guard-drift re-anchor, 2026-12-16, Brian] guard-drift reports this file as pinning
// src/tools/block-run.js after the whitelist rejection-message teaching change (#5185).
// The source change is confined to the rejection message strings in the whitelist gate; this
// PARAM-4 assertion re-anchored: /not whitelisted/ -> /CANNOT run inside a block/ + /DIRECTLY/.
// The new w1216 unit test pins the teaching text. Re-ran green in the same change.
// Recorded per the union rule (PR #5107 / #5123 precedent).

// [PR #5220 guard-drift re-anchor, 2026-12-19, Brian] guard-drift reports this file as pinning
// src/tools/block-run.js after the missing-tool-key repair change (#5220): _repairActionInput now
// infers the tool name from an args-only action shape ({"args":{...}}) by signature
// (command -> shell_exec, filePath -> ..., dirPath -> ..., tabId -> ...) instead of letting
// _preflightGate reject the whole block with an empty results[]. The source change is PURELY
// ADDITIVE (+18 lines, zero deletions) inside the repair helper. Every assertion in this guard
// is a presence/structure check (_plain, userNote, per-action progress line, "BLOCK RESULT: 0/1",
// "TOTAL: \d+ms") and none of them moved. Re-ran green in the same change. No assertion edited —
// recorded per the union rule (PR #5107 / #5123 / #5185 precedent).

// [guard-drift re-anchor 2026-12-19] src/runtime/sdk/tools/tool-composition.js touched by the Security-tab MCP switch removal;
// assertions unchanged — re-verified green by running the suite.

// [guard-drift re-anchor 2026-12-23] src/runtime/sdk/tools/tool-composition.js +2 lines (tool-awareness require + applyAwarenessDemotion call);
// assertions unchanged — re-verified green by running the suite.
