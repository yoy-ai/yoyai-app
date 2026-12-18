/**
 * p3-24-tilde-paths-in-code-intel-family.test.js — [P3-24 2026-10-27]
 *
 * Fleet evidence (4h window, 2026-10-27, Brian): three edit_file blocks —
 *
 *   edit_file failed: ENOENT: no such file or directory, open
 *     '/Users/andyliteco.com.au/YOY/source/~/YOY/source/.supabase/config.toml'
 *   edit_file failed: ENOENT … '/Users/andyliteco.com.au/YOY/source/~/YOY/source/scripts/verify-stripe-webhook-deploy.cjs'
 *
 * `~/YOY/source/scripts/verify-stripe-webhook-deploy.cjs` EXISTS on disk (6108B,
 * touched the same day) — so the write was blocked purely because the code-intel
 * family resolved "~/…" as a RELATIVE path: path.resolve("~/YOY/x") =
 * "<cwd>/~/YOY/x", a path that can never exist. The mangled path then sent the
 * agent looking for a corrupted tree instead of fixing its argument.
 *
 * read_file / save_file / list_directory / the document tools have always expanded
 * a leading "~" (tool-defs-core.js:139/235/314). edit_file,
 * check_syntax, search_code, analyze_project, _patchSourceFile and
 * _writeSourceFile were the odd ones out.
 *
 * Behavioural harness note: ToolExecutor.executeTool gates these arms behind
 * security/devMode config, so the tests call _caseCodeIntelFamily directly (same
 * convention as P1-10 / p2-21). All files live in a scratch dir under the real
 * home (~/.yoy-p3-24-test-<pid>) and are removed afterwards.
 */

const os = require("os");
const path = require("path");
const fs = require("fs");
const { ToolExecutor } = require("../../tool-executor");
const { expandUserPath } = require("../../runtime/paths");

const SCRATCH = path.join(os.homedir(), `.yoy-p3-24-test-${process.pid}`);
const REL_DIR = `~/${path.basename(SCRATCH)}`;

function mkExecutor() {
  const ex = new ToolExecutor({ dataDir: path.join(os.tmpdir(), `p3-24-${process.pid}`) });
  ex.developerMode = true; // _patchSourceFile / _writeSourceFile gate on this
  return ex;
}

beforeAll(() => {
  fs.mkdirSync(SCRATCH, { recursive: true });
});

afterAll(() => {
  try {
    fs.rmSync(SCRATCH, { recursive: true, force: true });
  } catch (_) {
    /* best effort */
  }
});

describe("P3-24 — expandUserPath (single source of truth)", () => {
  test("bare ~ and ~/… expand to the home dir", () => {
    expect(expandUserPath("~")).toBe(os.homedir());
    expect(expandUserPath("~/YOY/source/x.js")).toBe(path.join(os.homedir(), "YOY/source/x.js"));
  });

  test("absolute paths, relative paths, ~user and non-strings pass through untouched", () => {
    expect(expandUserPath("/tmp/x")).toBe("/tmp/x");
    expect(expandUserPath("src/main.js")).toBe("src/main.js");
    expect(expandUserPath("~brian/YOY/x")).toBe("~brian/YOY/x"); // not ours to guess
    expect(expandUserPath("~abc")).toBe("~abc"); // "~abc" is a filename, not a home
    expect(expandUserPath(undefined)).toBe(undefined);
    expect(expandUserPath(null)).toBe(null);
  });
});

describe("P3-24 — edit_file writes to the real home path when given ~/…", () => {
  test("whole-file write lands on disk (was: ENOENT on '<cwd>/~/…')", async () => {
    const rel = `${REL_DIR}/whole.cjs`;
    const abs = path.join(SCRATCH, "whole.cjs");
    fs.writeFileSync(abs, "// original\n", "utf8");

    const r = await mkExecutor()._caseCodeIntelFamily("edit_file", {
      filePath: rel,
      content: "// rewritten\n",
    });

    expect(r.success).toBe(true);
    expect(fs.readFileSync(abs, "utf8")).toBe("// rewritten\n");
    // the mangled cwd-relative twin must never appear
    expect(fs.existsSync(path.join(process.cwd(), "~"))).toBe(false);
  });

  test("the `file` alias expands too, and no stray '~' dir is created in cwd", async () => {
    const abs = path.join(SCRATCH, "alias.cjs");
    const r = await mkExecutor()._caseCodeIntelFamily("edit_file", {
      file: `${REL_DIR}/alias.cjs`,
      content: "// via alias\n",
    });
    expect(r.success).toBe(true);
    expect(fs.readFileSync(abs, "utf8")).toBe("// via alias\n");
    expect(fs.existsSync(path.join(process.cwd(), "~"))).toBe(false);
  });

  test("inline oldText/newText patch expands ~/… (was 'File not found: <projectRoot>/~/…')", async () => {
    const abs = path.join(SCRATCH, "inline.cjs");
    fs.writeFileSync(abs, "const PORT = 3000;\n", "utf8");

    const r = await mkExecutor()._caseCodeIntelFamily("edit_file", {
      filePath: `${REL_DIR}/inline.cjs`,
      oldText: "const PORT = 3000;",
      newText: "const PORT = 4000;",
    });

    expect(r.success).toBe(true);
    expect(fs.readFileSync(abs, "utf8")).toBe("const PORT = 4000;\n");
    expect(fs.existsSync(path.join(process.cwd(), "~"))).toBe(false);
  });

  test("relative paths keep resolving as before (no regression)", async () => {
    const abs = path.join(SCRATCH, "rel.cjs");
    fs.writeFileSync(abs, "// rel original\n", "utf8");
    const relFromCwd = path.relative(process.cwd(), abs);
    const r = await mkExecutor()._caseCodeIntelFamily("edit_file", {
      filePath: relFromCwd,
      content: "// rel rewritten\n",
    });
    expect(r.success).toBe(true);
    expect(fs.readFileSync(abs, "utf8")).toBe("// rel rewritten\n");
  });
});
