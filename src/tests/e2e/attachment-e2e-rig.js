#!/usr/bin/env node
// ═══════════════════════════════════════════════════════════════════
// P5: Attachment Manifest E2E Stress Rig
// Measures prompt tokens + latency across file-count sweeps (1/5/20/50)
// and file types (txt/pdf/docx/xlsx/png) — manifest-first vs legacy inline.
//
// Run: node src/tests/e2e/attachment-e2e-rig.js [--quick]
// ═══════════════════════════════════════════════════════════════════

const path = require("path");
const fs = require("fs");
const os = require("os");
const { performance } = require("perf_hooks");

const { normalizeAttachments } = require("../../ai/asset-normalizer");
const { AttachmentRegistry, buildAttachmentManifest, readAttachment } = require("../../chatroom/attachment-registry");
const { buildEngineUserMessageParts } = require("../../ai/engine");

const PNG_1PX = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);
const QUICK = process.argv.includes("--quick");
const SWEEPS = QUICK ? [1, 5, 20] : [1, 5, 20, 50];

// ── Token estimate: ~4 chars/token for English + manifest structure ──
function estTokens(chars) {
  return Math.ceil(chars / 4);
}

// ── Fixture generators (large realistic docs: ~40K chars each = the danger zone) ──
function makeTxt(n) {
  let s = "";
  for (let i = 0; i < n; i++)
    s += `Section ${i}: Lorem ipsum dolor sit amet, consectetur adipiscing elit. Revenue line ${i * 137} AUD. `;
  return s;
}
function makeCsv(rows, cols) {
  const out = ["seq," + Array.from({ length: cols }, (_, c) => `col_${c}`).join(",")];
  for (let r = 0; r < rows; r++) out.push(`${r},` + Array.from({ length: cols }, (_, c) => `v${r}_${c}`).join(","));
  return out.join("\n");
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "p5-rig-"));

// Single owner for fixture descriptors: writes the bytes AND derives every
// field. Was copied 4x (one copy claimed size:12000 for a 37KB file); callers
// now pass (kind, fileName, body), so no copy can drift.
const MIME = { txt: "text/plain", csv: "text/csv", png: "image/png" };
function makeAttachment(kind, fileName, body) {
  const localPath = path.join(tmp, fileName);
  fs.writeFileSync(localPath, body);
  return {
    localPath,
    type: kind === "png" ? "image" : "file",
    mimeType: MIME[kind],
    name: fileName,
    size: fs.statSync(localPath).size,
    channel: "telegram",
  };
}
const results = [];
let totalPass = 0,
  totalFail = 0;
function check(name, cond) {
  if (cond) {
    totalPass++;
  } else {
    totalFail++;
    console.log(`    ❌ ${name}`);
  }
}

