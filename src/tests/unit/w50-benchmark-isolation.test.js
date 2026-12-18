import { readFileSync as _sdkRead } from "node:fs";
/**
 * [W50-FIX 2026-10-18] Benchmark isolation contracts
 *
 * Root cause of the GAIA "repeat the same answer" + 0-second answers:
 *  1. relay HISTORY RESTORE re-fed the previous run's Q&A into this.history on boot
 *     (same 20 tasks every run → agent "recognised" tasks, answered from stale memory)
 *  2. semantic LESSON search was not gated by the qaBenchmark flag (second channel)
 *  3. eval instance ran with desktopAutomation/screenCapture/inputControl disabled →
 *     benchmark measured a hand-tied YOY, not full capability
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// [P3-197+u264 2026-11-04] Pin union: the u264 seam split lifted the run body out
// of agent.js / agent-run-inner.js into run-inner-*.js, stream-*.js and friends.
// Pins must read the whole pipeline or they fail on code that merely moved.
const _sdkNames = [
  "agent.js",
  "agent-run-inner.js",
  "run-inner-catch-cascade.js",
  "run-inner-catch-tail.js",
  "run-inner-exhausted-error.js",
  "run-inner-post-response.js",
  "run-inner-prepare-step.js",
  "run-inner-provider-reset-task-card.js",
  "run-inner-request-preamble.js",
  "run-inner-stop-when.js",
  "run-inner-stream-success.js",
  "stream-delta-consume.js",
  "stream-timers-consume.js",
  "stream-leak-guard.js",
  "recall-orchestrator.js",
  "token-accounting.js",
  "lesson-search.js",
  "memory-recall.js",
  "completion-gate.js",
  "abort-gate.js",
  "turn-resume.js",
  "task-card-gate.js",
  "progress-watchdog.js",
  "dci-mem-block.js",
  "system-prompt-assembly.js",
  "secret-masking.js",
  "stream-error-normalizer.js",
  "output-limit-truncation.js",
];
// _sdkRead comes from the explicit node:fs import at the top of this file
const sdkUnion = () =>
  _sdkNames
    .map((f) => {
      try {
        return _sdkRead(new URL("../../runtime/sdk/" + f, import.meta.url), "utf8");
      } catch {
        return "";
      }
    })
    .join("\n");

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "../../..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

describe("W50 benchmark isolation", () => {
  const relay = read("src/chatroom/relay.js");
  const relayCore = read("src/chatroom/relay-core-wiring.js"); // AME C88 re-base: HISTORY RESTORE band migrated to part (d17/C86 precedent)
  // [P3-197 2026-11-02] agent.js owns the run body again (u209 split reverted by the
  // PR #1056 lineage; agent-run-inner.js is an orphan no module requires). The old
  // union read counted its stale copy of `const _qaBench` too, so A3 saw 2 on main.
  // [C602 fix] #992 revived the split - read the union so _qaBench resolves.
  const agent = sdkUnion();
  const lessonSearch = read("src/runtime/sdk/lesson-search.js"); // [AME C284] gate literal moved to module
  const launcher = read("ops/hq-ops/start-eval.sh");

  it("R1: relay HISTORY RESTORE honours YOY_NO_HISTORY_RESTORE / YOY_BENCHMARK_MODE", () => {
    expect(relayCore).toContain("YOY_NO_HISTORY_RESTORE");
    expect(relayCore).toContain("YOY_BENCHMARK_MODE");
    // the restore channel list must be forced empty in benchmark mode
    expect(relayCore).toMatch(/_channels\s*=\s*_noRestore\s*\?\s*\[\]\s*:\s*\["desktop",\s*"telegram"\]/);
  });

  it("R2: eval launcher exports both isolation env gates", () => {
    expect(launcher).toMatch(/YOY_NO_HISTORY_RESTORE=1/);
    expect(launcher).toMatch(/YOY_BENCHMARK_MODE=1/);
    expect(launcher).toContain("yoy-eval.config.json");
  });

  it("A1: lesson-search gate is closed in benchmark mode", () => {
    // [AME C284] gate literal + W50 comment extracted verbatim to lesson-search.js
    expect(lessonSearch).toMatch(/!\s*_qaBench/);
    expect(lessonSearch).toContain("benchmark isolation part 2");
    expect(agent).toContain("_qaBench, _stageT"); // flag still threaded from agent.js
  });

  it("A2: _qaBench is declared at function scope (before the memory-search if)", () => {
    const lines = agent.split("\n");
    const decl = lines.findIndex((l) => /^\s{2,4}const _qaBench =/.test(l));
    expect(decl).toBeGreaterThan(-1);
    // 4-space indent == function body, not nested inside a 6-space block
    expect(lines[decl]).not.toMatch(/^\s{6,}const _qaBench/);
    // [AME C284] literal gate moved to lesson-search.js/memory-recall.js; agent.js
    // threads the flag into both extracted call-sites after the decl.
    const firstUse = lines.findIndex((l) => l.includes("_qaBench, _stageT"));
    expect(firstUse).toBeGreaterThan(decl);
  });

  it("A3: no duplicate const _qaBench declaration (redeclaration would be a SyntaxError)", () => {
    const count = (agent.match(/const _qaBench\s*=/g) || []).length;
    expect(count).toBe(1);
  });
});
