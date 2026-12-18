/**
 * W197 — sw-convergence decision function.
 *
 * These tests pin the DISCIPLINE, not the network. The browser half is measured
 * separately on the real origin (see evidence/W197/W197-REPORT.md); what must
 * never regress is the rule that a blank channel is never a pass, and that a
 * verdict is never upgraded because the caller passed a flag.
 */
const { evaluateConvergence, norm, renderReport } = require("../../../scripts/chat-link-rig/sw-convergence.js");

const ALL_SAME = {
  pageBuild: "326590cb41",
  swBuild: "326590cb41",
  stateBuild: "326590cb41",
  regQuery: "326590cb41",
};

describe("W197 sw-convergence — norm()", () => {
  test("T1 accepts a bare hex build id", () => {
    expect(norm("326590cb41")).toBe("326590cb41");
  });

  test("T2 rejects empty / null / non-hex / sentences", () => {
    expect(norm("")).toBeNull();
    expect(norm(null)).toBeNull();
    expect(norm(undefined)).toBeNull();
    expect(norm("not-a-build")).toBeNull();
    expect(norm("<html>53KB of index.html</html>")).toBeNull();
    expect(norm("ABC123")).toBeNull(); // uppercase is a different id space, never silently lowercased
  });

  test("T3 trims surrounding whitespace instead of failing on it", () => {
    expect(norm("  326590cb41\n")).toBe("326590cb41");
  });
});

describe("W197 sw-convergence — CONVERGED", () => {
  test("T4 all four channels equal → CONVERGED / exit 0", () => {
    const r = evaluateConvergence(ALL_SAME, { registered: true });
    expect(r.verdict).toBe("CONVERGED");
    expect(r.exitCode).toBe(0);
    expect(r.mismatches).toEqual([]);
    expect(r.missing).toEqual([]);
    expect(r.id).toBe("326590cb41");
  });

  test("T5 no registered SW but four agreeing ids is still measured on the ids", () => {
    const r = evaluateConvergence(ALL_SAME, { registered: true });
    expect(r.exitCode).toBe(0);
  });
});

describe("W197 sw-convergence — DIVERGENT", () => {
  test("T6 the live defect shape: shell/state/query agree, sw.js differs → DIVERGENT / exit 1", () => {
    const r = evaluateConvergence(
      {
        pageBuild: "326590cb41",
        swBuild: "960f8c63ae",
        stateBuild: "960f8c63ae",
        regQuery: "326590cb41",
      },
      { registered: true },
    );
    expect(r.verdict).toBe("DIVERGENT");
    expect(r.exitCode).toBe(1);
    // majority is the shell id (2 vs 2 tie broken by insertion order of ORDER)
    expect(r.mismatches.length).toBeGreaterThan(0);
    expect(r.mismatches.join(" ")).toMatch(
      /swBuild=960f8c63ae|stateBuild=960f8c63ae|regQuery=326590cb41|pageBuild=326590cb41/,
    );
  });

  test('T7 a single divergent channel is enough — no "3 of 4 is fine" allowance', () => {
    const r = evaluateConvergence({ ...ALL_SAME, stateBuild: "deadbeef01" }, { registered: true });
    expect(r.verdict).toBe("DIVERGENT");
    expect(r.exitCode).toBe(1);
  });

  test("T8 every channel different is DIVERGENT, not an error", () => {
    const r = evaluateConvergence(
      { pageBuild: "aaaaaaaaaa", swBuild: "bbbbbbbbbb", stateBuild: "cccccccccc", regQuery: "dddddddddd" },
      { registered: true },
    );
    expect(r.verdict).toBe("DIVERGENT");
    expect(r.exitCode).toBe(1);
  });

  test("T9 divergent note names the consequence, not just the diff", () => {
    const r = evaluateConvergence(
      { pageBuild: "aaaaaaaaaa", swBuild: "bbbbbbbbbb", stateBuild: "bbbbbbbbbb", regQuery: "aaaaaaaaaa" },
      { registered: true },
    );
    expect(r.note).toMatch(/can never settle/);
  });
});

describe("W197 sw-convergence — UNMEASURABLE (blank is never a pass)", () => {
  test("T10 missing channel → UNMEASURABLE / exit 2 even when the rest agree", () => {
    const r = evaluateConvergence({ ...ALL_SAME, stateBuild: null }, { registered: true });
    expect(r.verdict).toBe("UNMEASURABLE");
    expect(r.exitCode).toBe(2);
    expect(r.missing).toEqual(["stateBuild"]);
    expect(r.note).toMatch(/never a pass/);
  });

  test("T11 nothing measurable at all → UNMEASURABLE, not CONVERGED-by-vacuity", () => {
    const r = evaluateConvergence({}, { registered: true });
    expect(r.verdict).toBe("UNMEASURABLE");
    expect(r.exitCode).toBe(2);
    expect(r.missing).toEqual(["pageBuild", "swBuild", "stateBuild", "regQuery"]);
  });

  test("T12 no service worker registered → UNMEASURABLE with its own named reason", () => {
    const r = evaluateConvergence({}, { registered: false });
    expect(r.verdict).toBe("UNMEASURABLE");
    expect(r.exitCode).toBe(2);
    expect(r.note).toMatch(/no service worker registered/);
  });

  test("T13 HTML served where an id was expected is UNMEASURABLE, not a mismatch", () => {
    // Mirrors the measured SPA-fallback trap: /buildid.txt used to return 53KB of
    // index.html with HTTP 200. That is "could not measure", never "differs".
    const r = evaluateConvergence({ ...ALL_SAME, regQuery: "<html>not an id</html>" }, { registered: true });
    expect(r.verdict).toBe("UNMEASURABLE");
    expect(r.missing).toEqual(["regQuery"]);
  });
});

describe("W197 sw-convergence — report rendering", () => {
  test("T14 renderReport always prints all four channels and the verdict line", () => {
    const r = evaluateConvergence(
      { pageBuild: "326590cb41", swBuild: "960f8c63ae", stateBuild: "960f8c63ae", regQuery: "326590cb41" },
      { registered: true },
    );
    const out = renderReport(r, { url: "https://chat.yoyai.io/", at: "2026-10-27T06:00:00.000Z" });
    expect(out).toMatch(/pageBuild\s+326590cb41/);
    expect(out).toMatch(/swBuild\s+960f8c63ae/);
    expect(out).toMatch(/VERDICT: DIVERGENT\s+exit=1/);
    expect(out).toMatch(/MISMATCH:/);
  });

  test('T15 renderReport shows "(not measurable)" rather than an empty column', () => {
    const r = evaluateConvergence({ pageBuild: "326590cb41" }, { registered: true });
    const out = renderReport(r, { url: "x" });
    expect(out).toMatch(/swBuild\s+\(not measurable\)/);
    expect(out).toMatch(/VERDICT: UNMEASURABLE/);
  });
});
