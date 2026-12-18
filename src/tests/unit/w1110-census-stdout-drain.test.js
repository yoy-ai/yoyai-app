// w1110-census-stdout-drain.test.js — the audit's verdict line must reach a SLOW reader.
//
// WHY (2026-12-11, ledger OPS :: rootcause:w1110-census-p1-2-truncated-stdout, Fay row 178):
// scripts/audit-silent-catch.cjs printed its report and then called process.exit(N).
// On POSIX, writes to a pipe are asynchronous and process.exit() does not wait for
// pending stdout writes (Node docs, process.exit() + "A note on process I/O").
// With a prompt reader the pipe never fills and the report arrives complete. With a
// reader that does not drain for a while (a busy CI runner) the pipe fills, the
// remaining writes stay queued, and the process exits with the right exit code but
// WITHOUT the verdict line:
//
//   measured on the unmodified script (macOS, node v24.20.0), 425 files x 8 catches,
//   baseline 0, --no-cache, reader starved 4 s:
//     prompt reader : exit 1, 120892 chars, 3400 finding lines, verdict line present
//     starved reader: exit 1,  65507 chars, 1827 finding lines, NO verdict line
//
// So the ratchet could go red on a line the human never sees. This audit is a merge
// gate (.husky/pre-push:70 and the CI catch-ratchet job): its verdict is its stdout.
//
// Every case runs the REAL script in a PRIVATE TMPDIR (the shared cache on the
// developer machine is never read or written by this file).

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "..", "..", "..");
const SCRIPT = path.join(ROOT, "scripts", "audit-silent-catch.cjs");

const privateDirs = [];
function privateTmp() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "w1110-census-drain-"));
  privateDirs.push(d);
  return d;
}

afterAll(() => {
  for (const d of privateDirs) {
    try {
      fs.rmSync(d, { recursive: true, force: true });
    } catch {
      /* best effort */
    }
  }
});

// ── A miniature repo: the UNMODIFIED script byte for byte, a private TMPDIR, the
// repo's node_modules, 425 files x 8 catches and a baseline of 0 (same shape as
// w1110-census-cache-integrity P1-2, where the red was first seen on CI).
const P_FILES = 425;
const P_CATCHES = 8;
const BASELINE = path.join("docs", "audits", "silent-catch-baseline.json");
const CLASSIFIER_ANCHOR = "n.type === 'ThrowStatement' || n.type === 'ReturnStatement' ||";

function sandbox(name) {
  const dir = privateTmp();
  const root = path.join(dir, "repo");
  for (const d of ["scripts", "docs/audits", "src"]) {
    fs.mkdirSync(path.join(root, d), { recursive: true });
  }
  fs.symlinkSync(path.join(ROOT, "node_modules"), path.join(root, "node_modules"));
  const script = path.join(root, "scripts", "audit-silent-catch.cjs");
  fs.copyFileSync(SCRIPT, script);
  for (let i = 0; i < P_FILES; i++) {
    const body = [];
    for (let j = 0; j < P_CATCHES; j++) {
      body.push(`function f${i}_${j}() { try { return ${j}; } catch (e) { return e; } }`);
    }
    fs.writeFileSync(path.join(root, "src", `m${i}.js`), body.join("\n") + "\n");
  }
  fs.writeFileSync(path.join(root, BASELINE), JSON.stringify({ total: 0 }) + "\n");
  return { dir, root, script };
}

/** The stricter classifier: `return` inside a catch no longer counts as handling. */
function editProgram(script, from, to) {
  const prog = fs.readFileSync(script, "utf8");
  expect(prog.split(from).length, `program anchor not found: ${from}`).toBeGreaterThan(1);
  fs.writeFileSync(script, prog.replace(from, to));
}

function cliAt(dir, script, args = []) {
  const r = spawnSync("node", [script, ...args], {
    encoding: "utf8",
    env: { ...process.env, TMPDIR: dir },
    timeout: 180000,
  });
  return { code: r.status, out: String(r.stdout || ""), err: String(r.stderr || "") };
}

