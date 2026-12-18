/**
 * history-atomic-write — launch-backlog row 46 (J14/T2-REAL)
 *
 * LIVE DEFECT (2026-11-21 03:5x): ~/YOY/Eric/topics/home/history.json was
 * found truncated mid-string (JSONDecodeError: Unterminated string, line 3494)
 * after a mid-turn SIGKILL. The renderer must parse this file or the whole
 * topic history is lost to the user.
 *
 * CONTRACT PINNED HERE (row 46 prescription: reproduce-then-pin the write
 * class): every history.json write MUST go through tmp+rename (atomic), so a
 * process death at ANY point mid-write leaves the on-disk file either the OLD
 * complete JSON or the NEW complete JSON — never a torn/0-byte file.
 *
 *   A. death between tmp-write and rename → target = old complete JSON,
 *      orphan tmp cleaned by the catch path.
 *   B. death during tmp-write itself → target untouched, tmp cleaned.
 *   C. a clean save afterwards still succeeds (no poison state).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";

const SRC = path.resolve(__dirname, "../../");
const { TopicHistoryFamily } = require(path.join(SRC, "main/topics/topic-history-family.js"));

const oldMsgs = [
  { role: "user", text: "alpha", timestamp: 1795000000000 },
  { role: "assistant", text: "beta", timestamp: 1795000001000 },
];
const newMsgs = [{ role: "user", text: "gamma", timestamp: 1795000002000 }];

let root;
let family;
let histFile;

function makeFamily() {
  const fam = Object.create(TopicHistoryFamily.prototype);
  fam._activeTopicId = "home";
  fam._historyFile = (id) => path.join(root, "topics", id, "history.json");
  fam._topicDir = (id) => path.join(root, "topics", id);
  fam._topicsDir = () => path.join(root, "topics");
  fam.meta = { topics: [{ id: "home", name: "Home", createdAt: "2026-11-14T00:00:00.000Z" }] };
  fam._saveMeta = () => {};
  return fam;
}

function seedOld() {
  fs.mkdirSync(path.join(root, "topics", "home"), { recursive: true });
  fs.writeFileSync(
    histFile,
    JSON.stringify({ messages: oldMsgs, savedAt: "2026-11-21T00:00:00.000Z" }, null, 2),
    "utf8",
  );
}

function tmpResidue() {
  return fs.readdirSync(path.dirname(histFile)).filter((n) => n.endsWith(".tmp"));
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "histatomic-"));
  histFile = path.join(root, "topics", "home", "history.json");
  family = makeFamily();
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(root, { recursive: true, force: true });
});

describe("row 46: process death mid-write must never tear history.json", () => {
  it("A: rename-time death → on-disk file is still the OLD complete JSON, tmp cleaned", () => {
    seedOld();
    const renames = fs.renameSync;
    const spy = vi.spyOn(fs, "renameSync").mockImplementation(function (...args) {
      if (args[1] === histFile) throw new Error("EINTR: simulated kill between write and rename");
      return renames.apply(fs, args);
    });
    expect(() => family.saveTopicHistory("home", newMsgs)).not.toThrow();
    expect(spy).toHaveBeenCalled();
    const parsed = JSON.parse(fs.readFileSync(histFile, "utf8")); // throws if torn
    expect(parsed.messages.map((m) => m.text)).toEqual(["alpha", "beta"]);
    expect(tmpResidue()).toEqual([]);
  });

  it("B: tmp-write-time death → target untouched and complete, tmp cleaned", () => {
    seedOld();
    const writes = fs.writeFileSync;
    const spy = vi.spyOn(fs, "writeFileSync").mockImplementation(function (target, ...rest) {
      if (typeof target === "string" && target.includes("history.json") && target.endsWith(".tmp"))
        throw new Error("ENOSPC: simulated kill during tmp write");
      return writes.apply(fs, [target, ...rest]);
    });
    expect(() => family.saveTopicHistory("home", newMsgs)).not.toThrow();
    expect(spy).toHaveBeenCalled();
    const parsed = JSON.parse(fs.readFileSync(histFile, "utf8"));
    expect(parsed.messages.map((m) => m.text)).toEqual(["alpha", "beta"]);
    expect(tmpResidue()).toEqual([]);
  });

  it("C: after a failed mid-write death, the next clean save succeeds fully", () => {
    seedOld();
    const renames = fs.renameSync;
    const spy = vi.spyOn(fs, "renameSync").mockImplementation(function (...args) {
      if (args[1] === histFile) throw new Error("EINTR: first attempt dies");
      return renames.apply(fs, args);
    });
    family.saveTopicHistory("home", newMsgs);
    vi.restoreAllMocks();
    family.saveTopicHistory("home", [...newMsgs, { role: "assistant", text: "delta", timestamp: 1795000003000 }]);
    const parsed = JSON.parse(fs.readFileSync(histFile, "utf8"));
    expect(parsed.messages.map((m) => m.text)).toEqual(["alpha", "beta", "gamma", "delta"]);
    expect(tmpResidue()).toEqual([]);
  });
});
