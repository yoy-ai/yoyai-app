// p5-folder-import-feedback.test.js — a folder import must not be silent while it runs.
//
// WHY (2026-11-25): ingestFolderAttachment() awaited the whole IPC copy and only spoke
// AFTER it finished. A 5,000-file folder is minutes of a frozen-looking UI with no
// message — the exact "silence = broken communication" failure this fleet treats as a
// defect everywhere else.
//
// We cannot stream per-file counts without a new IPC event bridge, so the contract here
// is the two honest things available: say it started (with the folder name), and say how
// long it took — success or failure.

import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(__dirname, "..", "..", "..");
const SRC = fs.readFileSync(path.join(ROOT, "src/renderer/js/rich-card-attachment-family.js"), "utf8");

const START = SRC.indexOf("async function ingestFolderAttachment");
const END = SRC.indexOf("// 📁 webkitdirectory change handler");
const BODY = SRC.slice(START, END);

describe("folder import feedback (P5)", () => {
  it("announces the import BEFORE awaiting the IPC copy", () => {
    const announceAt = BODY.indexOf("Importing ");
    const awaitAt = BODY.indexOf("await window.YOY.ingestFolder");
    expect(announceAt).toBeGreaterThan(-1);
    expect(awaitAt).toBeGreaterThan(-1);
    expect(announceAt).toBeLessThan(awaitAt); // started-toast precedes the wait
  });

  it("names the folder in the start message (not a generic 'please wait')", () => {
    expect(BODY).toContain("_folderLabel");
    // label is derived from the last path segment
    expect(BODY).toMatch(/split\(\/\[\\\\\/\]\/\)/);
  });

  it("reports elapsed seconds on success and on failure", () => {
    // [2026-11-25 21:05] Formatting-agnostic on purpose: biome wraps long string
    // concatenations, so a pin that assumes one line goes red on a pure reflow
    // (it did — this test was committed green and turned red in the same PR).
    // The invariant is "the message carries _elapsed and an 's' unit", not the layout.
    expect(BODY).toMatch(/files imported in[\s\S]{0,60}_elapsed[\s\S]{0,30}s/);
    expect(BODY).toMatch(/Folder import failed[\s\S]{0,80}after[\s\S]{0,40}_elapsed[\s\S]{0,20}s/);
  });

  it("a broken toast call cannot abort the import (guard around the pre-toast)", () => {
    const pre = BODY.slice(0, BODY.indexOf("await window.YOY.ingestFolder"));
    expect(pre).toMatch(/try \{[\s\S]*showToast[\s\S]*\} catch/);
  });

  it("the success path still attaches the manifest (no behaviour change beyond the copy)", () => {
    expect(BODY).toContain('type: "folder-manifest"');
    expect(BODY).toContain("pendingAttachments.push(att)");
    expect(BODY).toContain("showAttachmentPreview()");
  });
});
