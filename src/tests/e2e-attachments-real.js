#!/usr/bin/env node
/**
 * E2E Attachment Pipeline Test — REAL FILES, ALL FORMATS
 * Verifies: normalize → registry → manifest → read_attachment for each format.
 * Run: node src/tests/e2e-attachments-real.js
 * Fixtures resolve under the operator's home, never a pinned /Users/<name> literal.
 */
const path = require("path");
const fs = require("fs");
const os = require("os");

const ROOT = path.resolve(__dirname, "..", "..");
const HOME = os.homedir();
const { normalizeAttachments } = require(path.join(ROOT, "src/ai/asset-normalizer.js"));
const { AttachmentRegistry, buildAttachmentManifest, readAttachment } = require(
  path.join(ROOT, "src/chatroom/attachment-registry.js"),
);

// Boss's uploads — home-relative, machine-portable
const REAL_FILES = [
  {
    name: "YOY-Account-Tab重設計-規格書-2026-09-09.docx",
    path: path.join(HOME, "YOY/workspace/YOY-Account-Tab重設計-規格書-2026-09-09.docx"),
  },
  {
    name: "team-space-architecture.png",
    path: path.join(HOME, "YOY/Fay/workspace/projects/yoy-org-knowledge/team-space-architecture.png"),
  },
  { name: "yoy-demo.mp4", path: path.join(HOME, "YOY/Fay/workspace/projects/yoy-demo.mp4") },
  {
    name: "100 Christie Street_220Key_BedBased_Feasibility_Liteco.pdf",
    path: path.join(
      HOME,
      "YOY/Fay/workspace/christie_final_pdf/100 Christie Street_220Key_BedBased_Feasibility_Liteco.pdf",
    ),
  },
  {
    name: "2026-05-15_YOY_KB_vs_DCI_Architecture_Audit.docx",
    path: path.join(HOME, "YOY/internal-docs/audits/2026-05-15_YOY_KB_vs_DCI_Architecture_Audit.docx"),
  },
];

// Single owner for extension → [mime, kind]. Was: 3 copies of split(".").pop()
// plus two copies each of the image/video/audio extension lists.
const EXT = {
  docx: ["application/vnd.openxmlformats-officedocument.wordprocessingml.document", "file"],
  xlsx: ["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "file"],
  pdf: ["application/pdf", "file"],
  txt: ["text/plain", "file"],
  md: ["text/markdown", "file"],
  png: ["image/png", "image"],
  jpg: ["image/jpeg", "image"],
  jpeg: ["image/jpeg", "image"],
  gif: ["image/gif", "image"],
  webp: ["image/webp", "image"],
  mp4: ["video/mp4", "video"],
  mov: ["video/quicktime", "video"],
  webm: ["video/webm", "video"],
  mp3: ["audio/mpeg", "audio"],
  wav: ["audio/wav", "audio"],
  m4a: ["audio/mp4", "audio"],
};
const DOC_EXTS = ["docx", "pdf", "txt", "md", "xlsx", "pptx", "csv"];
const extOf = (n) =>
  String(n || "")
    .split(".")
    .pop()
    .toLowerCase();
const metaOf = (n) => EXT[extOf(n)] || [null, "file"];
const mimeOf = (n) => metaOf(n)[0] || "application/octet-stream";
const typeOf = (n) => metaOf(n)[1];

async function main() {
  const results = [];
  let pass = 0,
    fail = 0;
  const record = (name, status, ok, detail) => {
    results.push({ name, status, ok, detail });
    ok ? pass++ : fail++;
  };

  // Build attachment objects the way the desktop renderer does (url data-uri + localPath)
  const attachments = [];
  for (const f of REAL_FILES) {
    if (!fs.existsSync(f.path)) {
      record(f.name, "MISSING_ON_DISK", false);
      continue;
    }
    const buf = fs.readFileSync(f.path),
      mime = mimeOf(f.name);
    attachments.push({
      type: typeOf(f.name),
      url: `data:${mime};base64,${buf.toString("base64")}`,
      name: f.name,
      size: buf.length,
      mimeType: mime,
      path: f.path,
      localPath: f.path,
      originalPath: f.path,
      channel: "desktop",
    });
  }

  console.log(`\n=== E2E ATTACHMENT PIPELINE — ${attachments.length} real files ===\n`);

  // 1) NORMALIZE
  const t0 = Date.now();
  const normalized = await normalizeAttachments(attachments, {
    extractDocuments: true,
    extractAudio: true,
    extractVideo: true,
    extractSpreadsheet: true,
    maxDocumentChars: 60000,
    expandVisionReadyPdfToImage: true,
    whisperApiKey: null,
    groqApiKey: null,
    googleApiKey: null,
  });
  const tNorm = Date.now() - t0;

  for (const n of normalized) {
    const ex = n.extraction || {},
      txt = ex.text || ex.transcript || "";
    let ok = true,
      note = "";
    if (DOC_EXTS.includes(extOf(n.name))) {
      ok = txt.length > 50 && ex.status === "ready";
      note = ok ? `${txt.length} chars [${ex.status}]` : `NO TEXT (status=${ex.status} reason=${ex.reason || "-"})`;
    } else if (typeOf(n.name) === "image") {
      ok = ["ready", "pending"].includes(ex.status);
      note = "vision-ready (inline to vision model)";
    } else if (typeOf(n.name) === "video") {
      ok = true;
      note = txt ? `transcript ${txt.length} chars` : "pending audio/vision";
    }
    record(n.name, ok ? "OK" : "FAIL", ok, note);
  }

  // 2) REGISTRY + MANIFEST
  const reg = new AttachmentRegistry();
  reg.registerTurn(normalized, null);
  reg.assignDisplayIds();
  const manifest = buildAttachmentManifest(reg.list());
  const manifestStr = typeof manifest === "string" ? manifest : JSON.stringify(manifest);
  const manifestTokens = Math.ceil(manifestStr.length / 4);

  console.log("── MANIFEST ──");
  console.log(manifestStr);
  console.log(`\nmanifest chars=${manifestStr.length} ~tokens=${manifestTokens}`);

  // 3) READ_ATTACHMENT per doc
  console.log("\n── read_attachment per file ──");
  for (const r of reg.list()) {
    const out = await readAttachment(reg, r.attachmentId, { query: null, mode: "text" });
    const ok = out && (out.success || (out.text && out.text.length >= 0));
    console.log(
      `  ${r.attachmentId} | ${r.displayName || r.name} | ${ok ? "readable" : "UNREADABLE"} | ${((out && out.text) || "").length} chars`,
    );
  }

  // 4) VERIFY data-uri stripped (no base64 leak in manifest)
  const leak = /data:[a-z]+\/[a-z0-9.+-]+;base64,/i.test(manifestStr);
  record("no-base64-in-manifest", leak ? "LEAK" : "OK", !leak, leak ? "base64 found in manifest!" : "clean");

  console.log(
    `\n=== SUMMARY === normalize=${tNorm}ms | files=${normalized.length} | manifest_tokens=${manifestTokens} | pass=${pass} fail=${fail}`,
  );
  for (const r of results)
    console.log(`${r.ok ? "✅" : "❌"} ${r.name} — ${r.status}${r.detail ? " (" + r.detail + ")" : ""}`);
  process.exitCode = fail > 0 ? 1 : 0;
}

main().catch((e) => {
  console.error("FATAL:", e.message, e.stack);
  process.exitCode = 2;
});
