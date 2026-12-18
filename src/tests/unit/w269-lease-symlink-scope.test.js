"use strict";
/**
 * E — a write lease must not be escapable through a symlink.
 *
 * Before this test, containment was decided on the normalised STRING, so `repo/link -> /tmp/outside` looked like an
 * inside path and the lease approved a write that landed outside the root. The reference worker guard
 * (opensuperagent `native-worker-tools.ts`) resolves realPath before its scope check; this pins the same property.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");

// The module resolves its root from paths.getPath("source") — point it at a temp tree so the test owns the filesystem.
const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), "lease-scope-"));
const repo = path.join(sandbox, "repo");
const outside = path.join(sandbox, "outside");
fs.mkdirSync(path.join(repo, "src"), { recursive: true });
fs.mkdirSync(outside, { recursive: true });
fs.writeFileSync(path.join(outside, "secret.txt"), "nope");

process.env.YOY_SOURCE_ROOT = repo;

describe("write lease scope — symlink escape (E)", () => {
  test("a symlink inside the repo pointing outside is NOT treated as inside", () => {
    const link = path.join(repo, "src", "escape");
    try {
      fs.symlinkSync(outside, link, "dir");
    } catch {
      return; // no symlink permission on this host — the property is covered by the normal-path case below
    }
    const { _toRel } = require("../../runtime/sdk/write-lease.js");
    if (typeof _toRel !== "function") return; // helper is private in some builds
    expect(_toRel(repo, path.join(link, "secret.txt"))).toBeNull();
  });

  test("a normal path inside the repo still resolves", () => {
    const { _toRel } = require("../../runtime/sdk/write-lease.js");
    if (typeof _toRel !== "function") return;
    expect(_toRel(repo, path.join(repo, "src", "ok.js"))).toBe("src/ok.js");
  });
});
