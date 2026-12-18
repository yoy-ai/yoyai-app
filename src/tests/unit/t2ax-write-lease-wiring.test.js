"use strict";

/**
 * T2-AX — write lease WIRING tests.
 *
 * T2-AW shipped a correct authority with zero call sites, so a delegated worker still could not
 * write a single byte. These tests pin the wiring itself: the registry's gate, and the fact that
 * source-file-tools consults it instead of asking devMode alone.
 */

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const registry = require("../../runtime/sdk/write-lease-registry");

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "lease-wire-"));

function freshAuthority() {
  registry._resetForTests();
  process.env.YOY_LEASE_SECRET = "test-secret-that-is-long-enough-0001";
  return registry.getAuthority({ root: ROOT });
}

describe("write-lease wiring (T2-AX)", () => {
  // Hermetic (2026-11-16): never discover the HOST's real
  // {dataDir}/support/lease.json. A live dispatcher leaves one on worker
  // hosts, and the expired ambient lease turned test 3's expected
  // NO_WRITE_AUTHORITY into LEASE_EXPIRED. Point YOY_LEASE_FILE at a
  // nonexistent temp path so the dataDir fallback never engages.
  beforeEach(() => {
    process.env.YOY_LEASE_FILE = path.join(ROOT, "no-ambient-lease.json");
  });

  afterEach(() => {
    registry._resetForTests();
    delete process.env.YOY_LEASE_SECRET;
    delete process.env.YOY_WRITE_LEASE;
    delete process.env.YOY_TASK_KEY;
    delete process.env.YOY_LEASE_FILE;
  });

  it("devMode keeps its existing meaning — no lease needed", () => {
    const v = registry.authorizeWrite({ devMode: true, filePath: path.join(ROOT, "a.js") });
    assert.strictEqual(v.ok, true);
    assert.strictEqual(v.via, "devMode");
  });

  it("developerMode alone is still enough, exactly as before", () => {
    const v = registry.authorizeWrite({ developerMode: true, filePath: path.join(ROOT, "a.js") });
    assert.strictEqual(v.ok, true);
    assert.strictEqual(v.via, "developerMode");
  });

  it("no authority at all refuses with a reason the worker can report", () => {
    const v = registry.authorizeWrite({ filePath: path.join(ROOT, "a.js") });
    assert.strictEqual(v.ok, false);
    assert.strictEqual(v.reason, "NO_WRITE_AUTHORITY");
    assert.ok(/lease/i.test(v.detail), "detail must mention the lease");
  });

  it("a lease for the exact file permits it, and a different file does not", () => {
    const auth = freshAuthority();
    const { token } = auth.issue({ paths: ["a.js"], taskKey: "t-1", maxFiles: 1, maxLines: 50 });

    const allowed = registry.authorizeWrite({ leaseToken: token, filePath: path.join(ROOT, "a.js"), taskKey: "t-1" });
    assert.strictEqual(allowed.ok, true, JSON.stringify(allowed));
    assert.strictEqual(allowed.via, "lease");

    const denied = registry.authorizeWrite({ leaseToken: token, filePath: path.join(ROOT, "b.js"), taskKey: "t-1" });
    assert.strictEqual(denied.ok, false);
    assert.strictEqual(denied.reason, "PATH_NOT_ALLOWED");
  });

  it("task key mismatch is refused — a lease cannot be reused for other work", () => {
    const auth = freshAuthority();
    const { token } = auth.issue({ paths: ["a.js"], taskKey: "t-1" });
    const v = registry.authorizeWrite({ leaseToken: token, filePath: path.join(ROOT, "a.js"), taskKey: "t-2" });
    assert.strictEqual(v.ok, false);
    assert.strictEqual(v.reason, "TASK_KEY_MISMATCH");
  });

  it("maxLines is enforced through the registry, not just the authority", () => {
    const auth = freshAuthority();
    const { token } = auth.issue({ paths: ["a.js"], taskKey: "t-1", maxLines: 10 });
    const first = registry.authorizeWrite({
      leaseToken: token,
      filePath: path.join(ROOT, "a.js"),
      taskKey: "t-1",
      lines: 8,
    });
    assert.strictEqual(first.ok, true);
    const second = registry.authorizeWrite({
      leaseToken: token,
      filePath: path.join(ROOT, "a.js"),
      taskKey: "t-1",
      lines: 8,
    });
    assert.strictEqual(second.ok, false);
    assert.strictEqual(second.reason, "MAX_LINES_EXCEEDED");
  });

  it("a presented lease is evaluated even on a developer instance (its scope must bind)", () => {
    const auth = freshAuthority();
    const { token } = auth.issue({ paths: ["a.js"], taskKey: "t-1" });
    const v = registry.authorizeWrite({
      developerMode: true,
      leaseToken: token,
      filePath: path.join(ROOT, "zzz.js"),
      taskKey: "t-1",
    });
    assert.strictEqual(v.ok, false);
    assert.strictEqual(v.reason, "PATH_NOT_ALLOWED");
  });

  it("a forged token never authorizes", () => {
    freshAuthority();
    const forged =
      Buffer.from(JSON.stringify({ v: 1, id: "lease-x", taskKey: "t-1" })).toString("base64url") + ".deadbeef";
    const v = registry.authorizeWrite({ leaseToken: forged, filePath: path.join(ROOT, "a.js"), taskKey: "t-1" });
    assert.strictEqual(v.ok, false);
    assert.strictEqual(v.reason, "LEASE_SIGNATURE_INVALID");
  });

  it("source-file-tools consults the authority instead of asking devMode alone", () => {
    const src = fs.readFileSync(path.join(__dirname, "../../tool-handlers/source-file-tools.js"), "utf8");

    assert.ok(src.includes("_writeAuthority"), "source-file-tools must define/use _writeAuthority");
    assert.ok(
      src.includes("write-lease-registry"),
      "the gate must delegate to write-lease-registry, not reimplement it",
    );
    // Both write paths must be gated. A gate on the writer but not the patcher leaves the
    // obvious hole open (patch is how every debt fix actually lands).
    const writeGate = (src.match(/_auth = this\._writeAuthority\(/g) || []).length;
    assert.ok(writeGate >= 2, `expected >=2 gate call sites (write + patch), found ${writeGate}`);

    // The old all-or-nothing refusal must not survive as the only check on these paths.
    const legacy = (
      src.match(
        /if \(!this\.devMode && !this\.developerMode\)\n\s*return \{\n\s*success: false,\n\s*error: "Developer mode not enabled/g,
      ) || []
    ).length;
    assert.strictEqual(legacy, 0, "legacy devMode-only gates must be replaced by the authority gate");
  });

  it("every permitted and denied write is audited", () => {
    const auth = freshAuthority();
    const { token } = auth.issue({ paths: ["a.js"], taskKey: "t-1" });
    registry.authorizeWrite({ leaseToken: token, filePath: path.join(ROOT, "a.js"), taskKey: "t-1" });
    registry.authorizeWrite({ leaseToken: token, filePath: path.join(ROOT, "nope.js"), taskKey: "t-1" });

    const types = registry.auditTrail().map((e) => e.type);
    assert.ok(types.includes("issued"));
    assert.ok(types.includes("permitted"));
    assert.ok(types.includes("denied"));
  });

  it("reads the lease queued with the task (the delegated-worker path)", () => {
    const auth = freshAuthority();
    const { token } = auth.issue({ paths: ["a.js"], taskKey: "task-42" });

    const support = path.join(ROOT, "support");
    fs.mkdirSync(support, { recursive: true });
    const leaseFile = path.join(support, "lease.json");
    fs.writeFileSync(leaseFile, JSON.stringify({ token, taskKey: "task-42" }));

    const prev = process.env.YOY_LEASE_FILE;
    process.env.YOY_LEASE_FILE = leaseFile;
    try {
      const verdict = registry.authorizeWrite({ filePath: path.join(ROOT, "a.js") });
      assert.strictEqual(verdict.ok, true, JSON.stringify(verdict));
      assert.strictEqual(verdict.via, "lease");

      // Outside the grant still refused: the file is a token, not a bypass.
      const outside = registry.authorizeWrite({ filePath: path.join(ROOT, "other.js") });
      assert.strictEqual(outside.ok, false);
      assert.strictEqual(outside.reason, "PATH_NOT_ALLOWED");

      // Deleting the queued lease ends the grant immediately.
      fs.unlinkSync(leaseFile);
      const after = registry.authorizeWrite({ filePath: path.join(ROOT, "a.js") });
      assert.strictEqual(after.ok, false);
      assert.strictEqual(after.reason, "NO_WRITE_AUTHORITY");
    } finally {
      if (prev === undefined) delete process.env.YOY_LEASE_FILE;
      else process.env.YOY_LEASE_FILE = prev;
      try {
        fs.unlinkSync(leaseFile);
      } catch (_err) {
        /* already gone */
      }
    }
  });

  it("a corrupt lease file authorizes nothing", () => {
    freshAuthority();
    const support = path.join(ROOT, "support");
    fs.mkdirSync(support, { recursive: true });
    const leaseFile = path.join(support, "lease.json");
    fs.writeFileSync(leaseFile, "{not json");

    const prev = process.env.YOY_LEASE_FILE;
    process.env.YOY_LEASE_FILE = leaseFile;
    try {
      const verdict = registry.authorizeWrite({ filePath: path.join(ROOT, "a.js") });
      assert.strictEqual(verdict.ok, false);
      assert.strictEqual(verdict.reason, "NO_WRITE_AUTHORITY");
    } finally {
      if (prev === undefined) delete process.env.YOY_LEASE_FILE;
      else process.env.YOY_LEASE_FILE = prev;
      try {
        fs.unlinkSync(leaseFile);
      } catch (_err) {
        /* already gone */
      }
    }
  });
});
