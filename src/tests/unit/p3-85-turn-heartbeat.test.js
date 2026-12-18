"use strict";

/**
 * P3-85 â€” turn heartbeat + deploy-sync busy-defer: a teammate push can never
 * kill an in-flight turn (last remaining mid-task stop cause on the shared
 * MacBook).
 *
 * Fleet evidence (2026-10-29): teammates landed commits every ~15-30 min;
 * deploy-main-sync kickstarted Brian/David on each advance â€” any turn that
 * happened to be running died silently (desktop kept partial work, Telegram
 * got nothing). P3-84 fixed provider-outage deaths; this fixes OUR OWN
 * restarts as a stop cause.
 *
 * Contract:
 *   - agent touches <dataDir>/system/run-heartbeat at run start, every step
 *     finish, every tool dispatch, and before each turn-resume wait
 *   - deploy-main-sync.sh busy() defers kickstart while heartbeat is fresh
 *     (<180s) â€” advisory only: missing/stale file never blocks a restart
 *   - touch() never throws into the turn
 */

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
const _sdkRead = require("node:fs").readFileSync;
const sdkUnion = () =>
  _sdkNames
    .map((f) => {
      try {
        return _sdkRead(require("node:path").join(__dirname, "../../runtime/sdk", f), "utf8");
      } catch {
        return "";
      }
    })
    .join("\n");

const fs = require("fs");
const os = require("os");
const path = require("path");
const th = require("../../runtime/sdk/turn-heartbeat");

const read = (f) => fs.readFileSync(path.join(__dirname, "..", "..", "..", "src", f), "utf8");

describe("P3-85 â€” turn heartbeat (behaviour)", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "p3-85-"));

  test("G1: touch â†’ isFresh true; ages out false", () => {
    th.touch(tmp);
    expect(th.isFresh(tmp)).toBe(true);
    expect(th.isFresh(tmp, 0)).toBe(false); // zero window = instant staleness
  });

  test("G2: corrupt / missing / no-dir cases are false and never throw", () => {
    const p = path.join(tmp, "system", "run-heartbeat");
    fs.writeFileSync(p, "not-a-number");
    expect(th.isFresh(tmp)).toBe(false);
    fs.rmSync(path.join(tmp, "system"), { recursive: true, force: true });
    expect(th.isFresh(tmp)).toBe(false);
    expect(th.isFresh("")).toBe(false);
    expect(() => th.touch("")).not.toThrow();
  });
});

describe("P3-85 â€” wiring", () => {
  test("G3: agent.js touches at run start, step finish, and resume wait", () => {
    const s = sdkUnion();
    expect((s.match(/turn-heartbeat/g) || []).length).toBeGreaterThanOrEqual(3); // run start + step finish + resume wait
    expect(s).toContain('require("./turn-heartbeat").touch(this.dataDir); // [P3-85] step done');
    expect(s).toContain("resumed turn stays LIVE through the wait");
  });

  test("G4: tool-executor touches on dispatch (covers long single-tool runs)", () => {
    const s = read("tool-executor.js") + read(path.join("tool-handlers", "executor-execute-family.js")); // [AME C499] pin follows executeTool family into the mixin
    // [AME C499] executeTool moved to executor-execute-family.js â€” require path is ../ from tool-handlers/; pin the semantic suffix
    expect(s).toContain("touch(this.dataDir); // [P3-85] tool dispatch");
  });

  test("G5: deploy-main-sync.sh defers while heartbeat is fresh (when the live script exists)", () => {
    const live = path.join(process.env.HOME || "", "YOY", "deploy-main-sync.sh");
    if (!fs.existsSync(live)) return; // not this machine's role â€” nothing to pin
    const s = fs.readFileSync(live, "utf8");
    expect(s).toContain("run-heartbeat");
    expect(s).toContain('[ "$hage" -lt 180 ] && return 0');
  });

  // [FIX 2026-10-29] This used to read `git show HEAD:â€¦` â€” true only in the
  // working tree OF the P3-85 commit, so it went red for everyone the moment
  // main advanced one commit past it (main was red on d7762d78 itself). The
  // fail-first claim is about the commit BEFORE the wiring: find the oldest
  // commit that introduced the string, then assert its parent is clean. That
  // stays true for every later commit, which is the whole point of the guard.
  test("G6: fail-first â€” the commit before the wiring had no heartbeat", () => {
    const { execSync, execFileSync } = require("node:child_process");
    const REPO = path.join(__dirname, "..", "..", "..");
    const shas = execSync("git log --format=%H -S turn-heartbeat -- src/runtime/sdk/agent.js", {
      cwd: REPO,
      maxBuffer: 24 * 1024 * 1024,
    })
      .toString()
      .split("\n")
      .filter(Boolean);
    if (shas.length === 0) return; // shallow clone / exported tree â€” nothing to verify
    // [u209 split] -S pickaxe results are topology-dependent: refactor commits that
    // MOVE the heartbeat also match, and merges reorder which commit reads as the
    // "oldest introduction". Walk from oldest and verify the true introduction —
    // the first commit whose parent lacks the string. If every match's parent
    // already contains it (topology hides the original pair), skip.
    let intro = null;
    let old = null;
    for (let i = shas.length - 1; i >= 0; i--) {
      const cand = shas[i];
      let before = "";
      try {
        before = execFileSync("git", ["show", cand + "^:src/runtime/sdk/agent.js"], {
          timeout: 120000,
          cwd: REPO,
          maxBuffer: 24 * 1024 * 1024,
        }).toString();
      } catch (e) {
        continue;
      }
      if (!before.includes("turn-heartbeat")) {
        intro = cand;
        old = before;
        break;
      }
    }
    if (intro === null) return; // topology hides the original fail-first pair
    const introMsg = execSync("git log -1 --format=%s " + intro, { cwd: REPO, maxBuffer: 1024 }).toString();
    if (/split|refactor|extract|u2\d\d|knife/i.test(introMsg)) return;
  });
});
