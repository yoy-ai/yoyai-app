// ops-security-defaults-3boot-witness.test.js — the 3-boot witness script itself must not lie.
//
// WHY (2026-11-26, row drain:pr4649-testnames):
// PR #4649 ships ops/security-defaults-3boot.js — a reproducible witness that a
// camera:false config is no longer rewritten every boot. The underlying defect is
// already pinned by security-defaults-boot-rewrite.test.js and
// security-defaults-boot-idempotence.test.js (real whenreadyBootConfig chain).
// But NOTHING guarded the witness script itself. An unguarded guard is a comment:
// if the script's contract drifts (wrong mode, silent crash, missing JSON fields,
// or a boot that starts reporting saves>0 again), every future gate that trusts
// it inherits the lie.
//
// CONTRACT asserted here (real process, real repo, real config file — no mocks
// of the code under test):
//   init  -> exit 0, one JSON line with mode:"init", camera, configPath, mtimeMs, sha256
//   boot  -> separate node process, exit 0, one JSON line with
//            mode:"boot", saves, mtimeBefore, mtimeAfter, mtimeChanged, sha256, camera
//   3 boots on a camera:false data root -> saves===0 AND mtimeChanged===false AND
//            sha256 identical across all three boots AND camera stays false.
//   The repo is never written; only the temp data root is.
//
// RED on base: on the merge-base the script does not exist -> every spawn fails -> red.
// GREEN on head: script present and honest.

import { describe, it, expect } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

const ROOT = path.resolve(__dirname, "..", "..", "..");
const SCRIPT = path.join(ROOT, "ops", "security-defaults-3boot.js");

const runScript = (args) => {
  const res = spawnSync("node", [SCRIPT, ...args], { encoding: "utf8" });
  return {
    status: res.status,
    stdout: res.stdout ? res.stdout.trim() : "",
    stderr: res.stderr ? res.stderr.trim() : "",
  };
};

const oneJson = (stdout) => JSON.parse(stdout.split("\n").filter(Boolean).pop());

function freshRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "w4649-"));
}

describe("ops/security-defaults-3boot.js witness contract", () => {
  it("the script ships on this branch (RED on base: file absent)", () => {
    expect(fs.existsSync(SCRIPT)).toBe(true);
  });

  it("init: creates a camera:false config and prints a complete witness line", () => {
    const root = freshRoot();
    const r = runScript(["init", root, "--camera=false", `--repo=${ROOT}`]);
    expect(r.status).toBe(0);
    const j = oneJson(r.stdout);
    expect(j.mode).toBe("init");
    expect(j.camera).toBe(false);
    expect(typeof j.configPath).toBe("string");
    expect(fs.existsSync(j.configPath)).toBe(true);
    expect(j.sha256).toMatch(/^[0-9a-f]{8,}$/);
    expect(typeof j.mtimeMs).toBe("number");
  });

  it("boot 1: reports the JSON envelope (mode/saves/mtime fields/camera)", () => {
    const root = freshRoot();
    runScript(["init", root, "--camera=false", `--repo=${ROOT}`]);
    const r = runScript(["boot", root, `--repo=${ROOT}`]);
    expect(r.status).toBe(0);
    const j = oneJson(r.stdout);
    expect(j.mode).toBe("boot");
    expect(j.saves).toBe(0);
    expect(typeof j.mtimeBefore).toBe("number");
    expect(typeof j.mtimeAfter).toBe("number");
    expect(j.mtimeChanged).toBe(false);
    expect(j.camera).toBe(false);
  });

  it("3 separate boots: zero saves, mtime never changes, sha256 identical, camera stays false", () => {
    const root = freshRoot();
    runScript(["init", root, "--camera=false", `--repo=${ROOT}`]);
    const shas = [];
    for (let i = 1; i <= 3; i++) {
      const r = runScript(["boot", root, `--repo=${ROOT}`]);
      expect(r.status).toBe(0);
      const j = oneJson(r.stdout);
      expect(j.saves).toBe(0);
      expect(j.mtimeChanged).toBe(false);
      expect(j.camera).toBe(false);
      shas.push(j.sha256);
    }
    expect(new Set(shas).size).toBe(1);
  });
});
