/**
 * YOY End-to-End Multimodal Pipeline Integration Test
 * v1.5.104 — Step 8P
 *
 * Simulates real files through the COMPLETE pipeline:
 * normalizeAttachments → RoutingEngine.routeRequest → PreflightBudgeter.buildPreflight → executeRoutingActions
 */

const path = require("path");
const fs = require("fs");
const os = require("os");

const { normalizeAttachments } = require("../ai/asset-normalizer");
const { RoutingEngine } = require("../ai/routing-engine");
const { PreflightBudgeter } = require("../ai/preflight-budgeter");
const { executeRoutingActions } = require("../ai/routing-actions");

const router = new RoutingEngine();
const budgeter = new PreflightBudgeter();

// Single owner for the pass/fail ritual (counting, ✅/❌ lines, the
// "Results:" trailer and the exitCode-never-exit rule) is
// tests/helpers/micro-harness (PR #2366); this was one of the 14 hand-copied
// prologues. assert() below is a 1-line adapter onto test(), not a second
// implementation of the ritual.
const { test, assert: assertOk, summary } = require("./helpers/micro-harness");
function assert(cond, label) {
  test(label, () => assertOk(cond));
}

// === Temp test files ===
const tmpDir = path.join(os.tmpdir(), "yoy-e2e-" + Date.now());
fs.mkdirSync(tmpDir, { recursive: true });

const csvPath = path.join(tmpDir, "sales.csv");
fs.writeFileSync(csvPath, "Date,Product,Revenue\n2026-01-01,Widget A,1500\n2026-01-02,Widget B,2300\n");

const txtPath = path.join(tmpDir, "notes.txt");
fs.writeFileSync(txtPath, "Meeting Notes March 11\nTopics: rebuild\nAction: e2e test\n");

const pngBuf = Buffer.from(
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c6260000000020001e221bc330000000049454e44ae426082",
  "hex",
);
const pngPath = path.join(tmpDir, "shot.png");
fs.writeFileSync(pngPath, pngBuf);

console.log("🧪 YOY End-to-End Multimodal Pipeline Test\n");

