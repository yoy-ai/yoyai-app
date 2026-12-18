"use strict";
// Pin test — [LaneB §5 beat 2026-11-17T0302]
// MissionStore._mkdir used to reduce EVERY mkdir failure to `/* exists */`.
// _fsMkdirApp uses mkdirSync(recursive:true), which does NOT throw on EEXIST —
// so any throw there is a REAL failure. The owner must keep the no-throw
// contract but must (a) count every failure and (b) voice the first one only.
const path = require("path");
const fs = require("fs");
const os = require("os");

describe("beat0302 mission-store mkdir degradation", () => {
  const { MissionStore } = require("../../runtime/ame/mission-store");

  it("counts a real mkdir failure and warns exactly once (no-throw contract kept)", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "beat0302-mkdir-"));
    // A regular FILE standing where a parent dir is needed → ENOTDIR on mkdir.
    const blocker = path.join(root, "blocker");
    fs.writeFileSync(blocker, "x");
    const unusable = path.join(blocker, "child");

    MissionStore._resetMkdirFailures();
    const warns = [];
    const origWarn = console.warn;
    console.warn = (m) => warns.push(String(m));
    let threw = null;
    try {
      MissionStore._mkdir(unusable); // must not throw
      MissionStore._mkdir(unusable); // second failure: counted, not re-voiced
    } catch (e) {
      threw = e;
    } finally {
      console.warn = origWarn;
    }

    expect(threw).toBeNull();
    expect(MissionStore.mkdirFailureCount()).toBe(2);
    expect(warns.length).toBe(1);
    expect(warns[0]).toContain("store mkdir failed");
    expect(warns[0]).toContain("ENOTDIR");

    fs.rmSync(root, { recursive: true, force: true });
    MissionStore._resetMkdirFailures();
  });

  it("stays silent when the directory already exists (recursive mkdir is EEXIST-safe)", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "beat0302-ok-"));
    MissionStore._resetMkdirFailures();
    const warns = [];
    const origWarn = console.warn;
    console.warn = (m) => warns.push(String(m));
    try {
      MissionStore._mkdir(dir);
      MissionStore._mkdir(dir); // re-enter: no throw, no warn
    } finally {
      console.warn = origWarn;
    }
    expect(MissionStore.mkdirFailureCount()).toBe(0);
    expect(warns.length).toBe(0);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
