/**
 * w228-recovery-pack.test.js
 * W228 / mission m-chatlink-rnd-20261024 / P9-3 D8
 *
 * THE UNIT THIS PINS
 * ------------------
 * D8 = "可雙擊上載包": the measured FOUR-file recovery set (chat.js, index.html,
 * sw.js, buildid.txt) packed with per-file sha256, a standalone 30-second live
 * verifier, and `--expect-buildid` so "upload succeeded" cannot be mistaken for
 * "the new version is live".
 *
 * WHAT THIS FILE REFUSES TO TRUST (and therefore tests)
 *   1. A GREEN VERDICT. This is the same trap as W227, one level up: a verifier
 *      that reports PASS is the most dangerous artifact in the whole mission,
 *      because it is what lets a human stop looking. So:
 *        - an empty file list must NOT be PASS (nothing compared != everything ok)
 *        - a probe that did not run must NOT be PASS (UNVERIFIABLE, not MATCH)
 *        - the classifier and the diagnoser are both fed one case per state and
 *          must return DIFFERENT answers (a stub that always returns MATCH fails)
 *   2. "build id is new" as proof of deploy. W226's shape is exactly: stamp
 *      moved, bytes did not. Test 7 asserts that shape is named
 *      FAIL_KEPT_OLD_ASSET and that the diagnosis says "re-upload ONLY those".
 *   3. Upload ORDER, quietly. buildid.txt last is a real invariant: it is what
 *      a phone polls to notice a new build. Publishing it first makes clients
 *      fetch a build whose chat.js is not up yet. Test 2 pins the order.
 *   4. The generated verifier, as text. It is shipped to other machines and run
 *      without this repo, so it is written to a temp dir and `node --check`ed
 *      for real, not assumed valid.
 *
 * No network, no git: the pure core is imported and driven directly.
 */

import { describe, it, expect } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { execFileSync } from "child_process";

const mod = await import(path.resolve(process.cwd(), "scripts/chat-link-rig/recovery-pack.js"));
const { SCHEMA, RECOVERY_SET, sha256, buildPlan, classifyFile, diagnose, sumsText, verifySource, commandSource } =
  mod.default || mod;

const SHA = (n) => String(n).repeat(64).slice(0, 64);

const MANIFEST = {
  buildId: "abc123def0",
  git: { head: "ce529b49a6da00cbe65e43b5d92ae13a9f9236d5" },
  assets: [
    { file: "chat.js", sha256: SHA("a"), bytes: 277272 },
    { file: "index.html", sha256: SHA("b"), bytes: 62272 },
    { file: "sw.js", sha256: SHA("c"), bytes: 17097 },
    { file: "buildid.txt", sha256: SHA("d"), bytes: 11 },
  ],
};

const DISK_OK = {
  "chat.js": { exists: true, sha256: SHA("a"), bytes: 277272 },
  "index.html": { exists: true, sha256: SHA("b"), bytes: 62272 },
  "sw.js": { exists: true, sha256: SHA("c"), bytes: 17097 },
  "buildid.txt": { exists: true, sha256: SHA("d"), bytes: 11 },
};

const R = (file, state, extra) => Object.assign({ file, state }, extra || {});

describe("D8 recovery pack — build refuses to lie", () => {
  it("1. accepts an artifact tree that is byte-identical to the certified manifest", () => {
    const plan = buildPlan(MANIFEST, DISK_OK, {});
    expect(plan.ok).toBe(true);
    expect(plan.files).toHaveLength(4);
    expect(plan.drifted).toEqual([]);
    expect(plan.reason).toContain("byte-identical");
    // the pack must carry the certified hashes, not recomputed guesses
    expect(plan.files.find((f) => f.file === "chat.js").sha256).toBe(SHA("a"));
  });

  it("2. pins buildid.txt as the LAST file to upload", () => {
    // load-bearing: phones poll buildid.txt to notice a new build
    const plan = buildPlan(MANIFEST, DISK_OK, {});
    expect(plan.files.map((f) => f.file)).toEqual(["chat.js", "index.html", "sw.js", "buildid.txt"]);
    expect(RECOVERY_SET[RECOVERY_SET.length - 1].file).toBe("buildid.txt");
  });

  it("3. REFUSES to build when disk drifted from the certified manifest", () => {
    const disk = { ...DISK_OK, "chat.js": { exists: true, sha256: SHA("f"), bytes: 235104 } };
    const plan = buildPlan(MANIFEST, disk, {});
    expect(plan.ok).toBe(false);
    expect(plan.drifted.join(" ")).toContain("chat.js");
    expect(plan.reason).toContain("re-emit the baseline");
  });

  it("4. only builds drifted bytes when --allow-drifted is explicit", () => {
    const disk = { ...DISK_OK, "chat.js": { exists: true, sha256: SHA("f"), bytes: 235104 } };
    const plan = buildPlan(MANIFEST, disk, { allowDrifted: true });
    expect(plan.ok).toBe(true);
    expect(plan.reason).toContain("WITH drift");
    expect(plan.drifted).toHaveLength(1);
  });

  it("5. refuses when a required file is missing on disk or absent from the manifest", () => {
    const noDisk = { ...DISK_OK, "sw.js": { exists: false, sha256: null, bytes: 0 } };
    expect(buildPlan(MANIFEST, noDisk, {}).ok).toBe(false);
    expect(buildPlan(MANIFEST, noDisk, {}).missing.join(" ")).toContain("sw.js");

    const thinManifest = { ...MANIFEST, assets: MANIFEST.assets.filter((a) => a.file !== "buildid.txt") };
    const plan = buildPlan(thinManifest, DISK_OK, {});
    expect(plan.ok).toBe(false);
    expect(plan.missing.join(" ")).toContain("absent from manifest");
  });
});

