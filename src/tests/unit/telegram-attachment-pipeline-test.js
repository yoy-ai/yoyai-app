// P4: Telegram attachment → normalizeAttachments → AttachmentRegistry integration test
// Verifies telegram.js attachment shape {url,dataURI,localPath,type,mimeType,name,size} + channel stamp
// flows through the same manifest pipeline as desktop attachments (design §5.5).
//
// Run: node src/tests/unit/telegram-attachment-pipeline-test.js

const assert = require("assert");
const path = require("path");
const fs = require("fs");
const os = require("os");

const { normalizeAttachments } = require("../../ai/asset-normalizer");
const { AttachmentRegistry, buildAttachmentManifest, readAttachment } = require("../../chatroom/attachment-registry");

// ── Fixture: mimic exactly what telegram.js downloadFile() returns (line 277-386) ──
function telegramDocAttachment(name, absPath, size) {
  return {
    // telegram.js non-image shape: localPath only, no url (avoids giant data URIs in IPC)
    localPath: absPath,
    type: "file",
    mimeType: name.endsWith(".txt")
      ? "text/plain"
      : "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    name,
    size,
    channel: "telegram", // P4 stamp
    messageId: "9001",
  };
}

function telegramImageAttachment(name, absPath, dataUri, size) {
  return {
    url: dataUri,
    localPath: absPath,
    type: "image",
    mimeType: "image/png",
    name,
    size,
    channel: "telegram", // P4 stamp
    messageId: "9002",
  };
}

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "tg-att-p4-"));
const docPath = path.join(tmpDir, "notes.txt");
fs.writeFileSync(docPath, "Quarterly figures: revenue 1.2M AUD, expenses 800K, net 400K. Sydney office headcount 12.");

const imgPath = path.join(tmpDir, "photo.png");
// 1x1 transparent PNG
fs.writeFileSync(
  imgPath,
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
    "base64",
  ),
);

let passed = 0,
  failed = 0;
function check(name, cond) {
  if (cond) {
    passed++;
    console.log(`  ✅ ${name}`);
  } else {
    failed++;
    console.log(`  ❌ ${name}`);
  }
}

// buildAttachmentManifest returns a string in the plain path and {text} in the
// compact path; the unwrap was copy-pasted three times — one owner instead.
function manifestText(m) {
  return String(m?.text || m || "");
}

(async () => {
  console.log("── P4 Telegram Attachment Pipeline Test ──\n");

  // ── T1: telegram doc shape normalizes without error ──
  const tgDoc = telegramDocAttachment("notes.txt", docPath, 90);
  const normalized = await normalizeAttachments([tgDoc], {
    extractDocuments: true,
    extractAudio: false,
    extractVideo: false,
    extractSpreadsheet: false,
    maxDocumentChars: 4000,
  });
  check("T1.1 normalizeAttachments accepts telegram shape", normalized.length === 1);
  check("T1.2 channel survives normalize (source.channel)", normalized[0]?.source?.channel === "telegram");
  check("T1.3 localPath derived", typeof normalized[0]?.transport?.localPath === "string");

  // ── T2: registry registers telegram attachment + manifest includes it ──
  const reg = new AttachmentRegistry();
  reg.registerTurn(normalized, { provider: "zai", model: "glm-5.3-flash" });
  reg.assignDisplayIds();
  const list = reg.list();
  check("T2.1 registry has 1 record", list.length === 1);
  check("T2.2 record keeps channel=telegram", list[0]?.channel === "telegram");
  const manifest = buildAttachmentManifest(list);
  const mText = manifestText(manifest);
  check("T2.3 manifest string references filename", mText.includes("notes.txt"));
  check("T2.4 manifest references read_attachment", mText.includes("read_attachment"));

  // ── T3: readAttachment resolves by att id with channel intact ──
  const id = list[0].attachmentId;
  const read = await readAttachment(reg, id, { query: "revenue" });
  check("T3.1 readAttachment ok", read?.success === true && typeof read?.text === "string");
  const text = String(read?.text || read?.excerpt || "");
  check("T3.2 content query hits revenue figure", text.includes("1.2M") || text.includes("revenue"));

  // ── T4: mixed telegram batch (image + doc) — same turn, manifest-first guard applies ──
  const tgImg = telegramImageAttachment("photo.png", imgPath, "data:image/png;base64,iVBORw0KGgo=", 95);
  const batch = await normalizeAttachments([tgImg, tgDoc], {
    extractDocuments: true,
    maxDocumentChars: 4000,
  });
  const reg2 = new AttachmentRegistry();
  reg2.registerTurn(batch, { provider: "zai", model: "glm-5.3-flash" });
  reg2.assignDisplayIds();
  const m2 = buildAttachmentManifest(reg2.list());
  const m2Text = manifestText(m2);
  check("T4.1 batch manifest lists 2 files", (m2Text.match(/att_/g) || []).length >= 2);
  check(
    "T4.2 image recorded as image type",
    reg2.list().some((r) => r.kind === "image" || r.assetType === "image"),
  );

  // ── T5: multi-file telegram flood (simulates 20-file media group) — no crash, manifest only ──
  const flood = [];
  for (let i = 1; i <= 20; i++) {
    const p = path.join(tmpDir, `flood-${i}.txt`);
    fs.writeFileSync(p, `File ${i} content `.repeat(200)); // ~2.4KB each, below inline fast path
    flood.push(telegramDocAttachment(`flood-${i}.txt`, p, 2400));
  }
  const floodNorm = await normalizeAttachments(flood, { extractDocuments: true, maxDocumentChars: 4000 });
  const reg3 = new AttachmentRegistry();
  reg3.registerTurn(floodNorm, {});
  reg3.assignDisplayIds();
  const m3 = buildAttachmentManifest(reg3.list());
  const m3Text = manifestText(m3);
  check("T5.1 20-file flood registers without crash", reg3.list().length === 20);
  check("T5.2 manifest stays compact (< 8KB for 20 files)", m3Text.length < 8192);

  console.log(`\n── Result: ${passed} passed, ${failed} failed ──`);
  fs.rmSync(tmpDir, { recursive: true, force: true });
  // No process.exit: a throw keeps the stack, flushes stdout, and fails the
  // runner the same way, without killing a shared CI shard mid-file.
  if (failed) throw new Error(`${failed} assertion(s) failed in telegram attachment pipeline`);
})().catch((e) => {
  console.error("FATAL:", e);
  throw e;
});
