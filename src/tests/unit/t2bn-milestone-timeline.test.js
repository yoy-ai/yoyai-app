"use strict";

/**
 * T2-BN - layer 2 of the approved three-layer spec: a milestone timeline in the summary card.
 *
 * Spec (Boss 2026-10-23): 簡潔 = card only / 標準 = milestones + card (DEFAULT) / 全透明 = live blocks.
 * Only layer 1 shipped, so a four-phase turn looked identical to a one-phase turn: the user saw counts,
 * never the shape of the work. `buildMilestone` was already producing stepNumber/time/tools/phase - the
 * renderer was the missing piece.
 *
 * Rendered as markdown inside the existing card on purpose: the data was missing, and a string cannot
 * break the chat UI.
 */

const assert = require("assert");
const path = require("path");
const { buildCard, buildMilestone } = require(path.join(__dirname, "../../runtime/sdk/task-summary-card.js"));

function ledgerOf(entries) {
  const m = new Map();
  entries.forEach((e, i) => m.set(`k${i}`, e));
  return { entries: m };
}

const bigLedger = () =>
  ledgerOf([
    { tool: "read_file", argsBrief: "a.js", status: "✅", startTime: 1 },
    { tool: "read_file", argsBrief: "b.js", status: "✅", startTime: 2 },
    { tool: "read_file", argsBrief: "c.js", status: "✅", startTime: 3 },
    { tool: "edit_file", argsBrief: "d.js", status: "✅", startTime: 4 },
    { tool: "run_tests", argsBrief: "x.test.js", status: "✅", startTime: 5 },
    { tool: "shell_exec", argsBrief: "node --check", status: "✅", startTime: 6 },
  ]);

describe("t2bn milestone timeline (layer 2)", () => {
  it("renders a 過程 section when two or more milestones exist", () => {
    const res = buildCard({
      ledger: bigLedger(),
      toolsUsed: ["read_file", "edit_file", "run_tests"],
      elapsedMs: 90000,
      level: "detailed", // [re-pin 2026-11-19] the timeline is the "detailed" response-detail level
      milestones: [
        buildMilestone({ stepNumber: 1, toolsUsed: ["read_file"], tokens: 10 }, 5000),
        buildMilestone({ stepNumber: 2, toolsUsed: ["edit_file"], tokens: 10 }, 20000),
        buildMilestone({ stepNumber: 3, toolsUsed: ["run_tests"], tokens: 10 }, 30000),
      ],
    });
    assert.ok(res, "card must build");
    assert.ok(res.markdown.includes("⏱ 過程"), "must show the timeline header");
    assert.ok(res.markdown.includes("調査"), "read steps labelled 調査");
    assert.ok(res.markdown.includes("修改"), "edit steps labelled 修改");
    // the counts line is layer 1 and must survive the timeline (layer 2 is additive)
    assert.ok(res.markdown.includes("個動作"), "layer 1 counts line stays");
  });

  it("stays silent with fewer than two milestones (one step is not a timeline)", () => {
    const res = buildCard({
      ledger: bigLedger(),
      toolsUsed: ["read_file", "edit_file", "run_tests"],
      level: "detailed",
      milestones: [buildMilestone({ stepNumber: 1, toolsUsed: ["read_file"] }, 1000)],
    });
    assert.ok(res.markdown.includes("個動作"), "the counts line still renders");
    assert.ok(!res.markdown.includes("⏱ 過程"), "must not invent a timeline from one step");
  });

  it("the default (summary) level shows counts but never the timeline", () => {
    const withMilestones = buildCard({
      ledger: bigLedger(),
      toolsUsed: ["read_file", "edit_file", "run_tests"],
      milestones: [
        buildMilestone({ stepNumber: 1, toolsUsed: ["read_file"] }, 1000),
        buildMilestone({ stepNumber: 2, toolsUsed: ["edit_file"] }, 2000),
      ],
    });
    assert.ok(withMilestones.markdown.includes("個動作"), "default keeps the counts line");
    assert.ok(!withMilestones.markdown.includes("⏱ 過程"), "default must not show the process timeline");
  });

  it("caps the timeline at six lines and counts the rest", () => {
    const many = [];
    // alternate phases: consecutive same-phase milestones collapse into one run, so a cap test needs distinct runs
    for (let i = 0; i < 9; i++) {
      many.push(buildMilestone({ stepNumber: i, toolsUsed: [i % 2 ? "read_file" : "edit_file"] }, i * 1000));
    }
    const res = buildCard({ ledger: bigLedger(), milestones: many, level: "detailed" });
    const bullets = (res.markdown.match(/^● /gm) || []).length;
    assert.ok(bullets <= 7, `expected <=7 bullet lines, got ${bullets}`); // 6 shown + the "…另外" line
    assert.ok(res.markdown.includes("另外"), "the omitted steps must be accounted for, not dropped");
  });

  it("a milestone without text is ignored rather than rendered blank", () => {
    const res = buildCard({
      ledger: bigLedger(),
      level: "detailed",
      milestones: [
        { time: "14:00" },
        buildMilestone({ stepNumber: 1, toolsUsed: ["read_file"] }, 1),
        buildMilestone({ stepNumber: 2, toolsUsed: ["edit_file"] }, 2),
      ],
    });
    assert.ok(res.markdown.includes("⏱ 過程"));
    assert.ok(!/\n● \s*$/.test(res.markdown), "no empty bullets");
  });

  it("marks an acting phase from a write tool", () => {
    const m = buildMilestone({ stepNumber: 1, toolsUsed: ["save_file"] }, 1000);
    assert.strictEqual(m.phase, "acting");
    const r = buildMilestone({ stepNumber: 2, toolsUsed: ["read_file"] }, 1000);
    assert.strictEqual(r.phase, "investigating");
    const t = buildMilestone({ stepNumber: 3, toolsUsed: [], tokens: 42 }, 1000);
    assert.strictEqual(t.phase, "thinking");
    assert.ok(t.text.includes("42"));
  });
});

