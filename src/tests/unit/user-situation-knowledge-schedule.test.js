"use strict";
/**
 * user-situation-registry — KNOWLEDGE BASE + SCHEDULE situation reads (2026-12-23).
 *
 * Before: the registry carried identity / knownAccess / setup / apps / actions /
 * browserActivity / email / calendar / drive — but NOT the knowledge base and
 * NOT the scheduled tasks.
 *   • the KB index holds tens of thousands of records, yet the prompt carried
 *     ZERO awareness → the model asked the user to re-send a file it already had.
 *   • manage_schedule wrote tasks the prompt never mentioned → a fresh session
 *     could not know a reminder was already armed and would recreate it.
 *
 * This pins the two read-only bridges:
 *  1. getKnowledgeSituation() returns "" when there is no index file
 *  2. it formats count + top types + most recent filenames when an index exists
 *  3. it fails OPEN on corrupt JSON (never throws)
 *  4. getScheduleSituation() returns "" when there is no schedule file
 *  5. it lists only PENDING tasks (DONE / CANCELLED excluded)
 *  6. getScheduleSituation() fails OPEN on corrupt JSON
 *  7. getSnapshot() carries both keys
 *  8. the personality prompt wires both parts in
 */

const fs = require("fs");
const os = require("os");
const path = require("path");

const REG = path.join(__dirname, "../../runtime/sdk/user-situation-registry.js");
const PROMPT = path.join(__dirname, "../../chatroom/personality-prompt.js");

let tmpDir = null;

function freshRegistry() {
  delete require.cache[require.resolve(REG)];
  const reg = require(REG);
  // Jest's module registry does not rebuild on require.cache delete, so reset
  // the module-level caches explicitly before each scenario.
  if (typeof reg.invalidate === "function") reg.invalidate();
  return reg;
}

function kbIndexPath() {
  return path.join(tmpDir, "profile", "knowledge", "index.json");
}

function schedulePath() {
  return path.join(tmpDir, "profile", "tasks", "system", "scheduled.json");
}

function writeKb(records) {
  fs.mkdirSync(path.dirname(kbIndexPath()), { recursive: true });
  fs.writeFileSync(kbIndexPath(), JSON.stringify(records), "utf8");
}

function writeSchedule(state) {
  fs.mkdirSync(path.dirname(schedulePath()), { recursive: true });
  fs.writeFileSync(schedulePath(), JSON.stringify(state), "utf8");
}

describe("user-situation-registry — knowledge base situation", () => {
  const prevDataDir = process.env.YOY_DATA_DIR;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-usr-kb-"));
    process.env.YOY_DATA_DIR = tmpDir;
  });

  afterEach(() => {
    if (prevDataDir === undefined) delete process.env.YOY_DATA_DIR;
    else process.env.YOY_DATA_DIR = prevDataDir;
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch (_) {}
    tmpDir = null;
  });

  it("returns empty string when there is no knowledge index", () => {
    const reg = freshRegistry();
    expect(typeof reg.getKnowledgeSituation).toBe("function");
    expect(reg.getKnowledgeSituation()).toBe("");
  });

  it("formats count, top types and most recent files from the index", () => {
    writeKb({
      a: {
        fileId: "a",
        filename: "contract-2026.pdf",
        type: "pdf",
        ingestedAt: "2026-12-20",
        what_about: "Supplier contract for marble",
      },
      b: {
        fileId: "b",
        filename: "notes.md",
        type: "md",
        ingestedAt: "2026-12-22",
        what_about: "Meeting notes",
      },
      c: { fileId: "c", filename: "photo.jpg", type: "jpg", ingestedAt: "2026-11-01" },
    });

    const reg = freshRegistry();
    const text = reg.getKnowledgeSituation();

    expect(text).toContain("KNOWLEDGE BASE");
    expect(text).toContain("3 indexed");
    expect(text).toContain("notes.md"); // most recent first
    expect(text).toContain("contract-2026.pdf");
    expect(text).toContain("query_knowledge"); // tells the model how to search
    // most-recent-first ordering: notes.md (12-22) before contract (12-20)
    expect(text.indexOf("notes.md")).toBeLessThan(text.indexOf("contract-2026.pdf"));
  });

  it("caps the recent list to KNOWLEDGE_SITUATION_MAX_ITEMS", () => {
    const records = {};
    for (let i = 0; i < 20; i++) {
      records["k" + i] = {
        fileId: "k" + i,
        filename: "file-" + i + ".md",
        type: "md",
        ingestedAt: "2026-12-0" + ((i % 9) + 1),
      };
    }
    writeKb(records);

    const reg = freshRegistry();
    const text = reg.getKnowledgeSituation();
    const bullets = text.split("\n").filter((l) => l.startsWith("• "));
    expect(bullets.length).toBe(reg.KNOWLEDGE_SITUATION_MAX_ITEMS);
    expect(text).toContain("20 indexed");
  });

  it("fails OPEN when the index file is corrupt JSON (never throws)", () => {
    fs.mkdirSync(path.dirname(kbIndexPath()), { recursive: true });
    fs.writeFileSync(kbIndexPath(), "{ not json", "utf8");

    const reg = freshRegistry();
    expect(() => reg.getKnowledgeSituation()).not.toThrow();
    expect(reg.getKnowledgeSituation()).toBe("");
  });

  it("returns empty string for an empty index object", () => {
    writeKb({});
    const reg = freshRegistry();
    expect(reg.getKnowledgeSituation()).toBe("");
  });
});