/**
 * Run the CLI behind a reader that does NOT drain the pipe for `starveMs`.
 *
 * The pipeline is built by a shell, not by this process: `node … | (sleep N; cat)`.
 * While `sleep` runs NO process holds a read on the pipe, so once the OS pipe
 * buffer fills the child's further writes stay pending. That is the condition a
 * busy worker thread creates too: under vitest's thread pool a worker running
 * spawnSync() is blocked and reads nothing until the child is gone.
 *
 * (A parent-side `child.stdout.pause()` does NOT reproduce it: Node keeps
 * libuv reading a paused pipe into its own buffer, so the child never blocks.)
 */
function shQuote(v) {
  return "'" + String(v).replace(/'/g, "'\\''") + "'";
}

function cliStarved(dir, script, args, starveMs) {
  const exitFile = path.join(
    dir,
    `starved-exit-${path.basename(script, ".cjs")}-${args.join("_").replace(/[^a-zA-Z0-9_-]/g, "")}.txt`,
  );
  // The first stage records the audit's OWN exit code: a pipeline's status is the
  // reader's (cat), and `set -o pipefail` is not POSIX (dash on Debian/Ubuntu).
  const pipeline =
    "{ node " +
    [script, ...args].map(shQuote).join(" ") +
    "; echo $? > " +
    shQuote(exitFile) +
    "; } | (sleep " +
    Number(starveMs) / 1000 +
    "; cat)";
  const r = spawnSync("sh", ["-c", pipeline], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, TMPDIR: dir },
    timeout: 170000,
  });
  let code = null;
  try {
    code = Number(fs.readFileSync(exitFile, "utf8").trim());
  } catch {
    code = null;
  }
  return Promise.resolve({
    code: Number.isInteger(code) ? code : null,
    signal: r.signal || null,
    out: String(r.stdout || ""),
    err: String(r.stderr || ""),
  });
}

function summary(res) {
  return {
    exitCode: res.code,
    signal: res.signal,
    chars: res.out.length,
    findingLines: (res.out.match(/^ {2}SILENT src\/m\d+\.js:\d+/gm) || []).length,
    hasVerdict: /FAIL: swallowed catch count grew 0 -> 3400/.test(res.out),
    stderrBytes: res.err.length,
  };
}

