/**
 * [C775] guard-drift auto re-pin (Option A) — end-to-end in a temp git repo.
 *
 * Boss 2026-12-22: re-pinning a byte/geometry guard used to mean hand-editing a
 * number in a guard test on every sanctioned source change (the "drift tax").
 * The detector now EMITS the re-pin patch for values it can prove:
 *   - a guard literal equal to the PRE-change source value (git show base:src)
 *     that occurs EXACTLY ONCE in that guard file
 *   - a __pins__/<name>.json snapshot matching the pre-change triple
 *
 * Default stays strict: dry run (patch printed, exit 1).
 * GUARD_DRIFT_FIX=1 applies in place. CI never sets it.
 *
 * Covers:
 *  1. dry run prints the patch, writes nothing, exit 1
 *  2. GUARD_DRIFT_FIX=1 re-pins the byte literal → exit 0, detector clean after
 *  3. ambiguous literal (number twice in the guard) → skipped, exit 1
 *  4. snapshot pin JSON matching the old triple → rewritten
 */

import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const DETECTOR = path.join(process.cwd(), "scripts", "guard-drift-check.cjs");

function sh(repo, cmd) {
  return execFileSync("bash", ["-c", cmd], { timeout: 120000, cwd: repo, encoding: "utf8" });
}

function runDetector(repo, env = {}) {
  return spawnSync("node", [DETECTOR], {
    timeout: 120000,
    cwd: repo,
    encoding: "utf8",
    env: { ...process.env, GUARD_DRIFT_BASE: "main", ...env },
  });
}

const V1 = "export const v1 = 1;\n";
const V2 = "export const v2 = 2; // changed\n";
const B1 = Buffer.byteLength(V1, "utf8");

function makeRepo() {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "c775-repin-"));
  sh(repo, "git init -q && git config user.email t@t && git config user.name t");
  fs.mkdirSync(path.join(repo, "src", "tests", "unit"), { recursive: true });
  fs.writeFileSync(path.join(repo, "src", "widget.js"), V1);
  fs.writeFileSync(
    path.join(repo, "src", "tests", "unit", "r99-widget-pin.test.js"),
    [
      'import { readFileSync } from "node:fs";',
      'import { it, expect } from "vitest";',
      'const src = readFileSync(new URL("../widget.js", import.meta.url), "utf8");',
      'it("pins widget.js bytes", () => {',
      `  expect(Buffer.byteLength(src)).toBe(${B1});`,
      "});",
    ].join("\n"),
  );
  sh(repo, "git add -A && git commit -qm base && git branch -M main && git checkout -qb feat");
  fs.writeFileSync(path.join(repo, "src", "widget.js"), V2);
  sh(repo, "git add -A && git commit -qm touch-src");
  return repo;
}

describe("[C775] guard-drift auto re-pin", () => {
  let repo;
  beforeEach(() => {
    repo = makeRepo();
  });
  afterEach(() => {
    fs.rmSync(repo, { recursive: true, force: true });
  });

  const guardPath = () => path.join(repo, "src", "tests", "unit", "r99-widget-pin.test.js");

  it("dry run prints the re-pin patch, writes nothing, exit 1", () => {
    const before = fs.readFileSync(guardPath(), "utf8");
    const r = runDetector(repo);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/auto re-pin patch/);
    expect(r.stderr).toMatch(new RegExp(`\\(${Buffer.byteLength(V2, "utf8")}\\)`));
    expect(fs.readFileSync(guardPath(), "utf8")).toBe(before);
  });

  it("GUARD_DRIFT_FIX=1 re-pins the byte literal → exit 0, then clean", () => {
    const r = runDetector(repo, { GUARD_DRIFT_FIX: "1" });
    expect(r.status).toBe(0);
    expect(fs.readFileSync(guardPath(), "utf8")).toMatch(new RegExp(`toBe\\(${Buffer.byteLength(V2, "utf8")}\\)`));
    expect(runDetector(repo).status).toBe(0);
  });

  it("ambiguous literal (same number twice) is skipped, exit 1", () => {
    sh(repo, "git checkout -q main");
    fs.writeFileSync(
      guardPath(),
      [
        'import { readFileSync } from "node:fs";',
        'import { it, expect } from "vitest";',
        'const src = readFileSync(new URL("../widget.js", import.meta.url), "utf8");',
        `const NOTE = ${B1}; // same number twice on purpose`,
        'it("pins widget.js bytes", () => {',
        `  expect(Buffer.byteLength(src)).toBe(${B1});`,
        "});",
      ].join("\n"),
    );
    sh(repo, "git add -A && git commit -qm ambiguous && git checkout -qb feat2 main");
    fs.writeFileSync(path.join(repo, "src", "widget.js"), "export const v3 = 3; // again\n");
    sh(repo, "git add -A && git commit -qm touch-again");
    const r = runDetector(repo, { GUARD_DRIFT_FIX: "1" });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/ambiguous/);
    expect(fs.readFileSync(guardPath(), "utf8")).toMatch(new RegExp(`toBe\\(${B1}\\)`));
  });

  it("snapshot pin JSON matching the old triple is rewritten", () => {
    const pinsDir = path.join(repo, "src", "tests", "unit", "__pins__");
    fs.mkdirSync(pinsDir, { recursive: true });
    fs.writeFileSync(
      path.join(pinsDir, "r99-widget.json"),
      JSON.stringify(
        {
          bytes: B1,
          lines: 1,
          sha256: crypto.createHash("sha256").update(V1, "utf8").digest("hex"),
        },
        null,
        2,
      ) + "\n",
    );
    sh(repo, "git add -A && git commit -qm snapshot");
    const r = runDetector(repo, { GUARD_DRIFT_FIX: "1" });
    const j = JSON.parse(fs.readFileSync(path.join(pinsDir, "r99-widget.json"), "utf8"));
    expect(j.bytes).toBe(Buffer.byteLength(V2, "utf8"));
    expect(j.sha256).toBe(crypto.createHash("sha256").update(V2, "utf8").digest("hex"));
    expect(r.status).toBe(0);
  });
});
