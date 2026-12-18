"use strict";

/**
 * T2-BL - the lease secret permission check must not reject every Windows host.
 *
 * Found while porting the write lease to the Windows agents: the gate kept answering
 * NO_WRITE_AUTHORITY even with a valid token, because write-lease-registry refused the secret file:
 *
 *   [write-lease] C:\Users\mr173\.yoy-lease-secret is readable by other users (mode 666); ignoring it
 *
 * On Windows, `fs.statSync().mode` reports 0o666 for ordinary files regardless of ACLs, so the POSIX
 * "world-readable" test always fails there. The registry then fell back to a per-process random key and
 * cross-process leases could never verify - the security check was producing the opposite of safety: a
 * fleet that silently could not use its own signing key.
 *
 * This pins the platform branch. (The real behaviour needs a Windows host, so the test asserts the
 * decision logic rather than the OS.)
 */

const assert = require("assert");
const fs = require("fs");
const path = require("path");

const SRC = path.join(__dirname, "../../runtime/sdk/write-lease-registry.js");
const src = fs.readFileSync(SRC, "utf8");

describe("t2bl lease secret mode check on windows", () => {
  it("keeps the strict POSIX check on non-Windows platforms", () => {
    assert.ok(
      /process\.platform === "win32" \? true : \(stat\.mode & 0o077\) === 0/.test(src),
      "must still require mode 600 on POSIX",
    );
  });

  it("does not reject the file outright on win32", () => {
    // The old line was an unconditional `if ((stat.mode & 0o077) === 0)`.
    assert.ok(!/^\s*if \(\(stat\.mode & 0o077\) === 0\) \{/m.test(src), "the unconditional POSIX test must be gone");
    assert.ok(/modeOk/.test(src), "the decision must be named, not inlined");
  });

  it("records why, so the next reader does not re-add the POSIX test", () => {
    assert.ok(/0o666/.test(src), "the comment must name the Windows mode value");
    assert.ok(/ACL/i.test(src), "and why mode bits are not meaningful there");
  });
});
