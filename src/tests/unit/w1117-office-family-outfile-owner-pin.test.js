/**
 * W1117 — creative-python-office-family: _resolveOutFile owner contract pin
 *
 * WHY THIS EXISTS (debt row 3.0, filed by the 05:01 beat):
 *   PR #3501 collapsed the duplicated output-path logic into a single
 *   `_resolveOutFile` owner. It proved old == new by running both
 *   implementations side by side on 18 input/extension pairs — but that was a
 *   ONE-OFF MEASUREMENT. Nothing in the suite went red if the owner's
 *   extension-forcing or its `~`-expansion was deleted afterwards, so the
 *   reduction was a STATE, not a MECHANISM.
 *
 * DESIGN CONSTRAINT (deliberate, see the #3372 G5 burn):
 *   `_resolveOutFile` is module-private and its result never reaches a JS
 *   return value — it is interpolated into the generated python script and
 *   printed back as `OK:<path>`. So this pin must NOT read the module's source
 *   text (a comment or a reformat could then satisfy it — exactly the hole that
 *   let a quoted comment flip G5's verdict). Instead it drives the PUBLIC
 *   mixin methods, stubs only the python EXECUTION seam (`_runPythonFile`), and
 *   asserts the two things the owner actually produces:
 *     (1) the path the caller receives back (`result.path`)
 *     (2) the directories the owner creates on disk (`mkdirSync(dirname)`)
 *   Both are runtime effects: deleting either behaviour reds this suite, and no
 *   amount of commenting can fake them.
 *
 * CONTRACT PINNED (5 assertions the row asked for):
 *   P1  output_path undefined  -> join(outDir, baseName+ext), no subdir
 *   P2  "~/x"                  -> homedir-expanded (sandbox HOME)
 *   P3  ".PPTX"                -> case-insensitive, kept (NOT ".PPTX.pptx")
 *   P4  no extension           -> ext appended
 *   P5  parent directory       -> created (recursive) by the owner
 *   P6  both call sites (.pptx / .pdf) route through the same owner
 *
 * ANTI-VACUITY: the stub records the script it was handed; a test asserts a
 * script WAS produced and its `out_file` was resolvable. Without that, a
 * refactor that stopped calling the resolver could make P1–P5 pass by accident
 * (the 18:33/18:35 lesson: prove the detector fires before trusting silence).
 *
 * Hermetic: every case runs inside a throwaway sandbox dir, with HOME pointed
 * at the sandbox so `~`-expansion is measured without touching the real user
 * home and so the deliverable-manifest record() cannot pollute a real store.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import { createRequire } from "node:module";

const nodeRequire = createRequire(import.meta.url);
const MODULE = path.resolve(__dirname, "../../tool-handlers/creative-python-office-family.js");

const { applyCreativePythonOfficeFamily } = nodeRequire(MODULE);

/** Build an executor whose python seam is a recorded no-op that "saves" the file. */
function makeExecutor({ outDir, capture }) {
  function ToolExecutor() {}
  applyCreativePythonOfficeFamily(ToolExecutor);
  const ex = new ToolExecutor();

  ex._downloadsDir = () => outDir;
  ex._notifyFileSaved = async () => {};

  // The ONLY stubbed seam: real python is not available/needed here. We mimic
  // exactly what the generated script does at its last line — `pdf.output()`
  // then `print("OK:" + out_file)` — by reading the runtime-computed out_file
  // out of the script the production code built and touching that file.
  //
  // DELIBERATELY NO mkdirSync HERE (measured, not assumed): an earlier revision
  // of this stub created the parent dir itself, and deleting the owner's
  // mkdirSync then left the suite 7/7 GREEN — P5 was passing on the stub's
  // behaviour, not the owner's. A real python `output()` does NOT create missing
  // parent directories either, so the stub now fails with the same ENOENT the
  // real interpreter would produce. That is what makes P5 falsifiable.
  ex._runPythonFile = async (script) => {
    capture.scripts.push(script);
    const m = /^out_file = (".*")$/m.exec(script);
    if (!m) return { ok: false, output: "", error: "stub: no out_file in script" };
    const outFile = JSON.parse(m[1]);
    capture.outFiles.push(outFile);
    try {
      fs.writeFileSync(outFile, "stub");
    } catch (e) {
      // Mirrors python: writing into a directory that does not exist fails.
      return { ok: false, output: "", error: `stub: ${e.code || e.message}` };
    }
    return { ok: true, output: `OK:${outFile}` };
  };

  return ex;
}

