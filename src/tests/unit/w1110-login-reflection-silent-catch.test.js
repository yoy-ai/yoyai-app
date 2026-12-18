import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { execFileSync } from "node:child_process";

// W1110 pin: login-inline + loop-engine/reflection silent-catch sentinels (8 findings -> 0)
// Lane: fix/login-reflection-silent-catch-w1110 (AME heartbeat 07:12)
// B1/B2 re-anchored 2026-11-15 after sanctioned login-inline single-owner commit 5bebd8a0b
// ("single owner for navigate-after-auth, bounded log on silent status-probe catch"):
//   - B1 population 5 -> 3: the two timed-out navigateAfter form guards (login/register
//     timeouts) were folded INTO the shared navigateAfter timer arm, whose catch now
//     carries the same sentinel. Same guard count still surfaces; only the copy count moved.
//   - B2: the status-probe swallow now carries a bounded console.warn instead of a
//     declare-intent comment (bounded-log transform, instrumentation-only).
const REPO = resolve(__dirname, "..", "..", ".."); // src/tests/unit -> repo root
const LOGIN = readFileSync(resolve(REPO, "src/renderer/login-inline.js"), "utf8");
const REFL = readFileSync(resolve(REPO, "src/runtime/loop-engine/reflection.js"), "utf8");

describe("W1110 login + reflection silent-catch sentinels", () => {
  it("B1: login outer form-guard catches (login/register/forgot) declare surfaced intent", () => {
    expect(LOGIN).toMatch(
      /best-effort — outer form guard; error surfaced to user via showMessage; non-fatal; safe to ignore/,
    );
    // All same-pattern outer guards carry the sentinel. 3 at call sites (login + register
    // + forgot) — the 2 timed-out navigateAfter guards live inside the shared timer arm's
    // catch since 5bebd8a0b, so the phrase count moved 5 -> 3 without any guard losing
    // surfacing. Proven: count at sweep commit 55dbee965 was 5 (git-greppable).
    expect(
      (
        LOGIN.match(
          /best-effort — outer form guard; error surfaced to user via showMessage; non-fatal; safe to ignore/g,
        ) || []
      ).length,
    ).toBe(3);
  });

  it("B2: login initial status-probe catch carries bounded pre-auth intent log", () => {
    // Re-anchored 2026-11-15: the declare-intent comment became a bounded console.warn
    // (bounded-log debt transform). The guard's teeth are preserved: the probe catch must
    // still WARN with the pre-auth rationale, not swallow.
    expect(LOGIN).toMatch(/console\.warn\(\s*"\[Login\] initial status probe failed \(pre-auth or IPC not ready\):"/);
    expect(LOGIN).toMatch(/\/\/ Bounded single-line log: pre-auth renderers legitimately fail this/);
  });

  it("B3: reflection local + shared pattern-load catches declare degrade intent", () => {
    expect(REFL).toMatch(
      /best-effort — local pattern load failed; degrade to empty list; prompt omits local lessons; non-fatal; safe to ignore/,
    );
    expect(REFL).toMatch(
      /best-effort — shared hub load failed; degrade to empty list; prompt omits cross-agent lessons; non-fatal; safe to ignore/,
    );
  });

  it("B4: reflection learning-event bridge + hub-publish catches declare optional/best-effort intent", () => {
    expect(REFL).toMatch(
      /best-effort — learning-event bridge absent; reflection works without event emission; optional; non-fatal; safe to ignore/,
    );
    expect(REFL).toMatch(
      /best-effort — hub publish failed; local pattern file already saved atomically; non-fatal; safe to ignore/,
    );
  });

  it("A1: real auditor subprocess reports zero findings in both files", () => {
    let out = "";
    try {
      out = execFileSync("node", ["scripts/audit-silent-catch.cjs"], {
        cwd: REPO,
        timeout: 120000,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      });
    } catch (err) {
      out = String(err.stdout || "");
    }
    const hits = out
      .split("\n")
      .filter((l) => /login-inline|loop-engine\/reflection/.test(l) && /^\s+(EMPTY|SILENT)/.test(l));
    expect(hits).toEqual([]);
  }, 150000);
});
