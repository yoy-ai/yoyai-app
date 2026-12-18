/**
 * Behaviour test for create_document — not a source pin.
 *
 * Why: my w1133d port put `_docModules` inside a module-level helper where `theFmt` did not exist, and my w1134b ODF
 * branch called `_succeed`, a function that had been folded into _docGenRun long before. Both threw at runtime, for
 * EVERY document format, and both passed the source-pin suites. This drives the real code path with a fake
 * executor so the next such slip fails here instead of on a user's machine.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createRequire } from "node:module";
import { mkdtempSync, rmSync, writeFileSync, existsSync } from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const require_ = createRequire(import.meta.url);
const { applyDocFamily } = require_(path.join(ROOT, "src/tool-handlers/creative-doc-family.js"));

let TMP;
let calls;

function makeExecutor(opts = {}) {
  // the mixin writes onto ToolExecutor.prototype, so it needs a constructor to hang off
  function FakeToolExecutor() {}
  applyDocFamily(FakeToolExecutor);
  const ex = Object.assign(new FakeToolExecutor(), {
    dataDir: TMP,
    _appCtrl: () => ({
      executePython: async (script, timeout, modules) => {
        calls.push({ modules, timeout });
        if (opts.noWrite) return { ok: true, output: "ok:done", stderr: "" }; // generator claims success, writes nothing
        // emulate a generator that writes the file the script was told to write
        const m = /prs\.save\(|doc\.save\(|wb\.save\(|\.save\(/.test(script);
        if (m) {
          const out = /"([^"]+\.(docx|xlsx|pptx|pdf))"/.exec(script);
          if (out) writeFileSync(out[1], "generated");
        }
        return { ok: true, output: "ok:done", stderr: "" };
      },
    }),
    _downloadsDir: () => TMP,
    _notifyFileSaved: async () => {},
    _getMimeType: () => "application/octet-stream",
  });
  return ex;
}

beforeEach(() => {
  TMP = mkdtempSync(path.join(os.tmpdir(), "yoy-doc-behaviour-"));
  calls = [];
});
afterEach(() => rmSync(TMP, { recursive: true, force: true }));

describe("every format runs without a ReferenceError", () => {
  const formats = ["docx", "xlsx", "pptx", "pdf"];

  for (const fmt of formats) {
    it(`${fmt} names the module its generator imports`, async () => {
      const ex = makeExecutor();
      const outFile = path.join(TMP, `probe.${fmt}`);
      writeFileSync(outFile, "pre-created"); // the stub python "saves" here
      const res = await ex._createDocument({
        title: "Probe",
        content: "hello",
        format: fmt,
        output_path: outFile,
      });
      expect(res.success, JSON.stringify(res).slice(0, 300)).toBe(true);
      expect(calls.length).toBeGreaterThan(0);
      const sent = calls[calls.length - 1];
      const expected = { docx: "docx", xlsx: "openpyxl", pptx: "pptx", pdf: "fpdf" }[fmt];
      expect(sent.modules).toEqual([expected]);
    });
  }
});

describe("the verified-save tail is shared, not duplicated", () => {
  it("a missing output file is reported as a verification failure, not success", async () => {
    const ex = makeExecutor({ noWrite: true }); // the generator "succeeds" but leaves no file behind
    const res = await ex._createDocument({
      title: "Probe",
      content: "hello",
      format: "docx",
      output_path: path.join(TMP, "never-written.docx"),
    });
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/not created at expected path/);
  });

  it("ODT reaches the writer and never calls the retired _succeed", async () => {
    const ex = makeExecutor();
    const outFile = path.join(TMP, "doc.odt");
    // the ODF writer runs its own python; give it a stub appCtrl that reports ok
    writeFileSync(outFile, "odf");
    const res = await ex._createDocument({
      title: "Probe",
      content: "hello",
      format: "odt",
      output_path: outFile,
    });
    // Either it succeeds (odfpy present) or it fails HONESTLY naming odfpy — never a ReferenceError.
    if (!res.success) {
      expect(res.error).toMatch(/odfpy|cannot|unable/i);
      expect(res.error).not.toMatch(/_succeed is not defined/);
    }
  });
});
