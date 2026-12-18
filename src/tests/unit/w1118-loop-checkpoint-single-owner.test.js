// W1118 — src/runtime/loop-engine/checkpoint.js had three mechanisms pasted
// twice each and eight swallows. This pins the claim that consolidating them
// changed nothing observable except visibility:
//   1. the id prefix is still md5(userMessage).slice(0,12) — byte-pin. Ids from
//      earlier builds sit on disk, so a silent digest/truncation change would
//      orphan every in-flight checkpoint while the suite stayed green.
//   2. save() -> loadLatest() round-trips through the ONE prefix owner. Before
//      the extraction these were two independent string builders: drift meant
//      writes that could never be read.
//   3. a broken dataDir is no longer invisible. It used to be swallowed behind
//      `if (global.YOY_DEBUG)`, i.e. silent in production.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import crypto from "crypto";
import { createRequire } from "module";

const require = createRequire(import.meta.url);
const MODULE = "../../runtime/loop-engine/checkpoint.js";

let tmpRoot;

/** Fresh copy: the swallow counter/warn-once ledger is module-level state. */
function freshModule() {
  delete require.cache[require.resolve(MODULE)];
  return require(MODULE);
}

beforeEach(() => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "w1118-checkpoint-"));
});

afterEach(() => {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe("checkpoint: single owner for the id prefix", () => {
  it("pins the prefix to md5(userMessage).slice(0,12) so on-disk ids stay loadable", () => {
    const cp = freshModule();
    const id = cp.save(tmpRoot, { userMessage: "resume me", step: 3 });
    const expected = crypto.createHash("md5").update("resume me").digest("hex").slice(0, 12);
    expect(id.startsWith(`cp_${expected}_`)).toBe(true);
    expect(id).toMatch(/^cp_[0-9a-f]{12}_\d+$/);
  });

  it("round-trips save() -> loadLatest() — the two builders cannot drift apart", () => {
    const cp = freshModule();
    const id = cp.save(tmpRoot, { userMessage: "resume me", step: 3 });
    const loaded = cp.loadLatest(tmpRoot, "resume me");
    expect(loaded).not.toBeNull();
    expect(loaded.id).toBe(id);
    expect(loaded.step).toBe(3);
  });

  it("still isolates checkpoints by message and clears on demand", () => {
    const cp = freshModule();
    const id = cp.save(tmpRoot, { userMessage: "resume me" });
    expect(cp.loadLatest(tmpRoot, "a different message")).toBeNull();
    cp.clear(tmpRoot, id);
    expect(cp.loadLatest(tmpRoot, "resume me")).toBeNull();
  });

  it("returns null (never throws) when there is no dataDir", () => {
    const cp = freshModule();
    expect(cp.save(null, { userMessage: "x" })).toBeNull();
    expect(cp.loadLatest(null, "x")).toBeNull();
    expect(cp.listActive(null)).toEqual([]);
  });
});

describe("checkpoint: bounded swallow trace", () => {
  it("surfaces a broken dataDir in production: warn once per site, count every failure", () => {
    const cp = freshModule();
    const fileAsDir = path.join(tmpRoot, "not-a-dir");
    fs.writeFileSync(fileAsDir, "x"); // mkdirSync inside it throws ENOTDIR
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    expect(cp.save(fileAsDir, { userMessage: "a" })).toBeNull();
    expect(cp.save(fileAsDir, { userMessage: "b" })).toBeNull();

    // NOT behind global.YOY_DEBUG — the first failure is always visible…
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain("[checkpoint] swallowed at _getCheckpointDir");
    // …and a storm stays one line because the count absorbs the rest.
    expect(cp.swallowedErrors().count).toBe(2);
    expect(cp.swallowedErrors().sites).toContain("_getCheckpointDir");
  });
});