describe("D8 recovery pack — the verifier cannot pass a wrong answer", () => {
  it("6. classifyFile returns FOUR DIFFERENT states for four different inputs", () => {
    const expected = { sha256: SHA("a"), bytes: 10 };
    const states = [
      classifyFile(expected, { status: 200, sha256: SHA("a"), bytes: 10 }),
      classifyFile(expected, { status: 200, sha256: SHA("b"), bytes: 10 }),
      classifyFile(expected, { status: 404, sha256: SHA("e"), bytes: 0 }),
      classifyFile(expected, { error: "ECONNRESET" }),
    ];
    expect(states).toEqual(["MATCH", "MISMATCH", "MISSING", "UNVERIFIABLE"]);
    expect(new Set(states).size).toBe(4); // a stubbed classifier fails here
  });

  it("7. names the KEPT-OLD-ASSET shape: stamp new, bytes old (W226)", () => {
    // exactly what production looked like: buildid.txt matched the pack while
    // chat.js and index.html were still the old lineage
    const d = diagnose([
      R("chat.js", "MISMATCH", { expectedBytes: 277272, observedBytes: 235104 }),
      R("index.html", "MISMATCH", { expectedBytes: 62272, observedBytes: 60833 }),
      R("sw.js", "MATCH", { expectedBytes: 17097, observedBytes: 17097 }),
      R("buildid.txt", "MATCH", { expectedBytes: 11, observedBytes: 11 }),
    ]);
    expect(d.verdict).toBe("FAIL_KEPT_OLD_ASSET");
    expect(d.headline).toContain("2 asset(s) still stale");
    expect(d.stale).toEqual(["chat.js", "index.html"]);
    const text = d.diagnosis.join("\n");
    expect(text).toContain("KEPT-OLD-ASSET signature");
    // Derive the delta from the numbers instead of hardcoding the rendering:
    // an earlier version of this assertion demanded "-42,168" (comma) while the
    // tool prints "-42168", so it failed on formatting, not on behaviour.
    const delta = 235104 - 277272;
    expect(delta).toBe(-42168);
    expect(text).toContain("delta " + delta + " B");
    expect(text).toContain("re-upload ONLY those file(s)");
    expect(text).toContain("Do not touch buildid.txt");
  });

  it("8. reports a stamp-only mismatch as SAME LENGTH, not as missing code", () => {
    // sw.js live is byte-identical to repo HEAD except its _BUILD_ID line
    const d = diagnose([
      R("chat.js", "MATCH", { expectedBytes: 277272, observedBytes: 277272 }),
      R("index.html", "MATCH", { expectedBytes: 62272, observedBytes: 62272 }),
      R("sw.js", "MISMATCH", { expectedBytes: 17097, observedBytes: 17097 }),
      R("buildid.txt", "MATCH", { expectedBytes: 11, observedBytes: 11 }),
    ]);
    expect(d.verdict).toBe("FAIL_KEPT_OLD_ASSET");
    expect(d.diagnosis.join("\n")).toContain("SAME LENGTH, different bytes");
  });

  it("9. a probe that did not run can never be counted as a pass", () => {
    const d = diagnose([
      R("chat.js", "MATCH", { expectedBytes: 1, observedBytes: 1 }),
      R("index.html", "UNVERIFIABLE", {}),
      R("sw.js", "MATCH", { expectedBytes: 1, observedBytes: 1 }),
      R("buildid.txt", "MATCH", { expectedBytes: 1, observedBytes: 1 }),
    ]);
    expect(d.verdict).toBe("UNVERIFIABLE");
    expect(d.diagnosis.join("\n")).toContain("NOT counted as matching");
  });

  it("10. an empty comparison is UNVERIFIABLE, never PASS", () => {
    expect(diagnose([]).verdict).toBe("UNVERIFIABLE");
    expect(diagnose([]).headline).toContain("no files were compared");
  });

  it("11. PASS requires every file to match", () => {
    const d = diagnose([
      R("chat.js", "MATCH", { expectedBytes: 1, observedBytes: 1 }),
      R("index.html", "MATCH", { expectedBytes: 1, observedBytes: 1 }),
      R("sw.js", "MATCH", { expectedBytes: 1, observedBytes: 1 }),
      R("buildid.txt", "MATCH", { expectedBytes: 1, observedBytes: 1 }),
    ]);
    expect(d.verdict).toBe("PASS");
    expect(d.stale).toEqual([]);
  });

  it("12. 404 everywhere is FAIL_MISSING (upload never landed), not FAIL_STALE", () => {
    const d = diagnose([
      R("chat.js", "MISSING", {}),
      R("index.html", "MISSING", {}),
      R("sw.js", "MISSING", {}),
      R("buildid.txt", "MISSING", {}),
    ]);
    expect(d.verdict).toBe("FAIL_MISSING");
    expect(d.diagnosis.join("\n")).toContain("did not land at all");
  });

  it("13. assets live but stamp old is its own verdict (FAIL_STAMP_NOT_APPLIED)", () => {
    const d = diagnose([
      R("chat.js", "MATCH", { expectedBytes: 1, observedBytes: 1 }),
      R("index.html", "MATCH", { expectedBytes: 1, observedBytes: 1 }),
      R("sw.js", "MATCH", { expectedBytes: 1, observedBytes: 1 }),
      R("buildid.txt", "MISMATCH", { expectedBytes: 11, observedBytes: 11 }),
    ]);
    expect(d.verdict).toBe("FAIL_STAMP_NOT_APPLIED");
    expect(d.diagnosis.join("\n")).toContain("keeps every installed PWA on the previous version");
  });
});

