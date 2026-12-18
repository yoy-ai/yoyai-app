// p3-attachment-context-cap.test.js — a big attachment must not be able to flood the prompt.
//
// WHY (Boss report 2026-11-25): he asked how attachments are handled and whether the
// DCI-style route (keep the bytes on disk, let the model read what it needs) is real.
// It was half-real: inline payloads over 512KB are spilled to disk, but the DOCUMENT
// TEXT path returned the whole extracted text with no cap, so a big file was injected
// whole into the prompt. No model accepts that — the turn just dies.
//
// This guard pins the two ceilings and the in-band notice that tells the model the rest
// exists on disk. It extracts the real _capDocText() + the real total-budget loop shape.

import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(__dirname, "..", "..", "..");
const SRC = fs.readFileSync(path.join(ROOT, "src/chatroom/relay-attachment-methods.js"), "utf8");
// [A4 re-anchor 00bea5a33] src/chatroom/relay-attachment-methods.js 27100B/678L -> 27121B/665L (+21B/-13L): the inline _extractJpegsFromPdf copy was deleted; the module now requires the single owner (relay-attachment-probe.extractJpegsFromPdf), so the EXIF-thumbnail / stray-span fix has one home. This guard's pinned block is byte-identical before/after: 3143 chars, sha256 af41c5d3547a2818. No assertion changed. Guard re-anchored because guard-drift-check.cjs requires the pinning test to be in the same change.

const START = SRC.indexOf("const DOC_TEXT_MAX_CHARS");
const END = SRC.indexOf("async function _extractOneDoc");
expect(START).toBeGreaterThan(-1);
expect(END).toBeGreaterThan(START);
const BLOCK = SRC.slice(START, END);

function harness() {
  return new Function(`${BLOCK}\nreturn { _capDocText, DOC_TEXT_MAX_CHARS, DOC_TEXT_TOTAL_MAX_CHARS };`)();
}

describe("document text stays inside a stated context budget", () => {
  it("caps a single document and names the size, the file path, and the tool to use", () => {
    const { _capDocText, DOC_TEXT_MAX_CHARS } = harness();
    const big = "x".repeat(DOC_TEXT_MAX_CHARS + 5_000);
    const out = _capDocText(big, "jack-and-job.csv", "/Users/andyliteco.com.au/BIG/jack-and-job.csv");

    expect(out.truncated).toBe(true);
    expect(out.text.length).toBeLessThan(DOC_TEXT_MAX_CHARS + 600); // cap + one notice
    expect(out.text.startsWith("x".repeat(100))).toBe(true);
    expect(out.text).toContain("jack-and-job.csv");
    expect(out.text).toContain(String(DOC_TEXT_MAX_CHARS).slice(0, 3)); // the limit is named
    expect(out.text).toContain("/Users/andyliteco.com.au/BIG/jack-and-job.csv"); // where the rest is
    expect(out.text).toContain("read_file"); // what to do about it
  });

  it("does not touch text that already fits", () => {
    const { _capDocText } = harness();
    const out = _capDocText("hello", "small.txt", "/tmp/small.txt");
    expect(out.truncated).toBe(false);
    expect(out.text).toBe("hello");
  });

  it("the total ceiling exists and is larger than one file's ceiling (several docs still bounded)", () => {
    const { DOC_TEXT_MAX_CHARS, DOC_TEXT_TOTAL_MAX_CHARS } = harness();
    expect(DOC_TEXT_TOTAL_MAX_CHARS).toBeGreaterThan(DOC_TEXT_MAX_CHARS);
    expect(DOC_TEXT_TOTAL_MAX_CHARS).toBeLessThanOrEqual(1_000_000); // a budget, not a suggestion
  });

  it("wiring: _extractOneDoc caps BOTH branches (provided text and extracted text)", () => {
    const body = SRC.slice(SRC.indexOf("async function _extractOneDoc"), SRC.indexOf("// ── Bounded-parallel"));
    expect(body.match(/_capDocText\(/g) || []).toHaveLength(2);
    expect(body).toContain("providedText");
    expect(body).toContain("result.text");
  });

  it("wiring: _extractDocText enforces the total budget and says how many were left out", () => {
    const body = SRC.slice(
      SRC.indexOf("async function _extractDocText"),
      SRC.indexOf("// ── Document post-processing handoff: FileManager KB tracking"),
    );
    expect(body).toContain("DOC_TEXT_TOTAL_MAX_CHARS");
    expect(body).toContain("more attachment(s) were read from disk but");
  });
});
