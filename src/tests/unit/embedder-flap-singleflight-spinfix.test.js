// [Mission C 2026-11-13] RETIREMENT PIN — exit classifier + _initPromise are gone.
//
// History: 2026-10-22→29, 184 flaps + 14 give-ups (David). Three structural
// holes: (1) the exit handler counted an INTENTIONAL idle spin-down as a crash
// and auto-restarted 1s later, (2) two spawners raced each other during cold
// load, (3) a crash counter fed a restart timer that fought the lifecycle.
//
// Mission C answer: ONE owner. `_lifecycle.onExit(generation)` decides expected
// vs fault with stale generations ignored by construction; `start()` is
// single-flight, so `_initPromise` and the crash counter/restart timer have
// nothing left to decide. This file pins that they stay deleted.
const fs = require("fs");
const path = require("path");

const REPO = path.resolve(__dirname, "..", "..", "..");
const PARENT = fs.readFileSync(path.join(REPO, "src", "memory", "local-embedder.js"), "utf8");
const PARTS = fs.readFileSync(path.join(REPO, "src", "memory", "local-embedder-parts.js"), "utf8");
const SRC = `${PARENT}\n${PARTS}`;

describe("embedder flap loop — mechanisms retired by Mission C", () => {
  it("no exit classifier: the verdict comes from the owner, not a _state compare", () => {
    const idx = PARENT.indexOf('child.on("exit"');
    expect(idx).toBeGreaterThan(-1);
    const body = PARENT.slice(idx, idx + 2000);
    expect(body).toContain("_lifecycle.onExit(");
    expect(body).not.toContain('if (_state === "stopped")');
    expect(body).not.toContain("_consecutiveCrashes++");
  });

  it("no crash counter, no restart timer, no single-flight promise of its own", () => {
    expect(SRC).not.toContain("_consecutiveCrashes = 0");
    expect(SRC).not.toContain("_restartTimer = setTimeout");
    expect(SRC).not.toMatch(/let _initPromise/);
  });

  it("idle spin-down goes through stop(), and stopping defers while work is leased", () => {
    expect(SRC).toMatch(/_lifecycle\.stop\(/);
  });

  it("an exit during stop is expected, and in-flight callers are still rejected once", () => {
    const idx = PARENT.indexOf('child.on("exit"');
    const body = PARENT.slice(idx, idx + 2000);
    expect(body).toMatch(/_pending\.clear\(\)/);
    expect(body).toMatch(/verdict\.expected/);
  });
});
