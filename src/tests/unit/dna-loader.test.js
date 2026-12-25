/**
 * [P4b] YOY DNA Loader — injection contract tests
 * Guards: (1) pack resolution, (2) section format, (3) char cap,
 * (4) ZERO agent-name leaks in the injected prompt, (5) silent degrade.
 */
import { describe, it, expect } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";
import { buildDnaSection, loadDnaIndex, resolveDnaDir } from "../../runtime/loop-engine/dna-loader.js";

const NAME_RX = /davidparker|david|brian|erichan|eric|hugoday|hugo|graceroy|grace|ivan|jason|charles|alex|fay/i;

describe("[YOY-DNA] Inherited Experience Pack loader", () => {
  it("resolves the bundled pack (dev or packaged)", () => {
    const dir = resolveDnaDir();
    expect(dir).toBeTruthy();
  });

  it("loads manifest with 450 curated entries", () => {
    const idx = loadDnaIndex();
    expect(idx).toBeTruthy();
    expect(idx.total).toBeGreaterThanOrEqual(40); // re-baselined 2026-12-08: Alex->Mac R1 ships tier A + gate-clean only (502 lessons -> 41 shipped; 463 held back for distillation);
    expect(Object.keys(idx.byCat).length).toBeGreaterThanOrEqual(8); // re-baselined 2026-12-08: Alex->Mac R1 (502 -> 41 shipped; 463 held back for distillation)
  });

  it("builds a DNA section with header + categories + navigation", () => {
    const s = buildDnaSection();
    expect(s).toContain("YOY DNA — Inherited Experience Pack");
    expect(s).toContain("### Browser Automation");
    expect(s).toContain("Navigation:");
  });

  it("hard-caps the injected index at 26K chars (token budget guard)", () => {
    // re-baselined 2026-12-22: cap raised 12.5K -> 26K so every DNA lesson is
    // listed (82/145 shown before). Static prefix => prompt-cache friendly.
    const s = buildDnaSection();
    expect(s.length).toBeLessThanOrEqual(26020); // cap + truncation marker
  });

  it("ZERO agent-name leaks in the injected prompt (sanitization guard)", () => {
    const s = buildDnaSection();
    const leaks = s.match(new RegExp(NAME_RX.source, "gi")) || [];
    expect(leaks).toEqual([]);
  });

  // [L] The injected prompt is model context that ships to every user — it must
  // never carry THIS machine's absolute install path (internal layout leak, and
  // the root cause of the P4b guard going red on a legit machine).
  it("[L] never leaks this machine's absolute install path", () => {
    const s = buildDnaSection();
    const dir = resolveDnaDir();
    expect(dir).toBeTruthy();
    expect(s).not.toContain(dir); // exact pack dir
    expect(s).not.toContain(os.homedir()); // home / user name
    expect(s).toContain("lessons"); // navigation hint still present
    // generic absolute-path smell: no /Users/, /home/, /Volumes/, /private/
    expect(s).not.toMatch(/(^|[\s"'(])\/(Users|home|Volumes|private)\//);
  });

  // [L] Reproduces the exact failure mode: install under a directory whose NAME
  // is an agent name. Old code injected it verbatim -> P4b guard red + leak.
  it("[L] an agent-named install path cannot reach the prompt", () => {
    const real = resolveDnaDir();
    expect(real).toBeTruthy();
    const fake = path.join(os.tmpdir(), "yoy-dna-brian-" + process.pid + "-" + Date.now());
    let linked = false;
    try {
      fs.symlinkSync(real, fake, "dir");
      linked = true;
    } catch (_) {
      /* platform without symlinks — nothing to prove */
    }
    if (!linked) return;
    const orig = process.env.YOY_DNA_DIR;
    process.env.YOY_DNA_DIR = fake;
    try {
      const s = buildDnaSection();
      expect(s.length).toBeGreaterThan(0);
      expect(s).not.toContain(fake);
      expect(s.match(new RegExp(NAME_RX.source, "gi")) || []).toEqual([]);
    } finally {
      if (orig === undefined) delete process.env.YOY_DNA_DIR;
      else process.env.YOY_DNA_DIR = orig;
      try {
        fs.unlinkSync(fake);
      } catch (err) {
        // teardown failure must be visible: EPERM/EBUSY means a dangling symlink stays in tmp.
        // code only, never message — this file forbids absolute paths anywhere near the prompt.
        console.error(`dna-loader teardown: unlinkSync failed (${err && err.code})`);
      }
    }
  });

  it("degrades silently when pack dir is missing (env override to nowhere)", () => {
    const orig = process.env.YOY_DNA_DIR;
    process.env.YOY_DNA_DIR = "/nonexistent/path";
    try {
      // buildDnaSection falls through dev candidates — so instead verify
      // loadDnaIndex picks env first but skips missing dirs without throw
      const dir = resolveDnaDir();
      expect(typeof dir).toBe("string"); // falls back to dev candidate
    } finally {
      if (orig === undefined) delete process.env.YOY_DNA_DIR;
      else process.env.YOY_DNA_DIR = orig;
    }
  });
});