async function runSweep(count, label) {
  const files = [];
  // Mix: 60% large txt (~40K chars), 20% csv (2000 rows), 20% png (1KB)
  for (let i = 1; i <= count; i++) {
    if (i % 5 === 4) files.push(makeAttachment("csv", `data-${label}-${i}.csv`, makeCsv(2000, 8)));
    else if (i % 5 === 0) files.push(makeAttachment("png", `img-${label}-${i}.png`, PNG_1PX));
    else files.push(makeAttachment("txt", `doc-${label}-${i}.txt`, makeTxt(8000))); // ~40K chars = P2 guard territory
  }

  // ── Phase 1: normalize ──
  const t0 = performance.now();
  const normalized = await normalizeAttachments(files, {
    extractDocuments: true,
    extractSpreadsheet: true,
    maxDocumentChars: 60000, // rig: full extraction to stress-test the guard
  });
  const normalizeMs = Math.round(performance.now() - t0);

  // ── Phase 2: registry + manifest ──
  const t1 = performance.now();
  const reg = new AttachmentRegistry();
  reg.registerTurn(normalized, {});
  reg.assignDisplayIds();
  const manifest = buildAttachmentManifest(reg.list());
  const manifestMs = Math.round(performance.now() - t1);
  const manifestText = String(manifest?.text || "");
  const manifestTokens = estTokens(manifestText.length);

  // ── Phase 3: engine user-content (the actual prompt that would hit the LLM) ──
  const t2 = performance.now();
  // Simulate real routingEngine output (production: routingEngine.routeRequest() assigns
  // a mode per asset — extract for text docs, raw for images). Guard loop skips assets without routes.
  const fakeRoutes = normalized.map((a) => ({
    assetId: a.id,
    assetType: a.assetType,
    mode: a.assetType === "image" ? "raw" : "extract",
  }));
  const parts = buildEngineUserMessageParts({
    userText: "Summarise the attached files for the quarterly review.",
    attachments: normalized,
    routePlan: { normalizedAssets: normalized, assetRoutes: fakeRoutes },
    recentAssetHandles: [],
    attachmentManifest: manifestText, // engine expects string
  });
  const engineMs = Math.round(performance.now() - t2);
  const content = parts?.content ?? parts;
  const promptText = Array.isArray(content)
    ? content
        .map((c) => (typeof c === "string" ? c : typeof c?.text === "string" ? c.text : JSON.stringify(c)))
        .join("\n")
    : String(content ?? "");
  const promptTokens = estTokens(promptText.length);

  // ── Phase 4: on-demand read (LLM calls read_attachment) ──
  const t3 = performance.now();
  const listed = reg.list();
  const first = listed[Math.min(1, listed.length - 1)];
  const rd = await readAttachment(reg, first?.attachmentId || first?.assetId, { query: "revenue" });
  const readMs = Math.round(performance.now() - t3);

  // ── Phase 5: legacy comparison (inline everything, P2-guard OFF) ──
  const legacyChars = normalized.reduce((sum, a) => {
    const t = a?.extraction?.text || "";
    return sum + String(t).length;
  }, 0);
  const legacyTokens = estTokens(legacyChars);

  const row = {
    files: count,
    normalizeMs,
    manifestMs,
    engineMs,
    readMs,
    manifestTokens,
    promptTokens,
    legacyTokens,
    savings: legacyTokens > 0 ? Math.round((1 - promptTokens / legacyTokens) * 100) : 0,
    readOk: rd?.success === true,
  };
  results.push(row);

  // ── Assertions ──
  check(`${label}: all ${count} registered`, reg.list().length === count);
  check(`${label}: manifest compact (< 8KB)`, manifestText.length < 8192);
  check(`${label}: prompt tokens sane`, promptTokens < legacyTokens * 0.5 || legacyTokens < 5000);
  check(`${label}: on-demand read works`, rd?.success === true);

  console.log(
    `  ${label.padEnd(6)} norm=${String(normalizeMs).padStart(5)}ms  manifest=${String(manifestMs).padStart(4)}ms  engine=${String(engineMs).padStart(4)}ms  read=${String(readMs).padStart(4)}ms  │  prompt≈${String(promptTokens).padStart(6)} tok (legacy≈${String(legacyTokens).padStart(7)})  節省 ${row.savings}%`,
  );
}

(async () => {
  console.log("═══ P5 Attachment E2E Rig — file-count sweep ═══\n");
  console.log(`  ${"(files)".padEnd(8)}${"timings".padEnd(46)}│  token budget\n`);
  for (const n of SWEEPS) {
    await runSweep(n, `${n}-file`);
  }

  // ── Stability: repeated read calls (simulates LLM reading 5 files on demand) ──
  console.log("\n── On-demand read stability (5 sequential reads) ──");
  const bigReg = new AttachmentRegistry();
  const bigFiles = [];
  for (let i = 1; i <= 5; i++) bigFiles.push(makeAttachment("txt", `stab-${i}.txt`, makeTxt(300)));
  const bigNorm = await normalizeAttachments(bigFiles, { extractDocuments: true, maxDocumentChars: 4000 });
  bigReg.registerTurn(bigNorm, {});
  bigReg.assignDisplayIds();
  const t = performance.now();
  let okReads = 0;
  for (const r of bigReg.list()) {
    const rd = await readAttachment(bigReg, r.attachmentId, { query: "revenue" });
    if (rd?.success) okReads++;
  }
  const seqMs = Math.round(performance.now() - t);
  check("stability: 5 sequential reads all ok", okReads === 5);
  console.log(`  5 reads ok=${okReads}/5 in ${seqMs}ms total`);

  console.log(`\n═══ RESULT: ${totalPass} passed, ${totalFail} failed ═══`);

  // ── Summary table for report ──
  console.log("\nfiles │ prompt tokens │ legacy tokens │ savings");
  console.log("──────┼───────────────┼───────────────┼────────");
  for (const r of results) {
    console.log(
      `${String(r.files).padStart(5)} │ ${String(r.promptTokens).padStart(13)} │ ${String(r.legacyTokens).padStart(13)} │ ${r.savings}%`,
    );
  }

  fs.rmSync(tmp, { recursive: true, force: true });
  // Exit code only. A hard exit() under a runner kills the shard mid-flush and
  // hides the stack; a thrown error is now the single fatal path (exit 1).
  process.exitCode = totalFail ? 1 : 0;
})();
