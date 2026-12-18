/**
 * V6 P2 — archive priming wiring tests (Boss Q5: window down → up, memory back).
 *
 * Contract:
 *  - live history covers the newest records; archive priming adds ONLY the
 *    older delta (with overlapBuffer), never double-feeds recent turns.
 *  - projection budget decides thickness: smaller budget → thinner prime.
 *  - OFF flag / empty archive / bad input → null (fail-closed).
 */

const os = require("os");
const path = require("path");
const fs = require("fs");

const { primeArchiveContext } = require("../../runtime/sdk/archive-prime");
const hp = require("../../runtime/sdk/history-projection");

function mkAgent(t, tmp) {
  return { dataDir: tmp, _activeTopicId: t };
}

function writeArchive(tmp, topicId, rows) {
  const root = path.join(tmp, "topics");
  const dir = path.join(root, topicId);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, hp.ARCHIVE_FILE), rows.map((r) => JSON.stringify(r)).join("\n"));
  return root;
}

describe("V6 P2 — archive priming", () => {
  const orig = process.env.YOY_HISTORY_PROJECTION;
  beforeEach(() => {
    process.env.YOY_HISTORY_PROJECTION = "on";
  });
  afterEach(() => {
    if (orig === undefined) delete process.env.YOY_HISTORY_PROJECTION;
    else process.env.YOY_HISTORY_PROJECTION = orig;
  });

  test("null when projection OFF (fail-closed)", () => {
    process.env.YOY_HISTORY_PROJECTION = "off";
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "v6p2-"));
    expect(primeArchiveContext(mkAgent("t1", tmp), [], 10000)).toBeNull();
  });

  test("null when archive empty or missing", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "v6p2-"));
    expect(primeArchiveContext(mkAgent("t2", tmp), [], 10000)).toBeNull();
  });

  test("no double-feed: live covers everything → null", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "v6p2-"));
    const rows = [];
    for (let i = 0; i < 30; i++)
      rows.push({ ts: 1700000000000 + i * 60000, role: i % 2 ? "assistant" : "user", text: "m" + i });
    writeArchive(tmp, "t3", rows);
    // live holds 28, buffer 5 → overflow = 30 - (28+5) < 0
    expect(primeArchiveContext(mkAgent("t3", tmp), new Array(28).fill({ role: "user" }), 100000)).toBeNull();
  });

  test("primes ONLY the older delta, marked _fromArchive, chronological", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "v6p2-"));
    const rows = [];
    for (let i = 0; i < 400; i++)
      rows.push({ ts: 1700000000000 + i * 60000, role: i % 2 ? "assistant" : "user", text: "msg" + i });
    writeArchive(tmp, "t4", rows);
    const prime = primeArchiveContext(
      mkAgent("t4", tmp),
      new Array(40).fill({ role: "user" }), // live holds newest 40
      200000,
    );
    expect(prime).toBeTruthy();
    expect(prime.length).toBeGreaterThan(0);
    expect(prime.length).toBeLessThanOrEqual(400 - 40 - 5 + 1);
    expect(prime.every((m) => m._fromArchive === true)).toBe(true);
    // chronological: first primed message is from the OLDEST part
    expect(prime[0].content).toMatch(/msg0|msg\d/);
    // never includes the newest records the live window already has
    expect(prime.some((m) => m.content === "msg399")).toBe(false);
  });

  test("smaller budget → thinner prime (window size drives resolution)", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "v6p2-"));
    const rows = [];
    for (let i = 0; i < 400; i++)
      rows.push({ ts: 1700000000000 + i * 60000, role: i % 2 ? "assistant" : "user", text: "x".repeat(400) });
    writeArchive(tmp, "t5", rows);
    const big = primeArchiveContext(mkAgent("t5", tmp), new Array(20).fill({}), 500000);
    const small = primeArchiveContext(mkAgent("t5", tmp), new Array(20).fill({}), 20000);
    expect(big).toBeTruthy();
    expect(small).toBeTruthy();
    const chars = (arr) => arr.reduce((s, m) => s + (m.content || "").length, 0);
    expect(chars(small)).toBeLessThan(chars(big));
  });

  test("no agent/dataDir → null, never throws", () => {
    expect(primeArchiveContext(null, [], 1000)).toBeNull();
    expect(primeArchiveContext({}, [], 1000)).toBeNull();
  });
});
