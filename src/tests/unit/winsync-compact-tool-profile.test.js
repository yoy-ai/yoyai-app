/**
 * [win-sync w1140] Compact tool profile — DEFAULT OFF.
 *
 * Live diagnosis (2026-12-01, 3B): ~79 schemas ⇒ the model narrates a hallucinated tool failure instead of
 * emitting the call (one model call, zero tool rounds). 12 schemas ⇒ clean call in 2.2s. This is a pure FILTER:
 * it must never re-add a tool, and it must be off unless a lane explicitly opts in.
 */
import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const require_ = createRequire(import.meta.url);
const { applyCompactToolProfile, COMPACT_TOOLS } = require_(path.join(ROOT, "src/runtime/sdk/compact-tool-profile.js"));

const fake = Object.fromEntries(
  [
    "read_file",
    "save_file",
    "memory_read",
    "web_search",
    "create_document",
    "read_qrcode",
    "yoy_health_check",
    // noise that must NOT survive
    "automate_desktop",
    "browser_navigate",
    "git_commit",
    "generate_video",
    "shell_exec",
  ].map((n) => [n, { name: n }]),
);

describe("the compact profile is a filter, not a wish list", () => {
  it("keeps only the core", () => {
    const out = applyCompactToolProfile(fake, { info() {} });
    expect(Object.keys(out).sort()).toEqual(
      [
        "create_document",
        "memory_read",
        "read_file",
        "read_qrcode",
        "save_file",
        "web_search",
        "yoy_health_check",
      ].sort(),
    );
  });

  it("never invents a tool that was not in the input", () => {
    const out = applyCompactToolProfile({ read_file: {} }, { info() {} });
    expect(Object.keys(out)).toEqual(["read_file"]);
  });

  it("leaves the caller's object untouched", () => {
    const before = Object.keys(fake).length;
    applyCompactToolProfile(fake, { info() {} });
    expect(Object.keys(fake).length).toBe(before);
  });

  it("a broken logger cannot break the filter (and is counted)", () => {
    const { _profileLogFailures } = require_(path.join(ROOT, "src/runtime/sdk/compact-tool-profile.js"));
    const started = _profileLogFailures();
    const out = applyCompactToolProfile(fake, {
      info() {
        throw new Error("logger exploded");
      },
    });
    expect(Object.keys(out).length).toBeGreaterThan(0);
    expect(_profileLogFailures()).toBe(started + 1);
  });

  it("contains no lazy/meta tool (a 3B cannot use meta-tool indirection)", () => {
    for (const n of ["automate_desktop", "automate_browser", "email", "calendar", "coding", "block_run"]) {
      expect(COMPACT_TOOLS.has(n), `${n} must not be in the compact profile`).toBe(false);
    }
  });
});

describe("wiring: off by default", () => {
  const src = readFileSync(path.join(ROOT, "src/runtime/sdk/toolset-bootstrap.js"), "utf8");

  it("only applies when security.toolProfile or YOY_TOOL_PROFILE says compact", () => {
    expect(src).toMatch(/security\.toolProfile\)\s*\|\|\s*process\.env\.YOY_TOOL_PROFILE/);
    expect(src).toMatch(/if \(_toolProfile === "compact"\)/);
  });

  it("is applied to the assembled toolset, not to the tier selection", () => {
    const i = src.indexOf("applyToolResultOffloadWrap");
    const j = src.indexOf("applyCompactToolProfile");
    expect(i).toBeGreaterThan(-1);
    expect(j).toBeGreaterThan(i);
  });
});
