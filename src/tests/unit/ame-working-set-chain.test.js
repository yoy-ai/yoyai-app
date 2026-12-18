// AME working-set compiler — dependency safety + packing density.
//
// [AME-WSC-2] pins two things the ledger-facing compiler must never trade away:
//   1) SAFETY  — a unit is eligible only when its deps are DONE on the ledger.
//      "Packed in the same batch" does not count; a batch is what CAN be worked
//      on, not a promise that earlier units finish first.
//   2) DENSITY — a unit that does not fit must not end the scan. Units arrive in
//      readiness order, not size order, so a small unit behind a fat one still
//      fits. The old `break` threw the rest of the window away.
const { WorkingSetCompiler } = require("../../runtime/ame/working-set-compiler.js");

function compiler(window = 128000) {
  return new WorkingSetCompiler({
    registry: { resolve: () => ({ window, confidence: "test" }) },
    fixedOverhead: 0,
    safetyMargin: 0,
  });
}

describe("AME working-set compiler — dependency safety", () => {
  it("does not pack a chain follower whose dep is only pending in this batch", () => {
    const mission = {
      objective: "chain",
      units: [
        { id: "a", title: "step a", status: "pending" },
        { id: "b", title: "step b", status: "pending", dependsOn: ["a"] },
        { id: "c", title: "step c", status: "pending", dependsOn: ["b"] },
      ],
    };
    const out = compiler().compile(mission, { modelId: "" });
    expect(out.unitIds).toEqual(["a"]);
  });

  it("packs a chain follower once its dep is DONE on the ledger", () => {
    const mission = {
      objective: "done dep",
      units: [
        { id: "a", title: "step a", status: "done" },
        { id: "b", title: "step b", status: "pending", dependsOn: ["a"] },
      ],
    };
    const out = compiler().compile(mission, { modelId: "" });
    expect(out.unitIds).toEqual(["b"]);
  });

  it("never packs a unit whose dependency is blocked", () => {
    const mission = {
      objective: "blocked dep",
      units: [
        { id: "a", title: "step a", status: "blocked" },
        { id: "b", title: "step b", status: "pending", dependsOn: ["a"] },
        { id: "c", title: "independent", status: "pending" },
      ],
    };
    const out = compiler().compile(mission, { modelId: "" });
    expect(out.unitIds).toContain("c");
    expect(out.unitIds).not.toContain("b");
  });

  it("reports no runnable units when every unit is blocked", () => {
    const mission = {
      objective: "all blocked",
      units: [{ id: "a", title: "step a", status: "blocked" }],
    };
    const out = compiler().compile(mission, { modelId: "" });
    expect(out.unitIds).toEqual([]);
    expect(out.reason).toBe("no runnable units");
  });
});

describe("AME working-set compiler — packing density", () => {
  // Numbers are exact by construction (see _unitCost = 120 + title + 400):
  //   window 2000, fixedOverhead 0, safetyMargin 0, objective "" (+40) => budget 1960
  //   u1 title 3600 chars => 900 tok => cost 1420  (used 1420, 540 left)
  //   u2 title  400 chars => 100 tok => cost  620  (does not fit -> must be SKIPPED)
  //   u3 title    0 chars =>   0 tok => cost  520  (fits in the 540 left)
  const mission = {
    objective: "",
    units: [
      { id: "u1", title: "x".repeat(3600), status: "pending" },
      { id: "u2", title: "y".repeat(400), status: "pending" },
      { id: "u3", title: "", status: "pending" },
    ],
  };

  it("keeps scanning after a unit that does not fit", () => {
    const out = compiler(2000).compile(mission, { modelId: "" });
    expect(out.unitIds).toEqual(["u1", "u3"]);
  });

  it("still takes one oversized unit alone so the session makes progress", () => {
    const out = compiler(600).compile(
      { objective: "", units: [{ id: "big", title: "z".repeat(8000), status: "pending" }] },
      { modelId: "" },
    );
    expect(out.unitIds).toEqual(["big"]);
    expect(out.overflow).toBe(true);
  });
});
