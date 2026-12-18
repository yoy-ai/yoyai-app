/**
 * [2026-11-21] #327 P0 attachment-content-never-reaches-model — characterization pin (backlog L145).
 *
 * Spec: construct a File whose bytes contain A4-SENTINEL-<unique>, drive the
 * REAL sendData.attachments mapping from index-tail.js (extracted from source,
 * never re-typed here), serialize the outgoing payload, and count how many
 * channels carry the sentinel — inline content OR an on-disk localPath whose
 * file bytes contain it. We assert on the PAYLOAD, NEVER on the model reply.
 *
 * This vitest has no it.failing (verified 08:58 run: parse error at it.failing),
 * so the defect is pinned as a CHARACTERIZATION, not a red suite:
 *   today hits === 0 (metadata only; bytes lost at the renderer->backend
 *   boundary; clean-experiment token DVUQ-MWPH0P7H = 0 disk hits).
 *
 * >>> FIX CONTRACT for whoever closes #327: your fix MUST make hits > 0 on
 * >>> this test — at that moment this pin goes RED on purpose. Flip the two
 * >>> assertions marked [FLIP-ON-#327-FIX], delete this paragraph, and the
 * >>> pin becomes the regression guard it was always meant to be.
 *
 * Convention: vitest globals style — no jest global (r110 lesson), CJS require.
 * eval note: the regex captures the mapping BODY ({...} verbatim from source);
 * we wrap it in `(a) =>` because the body references the arrow's parameter —
 * first draft eval'd the bare body and died on `a is not defined` (08:58).
 */
const fs = require("fs");
const os = require("os");
const path = require("path");

const SRC = path.join(__dirname, "..", "..", "renderer", "js", "index-tail.js");

// Extract the object literal the send handler maps attachments through.
// If a refactor moves/renames it, this throws — extraction rot must be loud.
function extractRealMapping() {
  const src = fs.readFileSync(SRC, "utf8");
  const m = src.match(/attachments\.map\(\s*\(a\)\s*=>\s*(\(\{[\s\S]*?\}\))\s*\)/);
  if (!m) throw new Error("sendData.attachments mapping not found in index-tail.js — update extraction anchor");
  // eslint-disable-next-line no-eval
  return eval(`(a) => ${m[1]}`);
}

describe("#327 attachment sentinel reaches payload (A4 files)", () => {
  let tmpRoot;
  let mapFn;

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "a4-sentinel-"));
    mapFn = extractRealMapping();
  });

  afterEach(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it("mapping anchor still exists in index-tail.js (guards extraction rot)", () => {
    expect(typeof mapFn).toBe("function");
  });

  it("dropped File bytes: sentinel channel count — pinned at 0 until #327 is fixed [FLIP-ON-#327-FIX]", () => {
    const SENTINEL = "A4-SENTINEL-9f3k2q7t";
    const fixturePath = path.join(tmpRoot, "probe-uq.txt");
    fs.writeFileSync(fixturePath, `clean-experiment token ${SENTINEL} embedded in file bytes`);

    // What index-tail.js actually receives for an in-page dropped File
    // (per #327 evidence: localPath/originalPath/path are all null there).
    const droppedFile = {
      type: "text/plain",
      url: "blob:yoyai/in-page-drop",
      name: "probe-uq.txt",
      mimeType: "text/plain",
      localPath: null,
      originalPath: null,
      path: null,
      mediaId: null,
      fileUrl: null,
      // the bytes a real File object carries but the mapping never reads:
      bytes: fs.readFileSync(fixturePath),
    };

    const payloadAttachment = mapFn(droppedFile);

    // Channel 1: sentinel inline in the serialized payload.
    let hits = JSON.stringify(payloadAttachment).includes(SENTINEL) ? 1 : 0;

    // Channel 2: localPath grounding to an on-disk file that HAS the bytes.
    const lp = payloadAttachment.localPath || payloadAttachment.originalPath;
    if (lp && fs.existsSync(lp) && fs.readFileSync(lp, "utf8").includes(SENTINEL)) hits += 1;

    // [FLIP-ON-#327-FIX] expect(hits).toBeGreaterThan(0);
    expect(hits).toBe(0); // pinned defect: bytes lost at renderer->backend boundary
  });
});
