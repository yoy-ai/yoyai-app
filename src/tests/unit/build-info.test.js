/**
 * Regression: deploy-lag visibility (2026-09-15)
 *
 * Context: the single biggest operational problem this week was that pushed
 * fixes were NEVER loaded — every running process executed code from before
 * the fixes, while tests/lint/CI stayed green. The user saw zero change.
 *
 * Fix: the app now records and DISPLAYS its own build identity (version +
 * git commit hash + drift vs origin/main) at startup, in telemetry, and in
 * the About toast. This test locks that in so deploy lag can never again be
 * invisible.
 */
import { describe, it, expect } from "vitest";
import { createRequire } from "module";
import fs from "fs";
import path from "path";

const require = createRequire(import.meta.url);
const ROOT = path.resolve(__dirname, "..", "..");
const buildInfo = require(path.join(ROOT, "runtime", "build-info.js"));

describe("build-info: running commit is visible", () => {
  it("exposes version, hash and branch", () => {
    const info = buildInfo.getBuildInfo();
    expect(typeof info.version).toBe("string");
    expect(info.version.length).toBeGreaterThan(0);
    expect(typeof info.hash).toBe("string");
    expect(info.hash.length).toBeGreaterThan(0);
    expect(typeof info.branch).toBe("string");
    expect(info.startedAt).toMatch(/\d{4}-\d{2}-\d{2}T/);
  });

  it("returns a stable (cached) identity across calls", () => {
    const a = buildInfo.getBuildInfo();
    const b = buildInfo.getBuildInfo();
    expect(a.hash).toBe(b.hash);
    expect(a.version).toBe(b.version);
    expect(a).toBe(b); // same cached object
  });

  it("formatBuildLine mentions version and hash", () => {
    const info = buildInfo.getBuildInfo();
    const line = buildInfo.formatBuildLine();
    expect(line).toContain("YOY v");
    expect(line).toContain(info.version);
    expect(line).toContain(info.hash);
  });

  it("drift warning appears IF AND ONLY IF the build is behind", () => {
    const info = buildInfo.getBuildInfo();
    const line = buildInfo.formatBuildLine();
    const behind = info.behind;
    if (behind != null && behind > 0) {
      expect(line).toContain("behind origin");
      expect(line).toContain(String(behind));
    } else {
      expect(line).not.toContain("behind origin");
    }
  });

  it("releaseTag is semver build metadata (vX.Y.Z+hash)", () => {
    expect(buildInfo.releaseTag()).toMatch(/^v\d+\.\d+\.\d+\+.+/);
  });
});

describe("build-info: wiring guard (no silent regression)", () => {
  const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

  it("main.js logs the build at startup (boot visibility; AME C188: build-identity extracted to src/main/whenready-boot-diag.js — guard extended main+module)", () => {
    const src = read("main.js");
    const orch = read("main/whenready-orchestrator.js");
    const mod = read("main/whenready-boot-diag.js");
    // wiring: diag module boots at startup — via main.js directly, or via the whenReady
    // orchestrator (AME C481: orchestration body → src/main/whenready-orchestrator.js;
    // C188 precedent — guard extended main+module)
    expect(
      src.includes('require("./main/whenready-boot-diag")') || orch.includes('require("./whenready-boot-diag")'),
    ).toBe(true);
    // visibility: build line lives in the module now (verbatim move from main.js)
    expect(mod).toContain("[BUILD]");
    expect(mod).toContain("formatBuildLine");
  });

  it("telemetry no longer hardcodes the stale release version", () => {
    const files = ["main.js", "chatroom/relay.js", "ai/engine.js", "tool-executor.js"];
    for (const rel of files) {
      const src = read(rel);
      expect(src).not.toContain('releaseVersion: "v1.5.86"');
    }
  });

  it("renderer About toast is dynamic (reads build info, not hardcoded)", () => {
    const src = read("renderer/js/ui-utilities.js");
    expect(src).toContain("getBuildInfo");
    expect(src).not.toContain("YOY v1.5.86 Your Personal AI Agent");
  });

  it("preload exposes getBuildInfo and an IPC handler exists", () => {
    expect(read("preload.js")).toContain("get-build-info");
    // Whitespace-tolerant on purpose: the handler is a multi-line
    // ipcMain.handle(\n  "get-build-info", ...) call after the 2026-11-24 QA
    // reformat — the guard is "a handler exists", not "it is one line".
    expect(read("ipc/qa-handlers.js")).toMatch(/ipcMain\.handle\(\s*"get-build-info"/);
  });
});