describe("t2bn runner passes milestones to the card", () => {
  const { buildTaskSummaryCard } = require(path.join(__dirname, "../../runtime/sdk/task-summary-card-runner.js"));

  it("a real runner call renders the timeline (the missing argument)", () => {
    const res = buildTaskSummaryCard({
      ledger: bigLedger(),
      toolsUsed: ["read_file", "edit_file", "run_tests"],
      elapsedMs: 90000,
      milestones: [
        require(path.join(__dirname, "../../runtime/sdk/task-summary-card.js")).buildMilestone(
          { stepNumber: 1, toolsUsed: ["read_file"] },
          1000,
        ),
        require(path.join(__dirname, "../../runtime/sdk/task-summary-card.js")).buildMilestone(
          { stepNumber: 2, toolsUsed: ["edit_file"] },
          2000,
        ),
      ],
      visibility: "summary-detailed", // [re-pin 2026-11-19] was "milestones"; the setting names are summary-off|summary|summary-detailed
    });
    assert.ok(res, "runner must return a built card");
    assert.ok(res.markdown.includes("⏱ 過程"), "runner must forward milestones — this is the bug that was fixed");
    assert.ok(Array.isArray(res.card.milestones), "card keeps the structured milestones for the renderer");
  });

  it("summary-off suppresses the whole footer (no markdown, no card)", () => {
    const res = buildTaskSummaryCard({
      ledger: bigLedger(),
      toolsUsed: ["read_file", "edit_file", "run_tests"],
      milestones: [],
      visibility: "summary-off",
    });
    // [re-pin 2026-11-19] the setting's "off" means the caller has nothing to append: buildCard returns null and the
    // runner propagates that, instead of returning a card whose markdown happens to be null.
    assert.strictEqual(res, null);
  });
});