(async () => {
  try {
    // =============== TEST 1: CSV ===============
    console.log("--- 1. CSV Spreadsheet ---");
    const csvAtt = {
      type: "file",
      name: "sales.csv",
      mimeType: "text/csv",
      size: fs.statSync(csvPath).size,
      localPath: csvPath,
    };

    const n1 = await normalizeAttachments([csvAtt]);
    assert(n1.length === 1, "Normalize: 1 asset");
    assert(n1[0].assetType === "spreadsheet", "Type: spreadsheet");

    const r1 = await router.routeRequest({ provider: "openai", model: "gpt-4o", attachments: [csvAtt] });
    assert(r1.overallMode === "extract", "Route: extract mode");
    assert(r1.actions.includes("extract-spreadsheet-data"), "Action: extract-spreadsheet-data");

    const p1 = budgeter.buildPreflight("gpt-4o", "Analyze sales", n1);
    assert(p1 != null, "Preflight: built");
    assert(p1.decision === "allow" || p1.decision === "warn", "Preflight: allow/warn");

    const e1 = await executeRoutingActions(n1[0], r1.actions);
    assert(e1 != null, "Execute: actions ran");
    console.log("");

    // =============== TEST 2: Text Doc ===============
    console.log("--- 2. Text Document ---");
    const txtAtt = {
      type: "file",
      name: "notes.txt",
      mimeType: "text/plain",
      size: fs.statSync(txtPath).size,
      localPath: txtPath,
    };

    const n2 = await normalizeAttachments([txtAtt]);
    assert(n2.length === 1, "Normalize: 1 asset");
    assert(n2[0].assetType === "document" || n2[0].assetType === "generic_file", "Type: document or generic_file");

    const r2 = await router.routeRequest({ provider: "openai", model: "gpt-4o", attachments: [txtAtt] });
    assert(r2.overallMode === "extract", "Route: extract mode");

    const p2 = budgeter.buildPreflight("gpt-4o", "Summarize notes", n2);
    assert(p2 != null, "Preflight: built");

    const e2 = await executeRoutingActions(n2[0], r2.actions);
    assert(e2 != null, "Execute: actions ran");
    console.log("");

    // =============== TEST 3: Image ===============
    console.log("--- 3. Image ---");
    const imgAtt = {
      type: "image",
      name: "shot.png",
      mimeType: "image/png",
      size: pngBuf.length,
      localPath: pngPath,
      url: `data:image/png;base64,${pngBuf.toString("base64")}`,
    };

    const n3 = await normalizeAttachments([imgAtt]);
    assert(n3.length === 1, "Normalize: 1 asset");
    assert(n3[0].assetType === "image", "Type: image");

    const r3 = await router.routeRequest({ provider: "openai", model: "gpt-4o", attachments: [imgAtt] });
    assert(r3.overallMode !== "text-only", "Route: not text-only");
    assert(r3.attachmentContext.hasAttachments === true, "Attachment context: image present");
    assert(r3.attachmentContext.attachmentOnly === true, "Attachment context: attachment-only message");
    assert(r3.attachmentContext.assets[0].extractionStatus !== "unknown", "Attachment context: image status surfaced");

    const p3 = budgeter.buildPreflight("gpt-4o", "Describe image", n3);
    assert(p3 != null, "Preflight: built");
    assert(p3.decision === "allow" || p3.decision === "warn", "Preflight: allow/warn");
    console.log("");

    // =============== TEST 4: Audio ===============
    console.log("--- 4. Audio ---");
    const audioAtt = { type: "audio", name: "memo.mp3", mimeType: "audio/mpeg", size: 500000 };

    const n4 = await normalizeAttachments([audioAtt]);
    assert(n4.length === 1, "Normalize: 1 asset");
    assert(n4[0].assetType === "audio", "Type: audio");

    const r4 = await router.routeRequest({ provider: "openai", model: "gpt-4o", attachments: [audioAtt] });
    assert(r4.actions.includes("extract-audio-transcript"), "Action: extract-audio-transcript");

    const p4 = budgeter.buildPreflight("gpt-4o", "Transcribe", n4);
    assert(p4 != null, "Preflight: built");
    console.log("");

    // =============== TEST 5: Video ===============
    console.log("--- 5. Video ---");
    const videoAtt = { type: "video", name: "demo.mp4", mimeType: "video/mp4", size: 5000000 };

    const n5 = await normalizeAttachments([videoAtt]);
    assert(n5.length === 1, "Normalize: 1 asset");
    assert(n5[0].assetType === "video", "Type: video");

    const r5 = await router.routeRequest({ provider: "openai", model: "gpt-4o", attachments: [videoAtt] });
    assert(
      r5.actions.some((a) => a.includes("video")),
      "Action: video extraction",
    );

    const p5 = budgeter.buildPreflight("gpt-4o", "Describe video", n5);
    assert(p5 != null, "Preflight: built");
    console.log("");

    // =============== TEST 6: Mixed Multi-File ===============
    console.log("--- 6. Mixed Multi-File Drop ---");
    const rMixed = await router.routeRequest({
      provider: "openai",
      model: "gpt-4o",
      attachments: [csvAtt, imgAtt, audioAtt],
    });
    assert(rMixed.normalizedAssets.length === 3, "Mixed: 3 assets normalized");
    assert(rMixed.assetRoutes.length === 3, "Mixed: 3 routes generated");
    assert(rMixed.actions.length > 0, "Mixed: has actions");

    const types = rMixed.normalizedAssets.map((a) => a.assetType);
    assert(types.includes("spreadsheet"), "Mixed: spreadsheet present");
    assert(types.includes("image"), "Mixed: image present");
    assert(types.includes("audio"), "Mixed: audio present");

    const pMixed = budgeter.buildPreflight("gpt-4o", "Process all files", rMixed.normalizedAssets);
    assert(pMixed != null, "Mixed: preflight built");
    console.log("");

    // =============== TEST 7: Edge Cases ===============
    console.log("--- 7. Edge Cases ---");
    assert((await normalizeAttachments([])).length === 0, "Empty → empty");
    assert((await normalizeAttachments(null)).length === 0, "Null → empty");
    assert((await normalizeAttachments(undefined)).length === 0, "Undefined → empty");

    const rEmpty = await router.routeRequest({ provider: "openai", model: "gpt-4o", attachments: [] });
    assert(rEmpty.overallMode === "text-only", "No attachments → text-only");

    const unknownAtt = { type: "file", name: "data.xyz", mimeType: "application/octet-stream", size: 1000 };
    const nU = await normalizeAttachments([unknownAtt]);
    assert(nU.length === 1, "Unknown file normalizes");
    console.log("");

    // Cleanup — a leaked tmp dir must be visible in CI, not swallowed.
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch (e) {
      console.error(`⚠️ cleanup failed for ${tmpDir}: ${e.message}`);
    }

    console.log("==================================================");
    const failedCount = await summary();
    if (failedCount === 0) console.log("🎉 ALL E2E PIPELINE TESTS PASSED!");
    else console.log(`⚠️ ${failedCount} test(s) failed`);
    console.log("==================================================");
  } catch (err) {
    console.error("💥 Error:", err.message);
    console.error(err.stack);
    process.exitCode = 1;
  }
})();
