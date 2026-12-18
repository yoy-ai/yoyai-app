/**
 * history-corrupt-user-visible — launch-backlog row 48 / row 49
 *
 * DEFECT (row 48, SILENT-RECOVERY): when a topic's history.json is corrupt and
 * the load path heals it from `.backup.N`, the ONLY signal is a logger.info on
 * stdout. The user sees a silently shortened conversation and is never told
 * that messages were dropped. Doctrine 5: a user-facing failure path must end
 * in an honest message — silence is a defect.
 *
 * DEFECT (row 49, TOTAL-LOSS): when live AND every backup are unparseable,
 * loadTopicHistory returns [] with only logger.warn lines, writes NO rescue
 * copy of the corrupt bytes, and records nothing queryable. The chat then
 * renders empty with no explanation, and the evidence is destroyed by the
 * next save.
 *
 * CONTRACT PINNED HERE (test fails on main BEFORE the fix — that is the point):
 *   A. a heal from backup must be queryable: getLastHistoryLoad(topicId).kind
 *      === "recovered-from-backup" and .from === ".backup.1"
 *   B. total loss must be queryable: .kind === "total-loss"
 *   C. total loss must preserve the corrupt bytes on disk (rescue copy) so the
 *      data is recoverable by a human — never silently overwritten.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";

const SRC = path.resolve(__dirname, "../../");
const { TopicHistoryFamily } = require(path.join(SRC, "main/topics/topic-history-family.js"));

const good = {
  messages: [
    { role: "user", text: "alpha", timestamp: 1795000000000 },
    { role: "assistant", text: "beta", timestamp: 1795000001000 },
  ],
  savedAt: "2026-11-21T00:00:00.000Z",
};

let root;
let family;

function makeFamily() {
  const fam = Object.create(TopicHistoryFamily.prototype);
  fam._activeTopicId = "home";
  fam._historyFile = (id) => path.join(root, "topics", id, "history.json");
  fam._topicDir = (id) => path.join(root, "topics", id);
  return fam;
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "histcorrupt-"));
  fs.mkdirSync(path.join(root, "topics", "home"), { recursive: true });
  family = makeFamily();
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe("corrupt history must leave an honest, queryable trail", () => {
  it("A. heal from backup.1 is queryable (NOT log-only)", () => {
    const live = path.join(root, "topics", "home", "history.json");
    const goodStr = JSON.stringify(good, null, 2);
    fs.writeFileSync(live + ".backup.1", goodStr, "utf8");
    fs.writeFileSync(live, goodStr.slice(0, goodStr.length - 140), "utf8"); // exact live defect shape

    const msgs = family.loadTopicHistory("home");
    expect(msgs.length).toBeGreaterThan(0); // recovery itself already works on main

    // THE FAILING ASSERTION — no queryable diagnostic exists on main today.
    const diag = family.getLastHistoryLoad("home");
    expect(diag).toBeTruthy();
    expect(diag.kind).toBe("recovered-from-backup");
    expect(diag.from).toBe(".backup.1");
  });

  it("B+C. total loss is queryable AND the corrupt bytes are preserved", () => {
    const live = path.join(root, "topics", "home", "history.json");
    const torn = '{"messages":[{"role":"user","text":"trunc';
    fs.writeFileSync(live, torn, "utf8");
    for (const s of [".backup.1", ".backup.2", ".backup.3"]) fs.writeFileSync(live + s, torn, "utf8");

    const msgs = family.loadTopicHistory("home");
    expect(msgs).toEqual([]);

    // THE FAILING ASSERTIONS — silent on main today.
    const diag = family.getLastHistoryLoad("home");
    expect(diag).toBeTruthy();
    expect(diag.kind).toBe("total-loss");

    const rescued = fs
      .readdirSync(path.join(root, "topics", "home"))
      .filter((f) => /unreadable|rescue|corrupt/.test(f));
    expect(rescued.length).toBeGreaterThan(0); // bytes must survive for a human
  });
});