describe("W1117 _resolveOutFile owner contract (creative-python-office-family)", () => {
  let sandbox, outDir, homeDir, capture, prevHome;

  beforeEach(() => {
    sandbox = fs.mkdtempSync(path.join(os.tmpdir(), "w1117-officepin-"));
    outDir = path.join(sandbox, "Downloads");
    homeDir = path.join(sandbox, "home");
    fs.mkdirSync(outDir, { recursive: true });
    fs.mkdirSync(homeDir, { recursive: true });
    capture = { scripts: [], outFiles: [] };
    prevHome = process.env.HOME;
    process.env.HOME = homeDir; // os.homedir() honours HOME on POSIX
  });

  afterEach(() => {
    if (prevHome === undefined) delete process.env.HOME;
    else process.env.HOME = prevHome;
    fs.rmSync(sandbox, { recursive: true, force: true });
  });

  const deck = (output_path) => ({
    title: "Owner Pin Deck",
    slides: [{ title: "s", content: "c" }],
    output_path,
    dedup: false,
  });
  const doc = (output_path) => ({ title: "Owner Pin Doc", content: "c", output_path });

  it("P0 anti-vacuity: the mixer really calls the resolver (script produced, out_file present)", async () => {
    const ex = makeExecutor({ outDir, capture });
    await ex._createPresentation(deck(undefined));
    expect(capture.scripts.length).toBe(1);
    expect(capture.outFiles.length).toBe(1);
    expect(typeof capture.outFiles[0]).toBe("string");
  });

  it("P1 output_path undefined -> outDir join, ext appended, no subdirectory", async () => {
    const ex = makeExecutor({ outDir, capture });
    const res = await ex._createPresentation(deck(undefined));
    expect(res.success).toBe(true);
    expect(path.dirname(res.path)).toBe(outDir); // joined into outDir, not cwd
    expect(res.path.endsWith(".pptx")).toBe(true);
    expect(path.isAbsolute(res.path)).toBe(true);
  });

  it("P2 '~/…' -> homedir-expanded (sandbox HOME), not a literal '~' directory", async () => {
    const ex = makeExecutor({ outDir, capture });
    const res = await ex._createPresentation(deck("~/pin-probe/deck"));
    expect(res.success).toBe(true);
    expect(res.path).toBe(path.join(homeDir, "pin-probe", "deck.pptx"));
    expect(res.path.split(path.sep)).not.toContain("~"); // unexpanded '~' would appear here
  });

  it("P3 '.PPTX' kept case-insensitively — NOT doubled to .PPTX.pptx", async () => {
    const ex = makeExecutor({ outDir, capture });
    const target = path.join(sandbox, "out", "deck.PPTX");
    const res = await ex._createPresentation(deck(target));
    expect(res.success).toBe(true);
    expect(res.path).toBe(target);
    expect(res.path.toLowerCase().endsWith(".pptx.pptx")).toBe(false);
  });

  it("P4 no extension -> the caller's ext appended exactly once", async () => {
    const ex = makeExecutor({ outDir, capture });
    const target = path.join(sandbox, "out", "bare");
    const res = await ex._createPresentation(deck(target));
    expect(res.success).toBe(true);
    expect(res.path).toBe(`${target}.pptx`);
  });

  it("P5 parent directory created recursively by the owner", async () => {
    const ex = makeExecutor({ outDir, capture });
    const parent = path.join(sandbox, "deep", "a", "b", "c");
    expect(fs.existsSync(parent)).toBe(false);
    const res = await ex._createPresentation(deck(path.join(parent, "deck")));
    expect(res.success).toBe(true);
    expect(fs.existsSync(parent)).toBe(true);
    expect(fs.statSync(parent).isDirectory()).toBe(true);
  });

  it("P6 BOTH call sites use the same owner: pdf arm appends .pdf, expands ~, creates parent", async () => {
    const ex = makeExecutor({ outDir, capture });
    const res = await ex._createPdf(doc("~/pin-probe/report"));
    expect(res.success).toBe(true);
    expect(res.path).toBe(path.join(homeDir, "pin-probe", "report.pdf"));
    expect(fs.existsSync(path.join(homeDir, "pin-probe"))).toBe(true);
  });
});
