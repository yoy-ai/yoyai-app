/**
 * case-file staleness — track lastUsed, expose staleness, prune unused cases.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { CaseFileManager } = require("../../case-file/index");

function tempDataDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "yoy-casefile-"));
}

function seedCase(dataDir, name, { createdDaysAgo = 0, lastUsedDaysAgo = null, text = "hello world" } = {}) {
  const dir = path.join(dataDir, "cases", name);
  fs.mkdirSync(path.join(dir, "docs"), { recursive: true });
  const created = new Date(Date.now() - createdDaysAgo * 86400000).toISOString();
  const lastUsed = lastUsedDaysAgo === null ? null : new Date(Date.now() - lastUsedDaysAgo * 86400000).toISOString();
  const index = {
    name,
    displayName: name,
    created,
    lastUsed,
    queryCount: 0,
    totalFiles: 1,
    processed: 1,
    failed: 0,
    totalChars: text.length,
    folderPath: "",
    files: [
      {
        id: "0001",
        name: "a.txt",
        type: "text",
        method: "read",
        status: "done",
        chars: text.length,
        docFile: "0001.json",
      },
    ],
  };
  fs.writeFileSync(path.join(dir, "index.json"), JSON.stringify(index, null, 2));
  fs.writeFileSync(
    path.join(dir, "docs", "0001.json"),
    JSON.stringify({ name: "a.txt", type: "text", method: "read", content: text }, null, 2),
  );
  return dir;
}

describe("case-file staleness", () => {
  test("listCases exposes lastUsed / ageDays / stale", () => {
    const dataDir = tempDataDir();
    seedCase(dataDir, "fresh", { createdDaysAgo: 1 });
    seedCase(dataDir, "old", { createdDaysAgo: 120 });
    const mgr = new CaseFileManager(null, dataDir);
    const cases = mgr.listCases();
    const old = cases.find((c) => c.name === "old");
    const fresh = cases.find((c) => c.name === "fresh");
    expect(old).toBeTruthy();
    expect(fresh).toBeTruthy();
    expect(old.stale).toBe(true);
    expect(old.ageDays).toBeGreaterThanOrEqual(119);
    expect(fresh.stale).toBe(false);
  });

  test("listCases sorts by last activity (recently used first)", () => {
    const dataDir = tempDataDir();
    seedCase(dataDir, "created-long-ago-used-now", { createdDaysAgo: 200, lastUsedDaysAgo: 0 });
    seedCase(dataDir, "created-yesterday-never-used", { createdDaysAgo: 1 });
    const mgr = new CaseFileManager(null, dataDir);
    const cases = mgr.listCases();
    expect(cases[0].name).toBe("created-long-ago-used-now");
  });

  test("queryCase stamps lastUsed + queryCount on disk", () => {
    const dataDir = tempDataDir();
    const dir = seedCase(dataDir, "used", { createdDaysAgo: 90 });
    const mgr = new CaseFileManager(null, dataDir);
    const res = mgr.queryCase("used", "what is in the doc?");
    expect(res.success).toBe(true);
    const idx = JSON.parse(fs.readFileSync(path.join(dir, "index.json"), "utf8"));
    expect(typeof idx.lastUsed).toBe("string");
    expect(idx.queryCount).toBe(1);
    expect(mgr.listCases().find((c) => c.name === "used").stale).toBe(false);
  });

  test("getStaleCases returns only cases past the threshold", () => {
    const dataDir = tempDataDir();
    seedCase(dataDir, "ancient", { createdDaysAgo: 300 });
    seedCase(dataDir, "recent", { createdDaysAgo: 5 });
    const mgr = new CaseFileManager(null, dataDir);
    const stale = mgr.getStaleCases(90);
    const names = stale.map((c) => c.name);
    expect(names).toEqual(["ancient"]);
  });

  test("pruneStaleCases dryRun reports without deleting", () => {
    const dataDir = tempDataDir();
    const dir = seedCase(dataDir, "ancient", { createdDaysAgo: 300 });
    const mgr = new CaseFileManager(null, dataDir);
    const res = mgr.pruneStaleCases(90, { dryRun: true });
    expect(res.success).toBe(true);
    expect(res.dryRun).toBe(true);
    expect(res.count).toBe(1);
    expect(fs.existsSync(dir)).toBe(true);
  });

  test("pruneStaleCases deletes only stale cases", () => {
    const dataDir = tempDataDir();
    const oldDir = seedCase(dataDir, "ancient", { createdDaysAgo: 300 });
    const keepDir = seedCase(dataDir, "keep", { createdDaysAgo: 5 });
    const mgr = new CaseFileManager(null, dataDir);
    const res = mgr.pruneStaleCases(90);
    expect(res.count).toBe(1);
    expect(fs.existsSync(oldDir)).toBe(false);
    expect(fs.existsSync(keepDir)).toBe(true);
  });
});