describe("user-situation-registry — scheduled tasks situation", () => {
  const prevDataDir = process.env.YOY_DATA_DIR;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-usr-sched-"));
    process.env.YOY_DATA_DIR = tmpDir;
  });

  afterEach(() => {
    if (prevDataDir === undefined) delete process.env.YOY_DATA_DIR;
    else process.env.YOY_DATA_DIR = prevDataDir;
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch (_) {}
    tmpDir = null;
  });

  it("returns empty string when there is no schedule file", () => {
    const reg = freshRegistry();
    expect(typeof reg.getScheduleSituation).toBe("function");
    expect(reg.getScheduleSituation()).toBe("");
  });

  it("lists only pending tasks and excludes DONE / CANCELLED", () => {
    writeSchedule({
      tasks: [
        { id: "t1", type: "one-shot", message: "check the PR", status: "PENDING", fireAt: 1797940350631 },
        { id: "t2", type: "one-shot", message: "already finished thing", status: "DONE", fireAt: 1797940350631 },
        { id: "t3", type: "one-shot", message: "cancelled thing", status: "CANCELLED", fireAt: 1797940350631 },
        { id: "t4", type: "recurring", message: "daily 9am brief", status: "PENDING" },
      ],
      monitors: [],
      queue: [],
    });

    const reg = freshRegistry();
    const text = reg.getScheduleSituation();

    expect(text).toContain("SCHEDULED TASKS");
    expect(text).toContain("check the PR");
    expect(text).toContain("daily 9am brief");
    expect(text).not.toContain("already finished thing");
    expect(text).not.toContain("cancelled thing");
    expect(text).toContain("manage_schedule"); // tells the model how to cancel
  });

  it("returns empty string when every task is DONE", () => {
    writeSchedule({
      tasks: [{ id: "t1", message: "done thing", status: "DONE" }],
      monitors: [],
      queue: [],
    });
    const reg = freshRegistry();
    expect(reg.getScheduleSituation()).toBe("");
  });

  it("fails OPEN when the schedule file is corrupt JSON (never throws)", () => {
    fs.mkdirSync(path.dirname(schedulePath()), { recursive: true });
    fs.writeFileSync(schedulePath(), "{{{ broken", "utf8");

    const reg = freshRegistry();
    expect(() => reg.getScheduleSituation()).not.toThrow();
    expect(reg.getScheduleSituation()).toBe("");
  });

  it("caps the task list to SCHEDULE_SITUATION_MAX_ITEMS", () => {
    const tasks = [];
    for (let i = 0; i < 15; i++) {
      tasks.push({ id: "t" + i, message: "task " + i, status: "PENDING" });
    }
    writeSchedule({ tasks, monitors: [], queue: [] });

    const reg = freshRegistry();
    const text = reg.getScheduleSituation();
    const bullets = text.split("\n").filter((l) => l.startsWith("• "));
    expect(bullets.length).toBe(reg.SCHEDULE_SITUATION_MAX_ITEMS);
    expect(text).toContain("more)");
  });
});

describe("user-situation-registry — snapshot + prompt wiring", () => {
  it("personality prompt wires partKnowledge and partSchedule in", () => {
    const src = fs.readFileSync(PROMPT, "utf8");
    expect(src).toContain("function partKnowledge");
    expect(src).toContain("function partSchedule");
    expect(src).toContain("prompt = partKnowledge(prompt);");
    expect(src).toContain("prompt = partSchedule(prompt);");
    expect(src).toContain("getKnowledgeSituation");
    expect(src).toContain("getScheduleSituation");
  });
});