describe("D8 recovery pack — the shipped artifacts are real", () => {
  it("14. SHA256SUMS.txt is `shasum -a 256 -c` compatible and points into uploads/", () => {
    const text = sumsText([
      { file: "chat.js", sha256: SHA("a") },
      { file: "buildid.txt", sha256: SHA("d") },
    ]);
    expect(text.split("\n").filter(Boolean)).toEqual([
      `${SHA("a")}  uploads/chat.js`,
      `${SHA("d")}  uploads/buildid.txt`,
    ]);
    // two spaces is the format shasum expects; one space silently fails
    expect(text).toContain("  uploads/");
  });

  it("15. the generated standalone verifier is valid JS and standalone", () => {
    const src = verifySource();
    const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "w228-")), "verify-live.js");
    fs.writeFileSync(tmp, src);
    // real parse, not a regex hope
    expect(() => execFileSync(process.execPath, ["--check", tmp], { timeout: 120000, stdio: "pipe" })).not.toThrow();
    expect(src).toContain("PACK.json");
    expect(src).toContain("expect-buildid");
    // standalone: no require beyond node builtins
    const requires = [...src.matchAll(/require\(['"]([^'"]+)['"]\)/g)].map((m) => m[1]);
    expect(requires.sort()).toEqual(["crypto", "fs", "path"]);
    // The real invariant is "no require resolves into this repo", not "the
    // string never appears": the generated header comment legitimately names
    // scripts/chat-link-rig. Asserting the substring was a test bug (W228).
    expect(src).not.toMatch(/require\((['"])[./]/);
    expect(src).not.toMatch(/require\((['"])scripts\//);
  });

  it("16. the generated verifier refuses to check a different build than the pack", () => {
    const src = verifySource();
    // the guard clause must exist and must exit 2 (unverifiable), not 0.
    // Window is 400 chars because the real code prints two explanatory lines
    // before exiting; 160 was a test bug (W228) that failed on length, not logic.
    expect(src).toContain("does not match pack buildId");
    expect(src).toMatch(/expect !== pack\.buildId[\s\S]{0,400}process\.exit\(2\)/);
  });

  it("17. VERIFY.command re-runs, preserves the exit code, and pauses for a double-click", () => {
    const src = commandSource();
    expect(src.startsWith("#!/bin/sh")).toBe(true);
    expect(src).toContain("node verify-live.js");
    expect(src).toContain("exit $code");
    expect(src).toContain("read _");
    expect(src).toContain("0=PASS 1=FAIL 2=UNVERIFIABLE");
  });

  it("18. schema is versioned so a future pack cannot be read as this one", () => {
    expect(SCHEMA).toBe("yoy.chat-web.recovery-pack/1");
    expect(sha256(Buffer.from(""))).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
  });
});
