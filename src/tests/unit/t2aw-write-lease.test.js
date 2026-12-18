/**
 * t2aw-write-lease — pins the write-lease prototype (T2-AW, queue row score 5.0).
 *
 * The queue asked for four MEASURED properties, not a claim:
 *   M1  a worker with a lease CAN edit its allowlisted file and is refused outside it
 *   M2  an expired lease is refused
 *   M3  two concurrent leases on one path are refused
 *   M4  every permitted write appears in an audit trail
 * Plus the safety rails that make the above trustworthy:
 *   M5  a tampered payload cannot raise its own budget (signature is bound)
 *   M6  task_key mismatch is refused
 *   M7  path traversal is refused
 *   M8  maxFiles / maxLines budgets are enforced
 *   M9  revoked lease is refused
 *   M10 a throwing audit sink cannot flip a decision
 */
import { describe, it, expect } from "vitest";
const path = require("path");
const os = require("os");

const { WriteLeaseAuthority, REASON } = require("../../runtime/sdk/write-lease.js");

const ROOT = path.join(os.tmpdir(), "t2aw-lease-root");
const SECRET = "t2aw-test-secret";

/** Authority with an injectable clock so TTL is deterministic. */
function makeAuthority(extra = {}) {
  const clock = { t: 1_700_000_000_000 };
  const audit = [];
  const auth = new WriteLeaseAuthority({
    secret: SECRET,
    root: ROOT,
    clock: () => clock.t,
    auditSink: (e) => audit.push(e),
    ...extra,
  });
  return { auth, clock, audit };
}

