// guard-drift re-anchor 2026-12-16 (pro-reserve, PR #5193): pinned source touched by the sub-agent removal; guard re-run locally and still green — assertions unchanged.
// attachment-size-limit.test.js — an oversized attach must be refused with a number, not fail later as "No AI configured".
//
// WHY (open FAIL row 177, re-verified 2026-11-22 and 2026-11-23): attaching a 26 MB file produced NO size message. The turn
// failed downstream with "No AI configured" plus a generic context warning, so the user concludes YOY is broken rather than
// that the file is too big. The app had no ceiling at all in the chat attach path.
//
// RED on parent: src/shared/attachment-limits.js does not exist and the attach loop had no size check.

import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const ROOT = path.resolve(__dirname, "..", "..", "..");
const { MAX_ATTACHMENT_BYTES, checkAttachmentSize, formatMb } = require("../../shared/attachment-limits.js");

// [2026-12-12 re-anchor, David — memory paste lane (copy prompt -> paste answer)]
// index.html byte move in this PR: ONE new card (#ai-paste-card) is inserted after the "How it works" box in the Memory > import section — copy-prompt button, paste textarea, source select, Preview / Import buttons, status line. Pure insertion (+83/-0): no existing element, id, script tag or data-i18n hook was removed or renamed.
// This test's assertions against the above were re-run green in the same change — re-anchored per the guard-drift union rule, no assertion flips.

describe("attachment ceiling", () => {
  it("accepts a normal file", () => {
    expect(checkAttachmentSize(2 * 1024 * 1024, "photo.png").ok).toBe(true);
  });

  it("refuses the 26 MB case that started this, and names both numbers", () => {
    const res = checkAttachmentSize(26 * 1024 * 1024, "scan.pdf");
    expect(res.ok).toBe(false);
    expect(res.error).toContain("26 MB");
    expect(res.error).toContain(formatMb(MAX_ATTACHMENT_BYTES));
    expect(res.error).toMatch(/limit is/);
  });

  it("never shows the file and the limit as the same rounded number (row 1451)", () => {
    // [2026-12-10, Hugo — files:failure-paths, ledger row 1451] A file 1 byte over the ceiling was refused with
    // "\u2026 is 25 MB \u2014 the limit is 25 MB", which reads as the reason contradicting itself.
    // formatMb rounded both sides to whole MB. The two numbers in one message must never be equal.
    const res = checkAttachmentSize(MAX_ATTACHMENT_BYTES + 1, "oversize.bin");
    expect(res.ok).toBe(false);
    expect(res.error).toContain(formatMb(MAX_ATTACHMENT_BYTES));
    const fileNum = res.error.split(" is ")[1].split(" \u2014")[0];
    expect(fileNum).not.toBe(formatMb(MAX_ATTACHMENT_BYTES));
    expect(fileNum).toMatch(/^\d/);
  });

  it("accepts exactly at the ceiling, refuses one byte over", () => {
    expect(checkAttachmentSize(MAX_ATTACHMENT_BYTES, "edge.bin").ok).toBe(true);
    expect(checkAttachmentSize(MAX_ATTACHMENT_BYTES + 1, "edge.bin").ok).toBe(false);
  });

  it("refuses an unknown size instead of pretending it fits", () => {
    expect(checkAttachmentSize(NaN, "weird.bin").ok).toBe(false);
    expect(checkAttachmentSize(-1, "weird.bin").ok).toBe(false);
  });

  it("the picker actually calls the check, before reading the file", () => {
    // [2026-12-10 re-anchor, Hugo — cap attachments at 30 per message, PR #5058 / A4 attach-count-cap-30]
    // rich-card-attachment-family.js change in that PR: handleFilePick and ingestFolderAttachment now
    // reserve a per-message COUNT slot (reserveAttachmentSlot / releaseAttachmentSlot) before a file
    // is read; the per-file size check this test pins still runs first, on the same line, before any
    // FileReader is created. No assertion changed here — re-anchored per the guard-drift union rule.
    // [2026-12-10 re-anchor, Hugo — files :: files:failure-paths row 1451, empty-file picker door]
    // Same file changed again: handleFilePick now refuses a 0-byte file BEFORE the size check
    // (same sentence drop/paste use), so the pinned `checkAttachmentSize(file.size` call is no
    // longer the first statement of the loop — it is still before any FileReader is created.
    // No assertion changed here — re-anchored per the guard-drift union rule.
    const src = fs.readFileSync(path.join(ROOT, "src/renderer/js/rich-card-attachment-family.js"), "utf8");
    const at = src.indexOf("for (const file of files) {");
    expect(at).toBeGreaterThan(-1);
    const block = src.slice(at, src.indexOf("new Promise((resolve)", at));
    expect(block).toContain("checkAttachmentSize(file.size");
  });

  it("index.html loads the shared limit before the attachment family", () => {
    // [2026-12-08 re-anchor, David — Chat Link OFF for launch (#5025), Boss directive 2026-12-07]
    // index.html byte move in this PR: the Chat Link (yoy-link) block inside the AnyWhere tab is
    // hidden behind #yoy-link-hidden-wrapper[hidden], the hero copy is restored to its pre-Chat-Link
    // wording, and the " Messaging Apps" tab label is kept as "AnyWhere". No <script src> tag was
    // added or removed. This test's assertions against index.html were re-run green in the same
    // change (premerge sweep) — re-anchored per the guard-drift union rule, no assertion flips.
    // [re-anchor 2026-12-12, Brian — legacy first-run card removed, Boss directive 14:26]
    // src/renderer/index.html touched in this change: 5 legacy first-run card tags removed (1 stylesheet, 4 scripts)
    // This test's assertions against it were re-run green in the same change — re-anchored per the guard-drift
    // union rule, no assertion flips.
    const html = fs.readFileSync(path.join(ROOT, "src/renderer/index.html"), "utf8");
    expect(html).toContain("shared/attachment-limits.js");
  });
});

// [guard-drift re-anchor 2026-12-19] src/renderer/index.html touched by the Security-tab MCP switch removal;
// assertions unchanged — re-verified green by running the suite.
