"use strict";

/**
 * T2-BM - a lease minted in another process must still work.
 *
 * The dispatcher mints a lease on the worker's host and drops the token in support/lease.json. The
 * worker's app then presents it. But `_active` is per-process in-memory state, so the token verified and
 * was still refused:
 *
 *   [write-lease] DENIED LEASE_UNKNOWN: lease lease-mwin0y2l-1 is not active
 *
 * That made cross-process delegation - the entire reason the dispatcher exists - impossible. The
 * signature is the security boundary: HMAC over a payload carrying its own paths, task key, budgets and
 * expiry. So a verified, unexpired token is adopted locally and the same limits are enforced.
 *
 * What must NOT weaken: a forged token, an expired token, a task-key mismatch, a path outside the
 * payload's claims, and the line/file budgets.
 */

const assert = require("assert");
const path = require("path");
const { WriteLeaseAuthority, REASON } = require(path.join(__dirname, "../../runtime/sdk/write-lease.js"));

const ROOT = "/tmp/t2bm-root";
const SECRET = "t2bm-secret-0123456789abcdef";

function issuerAndWorker() {
  // Two authorities with the same secret and root behave like the dispatcher process and the app process.
  const issuer = new WriteLeaseAuthority({ secret: SECRET, root: ROOT });
  const worker = new WriteLeaseAuthority({ secret: SECRET, root: ROOT });
  return { issuer, worker };
}

describe("t2bm cross-process lease adoption", () => {
  it("a token minted by ANOTHER authority is accepted (this is the bug that was fixed)", () => {
    const { issuer, worker } = issuerAndWorker();
    const { token } = issuer.issue({ paths: ["src/a.js"], taskKey: "t-1", maxFiles: 1, maxLines: 20 });
    const verdict = worker.authorize(token, { path: path.join(ROOT, "src/a.js"), lines: 3, taskKey: "t-1" });
    assert.strictEqual(verdict.ok, true, JSON.stringify(verdict));
  });

  it("adoption is audited, so a cross-process write is visible afterwards", () => {
    const { issuer, worker } = issuerAndWorker();
    const { token } = issuer.issue({ paths: ["src/b.js"], taskKey: "t-2" });
    worker.authorize(token, { path: path.join(ROOT, "src/b.js"), lines: 1, taskKey: "t-2" });
    const types = worker.auditTrail().map((e) => e.type);
    assert.ok(types.includes("adopted"), "must record the adoption");
    assert.ok(types.includes("permitted"), "must record the write");
  });

  it("an adopted lease keeps its line budget", () => {
    const { issuer, worker } = issuerAndWorker();
    const { token } = issuer.issue({ paths: ["src/c.js"], taskKey: "t-3", maxLines: 10 });
    assert.strictEqual(
      worker.authorize(token, { path: path.join(ROOT, "src/c.js"), lines: 8, taskKey: "t-3" }).ok,
      true,
    );
    const second = worker.authorize(token, { path: path.join(ROOT, "src/c.js"), lines: 8, taskKey: "t-3" });
    assert.strictEqual(second.ok, false);
    assert.strictEqual(second.reason, REASON.MAX_LINES_EXCEEDED);
  });

  it("an expired token is still refused, adoption or not", () => {
    let now = 1_700_000_000_000;
    const issuer = new WriteLeaseAuthority({ secret: SECRET, root: ROOT, clock: () => now });
    const worker = new WriteLeaseAuthority({ secret: SECRET, root: ROOT, clock: () => now });
    const { token } = issuer.issue({ paths: ["src/d.js"], taskKey: "t-4", ttlMs: 1000 });
    now += 5000; // past expiry, in both processes
    const verdict = worker.authorize(token, { path: path.join(ROOT, "src/d.js"), lines: 1, taskKey: "t-4" });
    assert.strictEqual(verdict.ok, false);
    assert.strictEqual(verdict.reason, REASON.EXPIRED);
  });

  it("a different secret cannot mint an acceptable token", () => {
    const issuer = new WriteLeaseAuthority({ secret: "another-secret-xxxxxxxxxxxx", root: ROOT });
    const worker = new WriteLeaseAuthority({ secret: SECRET, root: ROOT });
    const { token } = issuer.issue({ paths: ["src/e.js"], taskKey: "t-5" });
    const verdict = worker.authorize(token, { path: path.join(ROOT, "src/e.js"), lines: 1, taskKey: "t-5" });
    assert.strictEqual(verdict.ok, false);
    assert.strictEqual(verdict.reason, REASON.BAD_SIGNATURE);
  });

  it("adoption still enforces the payload's path claims and task key", () => {
    const { issuer, worker } = issuerAndWorker();
    const { token } = issuer.issue({ paths: ["src/f.js"], taskKey: "t-6" });

    const wrongPath = worker.authorize(token, { path: path.join(ROOT, "src/other.js"), lines: 1, taskKey: "t-6" });
    assert.strictEqual(wrongPath.ok, false);
    assert.strictEqual(wrongPath.reason, REASON.PATH_NOT_ALLOWED);

    const wrongKey = worker.authorize(token, { path: path.join(ROOT, "src/f.js"), lines: 1, taskKey: "t-other" });
    assert.strictEqual(wrongKey.ok, false);
    assert.strictEqual(wrongKey.reason, REASON.TASK_KEY_MISMATCH);
  });
});