describe("t2aw write lease", () => {
  it("M1 — allowlisted file permitted, outside refused", () => {
    const { auth } = makeAuthority();
    const { token } = auth.issue({
      paths: ["src/foo.js"],
      taskKey: "task-1",
      maxFiles: 2,
      maxLines: 50,
    });

    const allowed = auth.authorize(token, { path: "src/foo.js", lines: 3, taskKey: "task-1" });
    expect(allowed.ok).toBe(true);
    expect(allowed.leaseId).toMatch(/^lease-/);

    const refused = auth.authorize(token, { path: "src/bar.js", lines: 1, taskKey: "task-1" });
    expect(refused.ok).toBe(false);
    expect(refused.reason).toBe(REASON.PATH_NOT_ALLOWED);
  });

  it("M1b — directory scope permits the subtree, refuses a sibling dir", () => {
    const { auth } = makeAuthority();
    const { token } = auth.issue({
      paths: ["src/runtime/sdk/"],
      taskKey: "task-dir",
      maxFiles: 3,
      maxLines: 100,
    });
    expect(
      auth.authorize(token, {
        path: "src/runtime/sdk/write-lease.js",
        lines: 1,
        taskKey: "task-dir",
      }).ok,
    ).toBe(true);
    expect(
      auth.authorize(token, {
        path: "src/runtime/tools/x.js",
        lines: 1,
        taskKey: "task-dir",
      }).reason,
    ).toBe(REASON.PATH_NOT_ALLOWED);
  });

  it("M1c — the writer never runs when the lease refuses", () => {
    const { auth } = makeAuthority();
    const { token } = auth.issue({ paths: ["src/foo.js"], taskKey: "t", maxFiles: 1, maxLines: 10 });
    let ran = false;
    const out = auth.authorizeWrite(token, { path: "src/other.js", taskKey: "t" }, () => {
      ran = true;
      return "wrote";
    });
    expect(out.ok).toBe(false);
    expect(ran).toBe(false);
  });

  it("M2 — expired lease is refused", () => {
    const { auth, clock } = makeAuthority();
    const { token } = auth.issue({
      paths: ["src/foo.js"],
      taskKey: "task-exp",
      maxFiles: 1,
      maxLines: 10,
      ttlMs: 1000,
    });
    expect(auth.authorize(token, { path: "src/foo.js", lines: 1, taskKey: "task-exp" }).ok).toBe(true);
    clock.t += 1000; // now === expiresAt => expired
    const after = auth.authorize(token, { path: "src/foo.js", lines: 1, taskKey: "task-exp" });
    expect(after.ok).toBe(false);
    expect(after.reason).toBe(REASON.EXPIRED);
  });

  it("M3 — two concurrent leases on one path are refused; release frees it", () => {
    const { auth } = makeAuthority();
    const first = auth.issue({ paths: ["src/foo.js"], taskKey: "task-a", maxFiles: 1, maxLines: 5 });

    expect(() => auth.issue({ paths: ["src/foo.js"], taskKey: "task-b", maxFiles: 1, maxLines: 5 })).toThrow(
      REASON.PATH_CONFLICT,
    );

    // Overlap through a directory claim is also refused.
    expect(() => auth.issue({ paths: ["src/"], taskKey: "task-c", maxFiles: 1, maxLines: 5 })).toThrow(
      REASON.PATH_CONFLICT,
    );

    // A disjoint path is fine — exclusivity is per path, not global.
    expect(() => auth.issue({ paths: ["docs/other.js"], taskKey: "task-d", maxFiles: 1, maxLines: 5 })).not.toThrow();

    expect(auth.release(first.token).ok).toBe(true);
    expect(() => auth.issue({ paths: ["src/foo.js"], taskKey: "task-b", maxFiles: 1, maxLines: 5 })).not.toThrow();
  });

  it("M4 — every permitted write appears in the audit trail", () => {
    const { auth, audit } = makeAuthority();
    const { token, id } = auth.issue({
      paths: ["src/a.js", "src/b.js"],
      taskKey: "task-audit",
      maxFiles: 2,
      maxLines: 20,
    });

    auth.authorize(token, { path: "src/a.js", lines: 2, taskKey: "task-audit" });
    auth.authorize(token, { path: "src/b.js", lines: 4, taskKey: "task-audit" });
    auth.authorize(token, { path: "src/nope.js", lines: 1, taskKey: "task-audit" });

    const permitted = audit.filter((e) => e.type === "permitted");
    expect(permitted).toHaveLength(2);
    expect(permitted.map((e) => e.path).sort()).toEqual(["src/a.js", "src/b.js"]);
    expect(permitted.every((e) => e.leaseId === id)).toBe(true);
    expect(id).toMatch(/^lease-/);
    expect(permitted.every((e) => e.taskKey === "task-audit")).toBe(true);
    expect(permitted.every((e) => typeof e.at === "number")).toBe(true);

    // Denials are recorded too — an audit of allows alone cannot explain a stop.
    expect(audit.filter((e) => e.type === "denied")).toHaveLength(1);
    expect(audit.find((e) => e.type === "issued")).toBeTruthy();
    expect(auth.auditTrail()).toHaveLength(4);
  });

  it("M5 — tampered payload cannot raise its own budget", () => {
    const { auth } = makeAuthority();
    const { token } = auth.issue({ paths: ["src/foo.js"], taskKey: "t5", maxFiles: 1, maxLines: 2 });
    const [bodyB64, sig] = token.split(".");
    const payload = JSON.parse(Buffer.from(bodyB64, "base64url").toString("utf8"));
    payload.maxLines = 9999;
    const forgedBody = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
    const forged = `${forgedBody}.${sig}`;

    const out = auth.authorize(forged, { path: "src/foo.js", lines: 500, taskKey: "t5" });
    expect(out.ok).toBe(false);
    expect(out.reason).toBe(REASON.BAD_SIGNATURE);
  });

  it("M6 — task_key mismatch is refused", () => {
    const { auth } = makeAuthority();
    const { token } = auth.issue({ paths: ["src/foo.js"], taskKey: "right", maxFiles: 1, maxLines: 5 });
    const out = auth.authorize(token, { path: "src/foo.js", lines: 1, taskKey: "wrong" });
    expect(out.ok).toBe(false);
    expect(out.reason).toBe(REASON.TASK_KEY_MISMATCH);
  });

  it("M7 — path traversal is refused", () => {
    const { auth } = makeAuthority();
    const { token } = auth.issue({ paths: ["src/"], taskKey: "t7", maxFiles: 2, maxLines: 10 });
    const out = auth.authorize(token, {
      path: "src/../../etc/passwd",
      lines: 1,
      taskKey: "t7",
    });
    expect(out.ok).toBe(false);
    expect(out.reason).toBe(REASON.PATH_OUTSIDE_ROOT);
  });

  it("M8 — maxFiles and maxLines budgets are enforced", () => {
    const { auth } = makeAuthority();
    const { token } = auth.issue({
      paths: ["src/"],
      taskKey: "t8",
      maxFiles: 1,
      maxLines: 5,
    });

    expect(auth.authorize(token, { path: "src/a.js", lines: 2, taskKey: "t8" }).ok).toBe(true);
    // Second distinct file breaks maxFiles=1.
    expect(auth.authorize(token, { path: "src/b.js", lines: 1, taskKey: "t8" }).reason).toBe(REASON.MAX_FILES_EXCEEDED);
    // Same file again is allowed by file budget, but line budget now bites.
    const over = auth.authorize(token, { path: "src/a.js", lines: 4, taskKey: "t8" });
    expect(over.reason).toBe(REASON.MAX_LINES_EXCEEDED);

    const remaining = auth.authorize(token, { path: "src/a.js", lines: 3, taskKey: "t8" });
    expect(remaining.ok).toBe(true);
    expect(remaining.remaining).toEqual({ files: 0, lines: 0, ms: expect.any(Number) });
  });

  it("M9 — revoked lease is refused", () => {
    const { auth } = makeAuthority();
    const { token } = auth.issue({ paths: ["src/foo.js"], taskKey: "t9", maxFiles: 1, maxLines: 5 });
    expect(auth.authorize(token, { path: "src/foo.js", lines: 1, taskKey: "t9" }).ok).toBe(true);
    expect(auth.revoke(token).ok).toBe(true);
    const after = auth.authorize(token, { path: "src/foo.js", lines: 1, taskKey: "t9" });
    expect(after.ok).toBe(false);
    expect(after.reason).toBe(REASON.UNKNOWN);
    expect(auth.listActive()).toHaveLength(0);
  });

  it("M10 — a throwing audit sink cannot flip a decision", () => {
    const { auth } = makeAuthority({
      auditSink: () => {
        throw new Error("sink down");
      },
    });
    const { token } = auth.issue({ paths: ["src/foo.js"], taskKey: "t10", maxFiles: 1, maxLines: 5 });
    const ok = auth.authorize(token, { path: "src/foo.js", lines: 1, taskKey: "t10" });
    const denied = auth.authorize(token, { path: "src/other.js", lines: 1, taskKey: "t10" });
    expect(ok.ok).toBe(true);
    expect(denied.ok).toBe(false);
    // Failure is counted, not swallowed.
    expect(auth.auditErrorCount()).toBeGreaterThan(0);
  });

  it("G — refuses to construct without a secret or absolute root", () => {
    expect(() => new WriteLeaseAuthority({ root: ROOT })).toThrow(/secret is required/);
    expect(() => new WriteLeaseAuthority({ secret: SECRET, root: "relative/path" })).toThrow(/absolute path/);
  });

  it("G — issue rejects an out-of-root allowlist entry", () => {
    const { auth } = makeAuthority();
    expect(() => auth.issue({ paths: ["../escape.js"], taskKey: "g", maxFiles: 1, maxLines: 1 })).toThrow(
      /outside root/,
    );
  });
});