describe("w1110 census stdout drain — a slow reader still gets the verdict", () => {
  it("S1-1 prompt reader (control): the full report and the verdict line arrive", () => {
    const { dir, script } = sandbox("s1-1");
    editProgram(script, CLASSIFIER_ANCHOR, "n.type === 'ThrowStatement' ||");
    const r = cliAt(dir, script, ["--no-cache"]);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/FAIL: swallowed catch count grew 0 -> 3400/);
    expect((r.out.match(/^ {2}SILENT src\/m\d+\.js:\d+/gm) || []).length).toBe(3400);
  });

  it.skipIf(process.platform === "win32")(
    "S1-2 the verdict line survives a reader that does not drain stdout for 4 s",
    async () => {
      const { dir, script } = sandbox("s1-2");
      editProgram(script, CLASSIFIER_ANCHOR, "n.type === 'ThrowStatement' ||");
      const r = await cliStarved(dir, script, ["--no-cache"], 4000);
      const s = summary(r);
      // exit code must not change; what changes is whether stdout was cut.
      expect(s.signal, "the audit must exit by itself, never be killed").toBeNull();
      expect(s.exitCode).toBe(1);
      expect(
        s.findingLines,
        `stdout was cut at ${s.chars} chars (verdict line ${s.hasVerdict ? "present" : "LOST"}): process.exit() dropped pending pipe writes`,
      ).toBe(3400);
      expect(s.hasVerdict).toBe(true);
    },
    180000,
  );

  it.skipIf(process.platform === "win32")(
    "S1-3 the PASS verdict survives the same starved reader (--baseline=3400)",
    async () => {
      const { dir, script } = sandbox("s1-3");
      editProgram(script, CLASSIFIER_ANCHOR, "n.type === 'ThrowStatement' ||");
      const r = await cliStarved(dir, script, ["--no-cache", "--baseline=3400"], 4000);
      const s = summary(r);
      expect(s.signal).toBeNull();
      expect(s.exitCode).toBe(0);
      expect(s.findingLines).toBe(3400);
      expect(/PASS: 3400 site\(s\) <= baseline 3400/.test(r.out)).toBe(true);
    },
    180000,
  );

  it.skipIf(process.platform === "win32")(
    "S1-5 the CACHED replay carries the FAIL verdict to the same starved reader",
    async () => {
      const { dir, script } = sandbox("s1-5");
      editProgram(script, CLASSIFIER_ANCHOR, "n.type === 'ThrowStatement' ||");
      expect(cliAt(dir, script, ["--no-cache"]).code).toBe(1);
      expect(cliAt(dir, script).code).toBe(1); // this run WRITES the warm entry
      const warm = await cliStarved(dir, script, [], 4000);
      const s = summary(warm);
      expect(s.signal).toBeNull();
      expect(s.exitCode).toBe(1);
      expect(s.findingLines).toBe(3400);
      expect(s.hasVerdict).toBe(true);
    },
    180000,
  );

  it.skipIf(process.platform === "win32")(
    "S1-6 no baseline: the WARN line and exit 1 survive the starved reader",
    async () => {
      const { dir, script } = sandbox("s1-6");
      editProgram(script, CLASSIFIER_ANCHOR, "n.type === 'ThrowStatement' ||");
      fs.rmSync(path.join(dir, "repo", BASELINE));
      const r = await cliStarved(dir, script, ["--no-cache"], 4000);
      const s = summary(r);
      expect(s.signal).toBeNull();
      expect(s.exitCode).toBe(1);
      expect(s.findingLines).toBe(3400);
      expect(/WARN: no baseline recorded/.test(r.out)).toBe(true);
    },
    180000,
  );

  it.skipIf(process.platform === "win32")(
    "S1-7 --write-baseline: exit 0 and its line survive the starved reader",
    async () => {
      const { dir, script } = sandbox("s1-7");
      editProgram(script, CLASSIFIER_ANCHOR, "n.type === 'ThrowStatement' ||");
      const r = await cliStarved(dir, script, ["--no-cache", "--write-baseline"], 4000);
      const s = summary(r);
      expect(s.signal).toBeNull();
      expect(s.exitCode).toBe(0);
      expect(s.findingLines).toBe(3400);
      expect(/Baseline written: 3400 site\(s\)/.test(r.out)).toBe(true);
      expect(JSON.parse(fs.readFileSync(path.join(dir, "repo", BASELINE), "utf8")).total).toBe(3400);
    },
    180000,
  );

  it.skipIf(process.platform === "win32")(
    "S1-4 the FATAL floor exits keep their message on a starved reader",
    async () => {
      // 1 file x 1 catch is under both floors (files < 400, catches < 300): the audit
      // must still print WHY it refused to answer, then exit 2.
      const dir = privateTmp();
      const root = path.join(dir, "repo");
      for (const d of ["scripts", "docs/audits", "src"]) {
        fs.mkdirSync(path.join(root, d), { recursive: true });
      }
      fs.symlinkSync(path.join(ROOT, "node_modules"), path.join(root, "node_modules"));
      const script = path.join(root, "scripts", "audit-silent-catch.cjs");
      fs.copyFileSync(SCRIPT, script);
      fs.writeFileSync(
        path.join(root, "src", "only.js"),
        "function a() { try { return 1; } catch (e) { return e; } }\n",
      );
      fs.writeFileSync(path.join(root, BASELINE), JSON.stringify({ total: 0 }) + "\n");
      const r = await cliStarved(dir, script, ["--no-cache"], 4000);
      expect(r.signal).toBeNull();
      expect(r.code).toBe(2);
      expect(r.err).toMatch(/FATAL: only 1 files scanned/);
    },
    180000,
  );
});
