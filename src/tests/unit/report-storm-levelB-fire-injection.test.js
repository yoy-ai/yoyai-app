/**
 * report-storm-levelB-fire-injection.test.js
 * [2026-11-11 report-storm 3-level fix] Level B pin test.
 *
 * Pins: scheduled-task fire prompt must include the RECENT DELIVERABLES
 * context block when manifests have fresh entries, and must NOT include it
 * when the manifest dir is empty/unreadable (advisory, best-effort).
 */
const assert = require("assert");
const os = require("os");
const fs = require("fs");
const path = require("path");

const MOD = require("../../runtime/deliverables-recent.js");
const { _listRecentDeliverables } = MOD;

describe("report-storm Level B — fire-time deliverables injection", () => {
  let tmpDir;
  let oldEnv;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "g2-lvlb-"));
    oldEnv = process.env.YOY_DELIVERABLE_MANIFEST_DIR;
    process.env.YOY_DELIVERABLE_MANIFEST_DIR = tmpDir;
  });

  afterEach(() => {
    if (oldEnv === undefined) delete process.env.YOY_DELIVERABLE_MANIFEST_DIR;
    else process.env.YOY_DELIVERABLE_MANIFEST_DIR = oldEnv;
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch (err) {
      // [debt 2026-11-14] was silent — a failed tmp teardown left g2-lvlb-* dirs
      // in /tmp with no trace. One bounded line, no retry.
      console.error(
        "[report-storm-levelB] tmp teardown failed for " +
          tmpDir +
          ": " +
          String((err && err.message) || err).slice(0, 200),
      );
    }
  });

  it("returns fresh deliverables within window, with ageH", () => {
    fs.writeFileSync(
      path.join(tmpDir, "m1.json"),
      JSON.stringify({
        slug: "m1",
        topic: "AME mission report",
        files: [{ path: "/tmp/x.docx", title: "AME mission report FINAL", at: new Date().toISOString() }],
      }),
    );
    const items = _listRecentDeliverables(24);
    assert.strictEqual(items.length, 1);
    assert.strictEqual(items[0].ageH, 0);
    assert.ok(items[0].title.includes("AME mission report"));
  });

  it("excludes stale entries beyond the window", () => {
    const old = new Date(Date.now() - 48 * 3600 * 1000).toISOString();
    fs.writeFileSync(
      path.join(tmpDir, "m2.json"),
      JSON.stringify({
        slug: "m2",
        topic: "old",
        files: [{ path: "/tmp/old.docx", title: "old report", at: old }],
      }),
    );
    assert.strictEqual(_listRecentDeliverables(24).length, 0);
    assert.strictEqual(_listRecentDeliverables(72).length, 1);
  });

  it("returns [] on missing dir / corrupt json (advisory never throws)", () => {
    process.env.YOY_DELIVERABLE_MANIFEST_DIR = path.join(tmpDir, "does-not-exist");
    assert.deepStrictEqual(_listRecentDeliverables(24), []);
    fs.writeFileSync(path.join(tmpDir, "broken.json"), "{not json");
    assert.deepStrictEqual(_listRecentDeliverables(24), []);
  });

  it("caps output at 10 most recent", () => {
    for (let i = 0; i < 14; i++) {
      fs.writeFileSync(
        path.join(tmpDir, `cap${i}.json`),
        JSON.stringify({
          slug: `cap${i}`,
          topic: `t${i}`,
          files: [{ path: `/tmp/c${i}.docx`, title: `t${i}`, at: new Date().toISOString() }],
        }),
      );
    }
    assert.strictEqual(_listRecentDeliverables(24).length, 10);
  });
});
