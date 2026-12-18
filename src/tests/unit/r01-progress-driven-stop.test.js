const { IterationState } = require("../../runtime/autoloop/iteration-state");

describe("R01-F011 — progress-driven stop replaces hard total-duration cap", () => {
  const MIN = 60 * 1000;

  test("a long but productive task is NOT stopped by the advisory time budget alone", () => {
    const s = new IterationState({ mode: "auto-test" });
    // Simulate: elapsed far past the advisory budget, but recent real progress.
    s.startedAt = Date.now() - 60 * MIN; // an hour in
    s.lastProgressAt = Date.now() - 10 * 1000; // progress 10s ago
    expect(s.shouldStop()).toEqual({ stop: false });
  });

  test("a genuine dead wait is ended by the no-progress budget", () => {
    const s = new IterationState({ mode: "auto-test" });
    s.lastProgressAt = Date.now() - (s.noProgressBudgetMs + 1000);
    const r = s.shouldStop();
    expect(r.stop).toBe(true);
    expect(r.reason).toBe("no-progress");
  });

  test("findings, changes and explicit touch reset the no-progress clock", () => {
    const s = new IterationState({ mode: "auto-test" });
    s.lastProgressAt = Date.now() - (s.noProgressBudgetMs + 1000);
    expect(s.shouldStop().reason).toBe("no-progress");

    s.startIteration();
    s.addFinding({ severity: "P1", description: "x" });
    expect(s.shouldStop()).toEqual({ stop: false });

    s.lastProgressAt = Date.now() - (s.noProgressBudgetMs + 1000);
    s.addChange({ file: "a.js", type: "fix", description: "y" });
    expect(s.shouldStop()).toEqual({ stop: false });

    s.lastProgressAt = Date.now() - (s.noProgressBudgetMs + 1000);
    s.touchProgress();
    expect(s.shouldStop()).toEqual({ stop: false });
  });

  test("a non-error completed iteration counts as progress; error iterations do not", () => {
    const ok = new IterationState({ mode: "auto-test" });
    ok.lastProgressAt = Date.now() - (ok.noProgressBudgetMs + 1000);
    ok.startIteration();
    ok.endIteration("clean", {});
    expect(ok.shouldStop()).toEqual({ stop: false });

    const bad = new IterationState({ mode: "auto-test" });
    bad.lastProgressAt = Date.now() - (bad.noProgressBudgetMs + 1000);
    bad.startIteration();
    bad.endIteration("error");
    expect(bad.shouldStop().reason).toBe("no-progress");
  });

  test("convergence, abort and max-iterations still stop first", () => {
    const conv = new IterationState({ mode: "auto-test" });
    conv.converged = true;
    expect(conv.shouldStop().reason).toBe("converged");

    const ab = new IterationState({ mode: "auto-test" });
    ab.abort();
    expect(ab.shouldStop().reason).toBe("aborted");

    const maxi = new IterationState({ mode: "auto-test", maxIterations: 1 });
    maxi.startIteration();
    maxi.endIteration("clean", {});
    expect(maxi.shouldStop().reason).toBe("max-iterations");
  });

  test("progress clock survives serialization round-trip", () => {
    const s = new IterationState({ mode: "deep-work" });
    s.startIteration();
    s.addFinding({ severity: "P2", description: "z" });
    const restored = IterationState.fromJSON(JSON.parse(JSON.stringify(s)));
    expect(restored.noProgressBudgetMs).toBe(s.noProgressBudgetMs);
    expect(Math.abs(restored.lastProgressAt - s.lastProgressAt)).toBeLessThan(50);
  });
});
