/**
 * W1109 pin — creative-tools optional-dependency degraded trail
 *
 * Failure class: the mixin's 6 optional requires (tool-telemetry, logger,
 * sharp, runtime/paths, python-encoding, filename-safe) each fell back to a
 * safe default with ZERO evidence. A missing sharp or paths module silently
 * changed image/document behaviour with no runtime trail, so the failure
 * surfaced far from the cause (or never).
 *
 * Contract pinned here:
 *   1. every fallback leaves exactly one bounded line  (code, not message)
 *   2. no empty catch survives in the file
 *   3. the trail never logs err.message (absolute user paths)
 *   4. the trail is deduped + capped and cannot break module load
 *
 * Runtime cases run in a REAL child process with Module._load interception.
 * Vitest's vi.doMock cannot intercept require() inside a CJS module, so mocking
 * here would only test the mock — not the production path.
 */
import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";
import { execFileSync } from "child_process";

const FILE = path.resolve(__dirname, "../../tool-handlers/creative-tools.js");
const REPO_ROOT = path.resolve(__dirname, "../..");

function sourceWithoutComments() {
  return fs
    .readFileSync(FILE, "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/[^\n]*/g, "$1");
}

/** Run creative-tools.js in a clean CJS process, failing chosen modules. */
function runIsolated({ failModules = [], warnThrows = false } = {}) {
  const script = `
    const Module = require("module");
    const origLoad = Module._load;
    const fail = ${JSON.stringify(failModules)};
    Module._load = function (request, parent, isMain) {
      if (fail.some((f) => request === f || request.endsWith(f))) {
        const e = new Error("boom /Users/boss SECRET");
        e.code = "MODULE_NOT_FOUND";
        throw e;
      }
      return origLoad.apply(this, arguments);
    };
    const out = [];
    console.warn = (...a) => {
      out.push(a.join(" "));
      ${warnThrows ? 'throw new Error("warn itself exploded");' : ""}
    };
    let ok = false;
    try {
      const m = require(${JSON.stringify(FILE)});
      ok = typeof m.applyCreativeMixin === "function";
    } catch (e) {
      console.log(JSON.stringify({ loadError: String(e && e.message), out }));
      throw new Error('unexpected exit code: 2');
    }
    console.log(JSON.stringify({ ok, out }));
  `;
  const stdout = execFileSync(process.execPath, ["-e", script], {
    timeout: 120000,
    cwd: REPO_ROOT,
    encoding: "utf8",
  });
  const parsed = JSON.parse(stdout.trim().split("\n").pop());
  parsed.degraded = parsed.out.filter((l) => l.includes("[tool-handlers:creative-tools] degraded"));
  return parsed;
}

describe("W1109 creative-tools degraded trail", () => {
  it("has no empty catch block (empty body or bare catch)", () => {
    const src = fs.readFileSync(FILE, "utf8");
    expect(src).not.toMatch(/catch\s*\([^)]*\)\s*\{\s*\}/);
    expect(src).not.toMatch(/catch\s*\{\s*\}/);
  });

  it("routes all 6 fallbacks through logError with distinct codes", () => {
    const src = fs.readFileSync(FILE, "utf8");
    const codes = [...src.matchAll(/logError\("([a-z_]+)"/g)].map((m) => m[1]);
    expect(codes).toHaveLength(6);
    expect(new Set(codes).size).toBe(6);
    expect(codes).toEqual(
      expect.arrayContaining([
        "tool_telemetry_require",
        "logger_require",
        "sharp_require",
        "paths_require",
        "python_encoding_require",
        "filename_safe_require",
      ]),
    );
  });

  it("never logs err.message from executable code", () => {
    const code = sourceWithoutComments();
    expect(code).not.toMatch(/\.message\b/);
    expect(code).toMatch(/err\.code\s*\|\|\s*err\.name/);
  });

  it("has dedupe + hard cap + self-protecting counter", () => {
    const src = fs.readFileSync(FILE, "utf8");
    expect(src).toMatch(/_degradedSeen\.has\(code\)/);
    expect(src).toMatch(/MAX_DEGRADED_CODES\s*=\s*10/);
    expect(src).toMatch(/_degradedTrailFailures\s*\+=\s*1/);
  });

  it("runtime: sharp load failure emits ONE redacted line and module still loads", () => {
    const r = runIsolated({ failModules: ["sharp"] });
    expect(r.ok).toBe(true);
    expect(r.degraded).toHaveLength(1);
    expect(r.degraded[0]).toContain("degraded sharp_require");
    expect(r.degraded[0]).toContain("MODULE_NOT_FOUND");
    expect(r.degraded[0]).not.toContain("/Users/boss");
    expect(r.degraded[0]).not.toContain("SECRET");
  });

  it("runtime: logger load failure still leaves a trail (no logger dependency)", () => {
    const r = runIsolated({ failModules: ["../runtime/logger"] });
    expect(r.ok).toBe(true);
    expect(r.degraded.some((l) => l.includes("degraded logger_require"))).toBe(true);
  });

  it("runtime: a throwing console.warn cannot break module load", () => {
    const r = runIsolated({ failModules: ["sharp"], warnThrows: true });
    expect(r.ok).toBe(true);
  });
});
