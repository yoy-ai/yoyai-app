import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const SRC = path.join(__dirname, "../../chatroom/relay-user-content.js");
const body = fs.readFileSync(SRC, "utf8");
const lines = body.split("\n");

// r176 — regression pin for #3844 (buildRelayUserContent Cognitive Complexity 45 -> <=30).
//
// WHY THIS EXISTS. #3844 rewrote the attachment classification into two sibling
// filters and shipped with no guard on them. The shape it left behind is the one
// the source itself warns about, verbatim:
//   "Complement of isRealImageAttachment — must use the SAME predicate, otherwise
//    a mislabelled .docx is dropped from BOTH lists (never vision, never extracted)."
// That is the 2026-11-03 production bug: the uploader stamps type:"image" on EVERY
// attachment, so a .docx entered as an image_url content part and the provider
// rejected the whole request ("You have uploaded an unsupported image"). It was
// fixed by making MIME authoritative in ONE predicate and deriving the complement
// from that same predicate. Nothing stopped #3844 — or the next refactor — from
// re-deriving the complement with an independent test.
//
// Complexity itself is NOT pinned here on purpose: eslint.config.js already carries
// sonarjs/cognitive-complexity ["warn", 30] and lint:deep runs --max-warnings 0, so
// CI already reds a re-monolith. Re-pinning CC here would duplicate that mechanism.
// What CI does NOT cover is the PARTITION — a file can be low-complexity and still
// be silently dropped from both lists. That is the hole this file closes.
//
// Surface is deliberately NOT line-pinned (A108 lesson): an exact line count makes
// the debt unpayable, because any legitimate fix adds or removes a line and reds the
// suite. Integrity is asserted, the surface is bounded instead.

const load = () => require("../../chatroom/relay-user-content.js");

const REAL_PNG = { name: "pic.png", mimeType: "image/png", url: "https://x/p.png" };
const REAL_JPG = { name: "photo.jpg", url: "https://x/p.jpg" }; // extension-only fallback
const LABELLED_DOCX = {
  name: "board.docx",
  mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  url: "https://x/b.docx",
};
// The bug shape: uploader stamped type:"image", no MIME, non-image extension.
const MISLABELLED_DOCX = { type: "image", url: "https://x/report.docx", name: "report.docx" };
const MISLABELLED_PDF = { type: "image", url: "https://x/terms.pdf", name: "terms.pdf" };

async function plan(attachments, overrides = {}) {
  return load().buildRelayUserContent({
    userText: "hi",
    attachments,
    routePlan: {},
    preflight: null,
    // Vision path intentionally off: keeps the assertion on CLASSIFICATION and
    // avoids provider/sharp preprocessing, so this pin stays hermetic and fast.
    supportsVision: false,
    recentAssetHandles: [],
    ...overrides,
  });
}

describe("r176 relay-user-content: attachment partition survives refactors", () => {
  it("G1: file integrity kept (trailing newline), surface NOT line-pinned", () => {
    expect(lines[lines.length - 1]).toBe("");
    expect(lines.length).toBeGreaterThan(1);
    // a refactor may change the count; it may not delete the module's contract
    expect(body).toContain("module.exports = { buildRelayUserContent }");
  });

  it("G2: exactly one isRealImageAttachment owner (single source of truth)", () => {
    expect((body.match(/function isRealImageAttachment\s*\(/g) || []).length).toBe(1);
  });

  it("G3: both filters derive from that SAME owner — never an independent test", () => {
    // The positive list must pass the owner by reference...
    expect(body).toMatch(/\.filter\(\s*isRealImageAttachment\s*\)/);
    // ...and the complement must negate that same reference. A hand-rolled
    // `a.type !== "image"` or a second regex here is the regression: it can
    // disagree with the owner and drop a file from both lists.
    expect(body).toMatch(/\.filter\(\s*\(\s*a\s*\)\s*=>\s*!\s*isRealImageAttachment\(a\)\s*\)/);
    // no second, competing MIME/extension classifier may appear
    const otherClassifiers = (body.match(/NON_IMG_EXT_RE|IMG_EXT_RE/g) || []).length;
    expect(otherClassifiers).toBe(4); // 2 declarations + 2 uses, all inside the owner
  });

  it("G4: PARTITION holds — every attachment lands in exactly one list, none dropped", async () => {
    const input = [REAL_PNG, LABELLED_DOCX, MISLABELLED_DOCX];
    const r = await plan(input);
    const covered = r.imageAttachments.length + r.nonImageAttachments.length;
    expect(covered).toBe(input.length); // the actual anti-drop guarantee
    // and nothing is double-counted
    const ids = [...r.imageAttachments, ...r.nonImageAttachments].map((a) => a.url);
    expect(new Set(ids).size).toBe(input.length);
  });

  it("G5: mislabelled non-image is NOT promoted to vision (the 2026-11-03 bug)", async () => {
    const r = await plan([MISLABELLED_DOCX, MISLABELLED_PDF]);
    expect(r.imageAttachments).toHaveLength(0);
    expect(r.nonImageAttachments).toHaveLength(2);
    expect(r.hasImages).toBe(false);
  });

  it("G6: genuinely-real images still reach vision (fallback is not over-tightened)", async () => {
    const r = await plan([REAL_PNG, REAL_JPG]);
    expect(r.imageAttachments).toHaveLength(2);
    expect(r.nonImageAttachments).toHaveLength(0);
    expect(r.hasImages).toBe(true);
  });

  it("G7: mixed payload partitions correctly end-to-end", async () => {
    const input = [REAL_PNG, MISLABELLED_DOCX, LABELLED_DOCX, REAL_JPG];
    const r = await plan(input, { supportsVision: true });
    expect(r.imageAttachments).toHaveLength(2);
    expect(r.nonImageAttachments).toHaveLength(2);
    expect(r.imageAttachments.length + r.nonImageAttachments.length).toBe(input.length);
  });

  it("G8: orchestrator stays bounded, so it cannot silently re-monolith", () => {
    const start = body.indexOf("async function buildRelayUserContent");
    expect(start).toBeGreaterThan(-1);
    const rest = body.slice(start);
    const end = rest.indexOf("\n}\n");
    const fnLines = rest.slice(0, end + 3).split("\n").length;
    // generous cap: catches a true re-monolith without pinning today's exact shape
    expect(fnLines).toBeLessThanOrEqual(70);
  });

  it("G9: no silencing escape hatches were used to buy the complexity win", () => {
    expect(body).not.toMatch(/eslint-disable[^\n]*cognitive-complexity/);
    expect(body).not.toMatch(/catch\s*\{\s*\}/); // bare catch
    expect(body).not.toMatch(/catch\s*\([^)]*\)\s*\{\s*\}/); // empty catch
  });
});
