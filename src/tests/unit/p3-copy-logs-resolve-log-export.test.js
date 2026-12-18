// p3-copy-logs-resolve-log-export.test.js — acceptance for OPS test-infra:p3-copy-logs-fixture-fs-mismatch.
//
// The defect was not in the product: it was that the product's decision was unreachable from a test. copy-logs
// resolved {dataDir}/system/logs/main.log inline, so p3-ipc-zero-coverage-call-smoke pointed WORKSPACE_DIR at TMP and
// was still answered by whatever real log existed on the machine — the "105-line log → last-100 window" assertion was
// then measured against live disk, not the fixture.
//
// Fix under test: src/ipc/log-export.js owns resolveLogExport({sinkPath, sinkExists, legacyExists, legacyRead}).
// This file drives THAT function with a fake sink path and asserts read-back values, never intent:
//   1. sink missing                    -> {ok:false, error:'No log file found'}
//   2. sink exists but empty           -> {ok:false, error:'The log file is empty'}
//   3. sink has 105 lines              -> ok:true, exactly 100 lines, first returned line is line 6 of the file

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { resolveLogExport } = require("../../ipc/log-export.js");

let TMP = "";

beforeAll(() => {
  TMP = fs.mkdtempSync(path.join(os.tmpdir(), "p3-copy-logs-"));
});

afterAll(() => {
  if (TMP) fs.rmSync(TMP, { recursive: true, force: true });
});

describe("resolveLogExport — read-back contract", () => {
  it("1. sink missing and no legacy file -> No log file found", () => {
    const res = resolveLogExport({
      sinkPath: path.join(TMP, "does-not-exist", "main.log"),
      sinkExists: false,
      legacyExists: false,
    });
    expect(res).toEqual({ ok: false, error: "No log file found" });
  });

  it("2. sink exists but is empty -> The log file is empty", () => {
    const sinkPath = path.join(TMP, "empty.log");
    fs.writeFileSync(sinkPath, "", "utf8");
    const res = resolveLogExport({ sinkPath, sinkExists: true, legacyExists: false });
    expect(res).toEqual({ ok: false, error: "The log file is empty" });
  });

  it("3. sink has 105 lines -> exactly 100 returned, first is line 6 of the file", () => {
    const sinkPath = path.join(TMP, "main.log");
    const lines = Array.from({ length: 105 }, (_, i) => `line-${i + 1}`);
    fs.writeFileSync(sinkPath, lines.join("\n") + "\n", "utf8"); // trailing newline, as a real rotated log has
    const res = resolveLogExport({ sinkPath, sinkExists: true, legacyExists: false });
    expect(res.ok).toBe(true);
    expect(res.lines).toHaveLength(100);
    expect(res.lines[0]).toBe("line-6"); // file line 6 — the last-100 window starts at size-100
    expect(res.lines[99]).toBe("line-105");
    expect(res.totalLines).toBe(105);
  });

  it("4. a real sink beats a legacy workspace file, and legacyRead is never called", () => {
    const sinkPath = path.join(TMP, "wins.log");
    fs.writeFileSync(sinkPath, "sink-line-1\nsink-line-2\n", "utf8");
    let legacyCalled = false;
    const res = resolveLogExport({
      sinkPath,
      sinkExists: true,
      legacyExists: true,
      legacyRead: () => {
        legacyCalled = true;
        return "legacy\n";
      },
    });
    expect(res.ok).toBe(true);
    expect(res.lines).toEqual(["sink-line-1", "sink-line-2"]);
    expect(legacyCalled).toBe(false);
  });

  it("5. the copy-logs handler delegates to the owner (no inline sink resolution)", () => {
    const src = fs.readFileSync(path.resolve(__dirname, "../../ipc/workspace-handlers.js"), "utf8");
    const at = src.indexOf('ipcMain.handle("copy-logs"');
    expect(at).toBeGreaterThan(-1);
    const block = src.slice(at, at + 2600);
    expect(block).toContain("resolveLogExport");
    expect(block).toContain("log-export");
    expect(block).not.toContain("readFileSync"); // the read decision is owned by resolveLogExport, not the handler
  });
});
