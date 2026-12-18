"use strict";

const { agentOf, median, buildReport, AGENTS } = require("../../../scripts/agent-attribution");

describe("agent-attribution", () => {
  test("agentOf matches only exact agent-id first segments", () => {
    expect(agentOf("brian/t2be-attributable")).toBe("brian");
    expect(agentOf("grace/t2ay-kb-contenthash-sha256")).toBe("grace");
    expect(agentOf("debt/t2aw-write-lease-prototype")).toBeNull();
    expect(agentOf("fix/wph-nonliteral-fs")).toBeNull();
    expect(agentOf("briantypo/x")).toBeNull(); // prefix must be the whole segment
    expect(agentOf("")).toBeNull();
    expect(agentOf(null)).toBeNull();
  });

  test("agent list matches the fleet convention", () => {
    expect(AGENTS).toEqual(["brian", "david", "grace", "hugo", "fay", "eric", "ivan", "jason", "karen", "lauren"]);
  });

  test("median handles even/odd/empty", () => {
    expect(median([])).toBeNull();
    expect(median([5])).toBe(5);
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 3, 2])).toBe(2.5);
  });

  test("buildReport attributes by prefix and reports the unattributable remainder honestly", () => {
    const now = new Date().toISOString();
    const prs = [
      {
        number: 1,
        headRefName: "brian/t2be-attributable",
        createdAt: "2026-11-15T10:00:00Z",
        mergedAt: "2026-11-15T10:30:00Z",
        title: "t",
        url: "u",
        additions: 10,
        deletions: 2,
      },
      {
        number: 2,
        headRefName: "hugo/x",
        createdAt: "2026-11-15T11:00:00Z",
        mergedAt: "2026-11-15T11:01:00Z",
        title: "t",
        url: "u",
        additions: 5,
        deletions: 5,
      },
      {
        number: 3,
        headRefName: "debt/t2bd-2-stream-done",
        createdAt: "2026-11-15T12:00:00Z",
        mergedAt: "2026-11-15T12:02:00Z",
        title: "t",
        url: "u",
        additions: 1,
        deletions: 1,
      },
      {
        number: 4,
        headRefName: "feat/no-prefix",
        createdAt: null,
        mergedAt: null,
        title: "t",
        url: "u",
        additions: 0,
        deletions: 0,
      },
    ];
    const r = buildReport(prs, 7);
    expect(r.total).toBe(4);
    expect(r.attributable).toBe(2);
    expect(r.unattributable).toBe(2);
    expect(r.attributableRatio).toBe(0.5);
    expect(r.agents.brian.prs).toBe(1);
    expect(r.agents.brian.medianBranchToMergeMinutes).toBe(30);
    expect(r.agents.hugo.medianBranchToMergeMinutes).toBe(1);
    expect(r.agents.brian.gateFirstPassRate).toBeNull(); // honest: gate history not wired yet
    expect(r.unattributedSample).toContain("#3 debt/t2bd-2-stream-done");
  });

  test("buildReport on empty input does not divide by zero", () => {
    const r = buildReport([], 7);
    expect(r.total).toBe(0);
    expect(r.attributableRatio).toBe(0);
  });
});
