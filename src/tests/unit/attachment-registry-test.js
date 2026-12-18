/** P1 Attachment Registry unit test — plain node, no framework */
"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");
const {
  AttachmentRegistry,
  buildAttachmentManifest,
  readAttachment,
  BUDGET,
} = require("../../chatroom/attachment-registry");

let pass = 0,
  fail = 0;
const t = (name, cond) => {
  if (cond) {
    pass++;
    console.log(`  ✓ ${name}`);
  } else {
    fail++;
    console.error(`  ✗ ${name}`);
  }
};

// ── fixtures ──
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "attreg-"));
const docPath = path.join(tmp, "quarterly-report.txt");
fs.writeFileSync(
  docPath,
  "INTRO\n\nRevenue grew 42 percent this quarter driven by ANZ expansion.\n\nEXPENSES\n\nOperating expenses fell 3 percent year on year.\n\nRISK\n\nFX exposure remains the primary downside risk for FY27.",
);

console.log("1. Registry register/resolve");
const reg = new AttachmentRegistry();
const assets = [
  {
    id: "asset_a",
    assetType: "pdf",
    name: "quarterly-report.txt",
    mimeType: "text/plain",
    transport: { localPath: docPath, sizeBytes: 1234567 },
    extraction: { status: "ok", text: "Revenue grew 42 percent", truncated: true },
  },
  {
    id: "asset_b",
    assetType: "document",
    name: "contract-draft.docx",
    mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    transport: { localPath: path.join(tmp, "c.docx"), sizeBytes: 348000 },
    extraction: { status: "ok", text: "x".repeat(5000) },
  },
  {
    id: "asset_c",
    assetType: "spreadsheet",
    name: "budget-2026.xlsx",
    transport: { localPath: path.join(tmp, "b.xlsx"), sizeBytes: 90000 },
    extraction: { status: "processing" },
  },
];
reg.registerTurn(assets, { assetRoutes: [{ assetId: "asset_a", mode: "extract" }] });
reg.assignDisplayIds();
t("registers 3 assets", reg.size() === 3);
t(
  "issues att_01..att_03 display ids",
  reg
    .list()
    .map((r) => r.attachmentId)
    .join(",") === "att_01,att_02,att_03",
);
t("resolves by att id", reg.resolve("att_01")?.name === "quarterly-report.txt");
t("resolves by filename", reg.resolve("quarterly-report.txt")?.attachmentId === "att_01");
t("resolves by assetId", reg.resolve("asset_b")?.attachmentId === "att_02");
t("fuzzy resolve rejects nonsense", reg.resolve("zzz-nope") === null);

// [2026-11-08] Unicode space regression — Fay lane 11-05: macOS screenshot filename
// stores U+202F NARROW NO-BREAK SPACE before "PM"; LLM queried with plain U+0020
// and resolve() returned null despite the name being visually identical (0%→50% fail).
console.log("1b. Unicode-normalised resolve (U+202F vs U+0020)");
const regN = new AttachmentRegistry();
const nbspName = "Screenshot 2026-11-05 at 12.21.20\u202FPM.png"; // real macOS form
regN.registerTurn([
  {
    id: "asset_s",
    assetType: "image",
    name: nbspName,
    mimeType: "image/png",
    transport: { localPath: path.join(tmp, "s.png"), sizeBytes: 2048 },
  },
]);
regN.assignDisplayIds();
t(
  "plain-space query resolves U+202F filename (the 11-05 failure)",
  regN.resolve("Screenshot 2026-11-05 at 12.21.20 PM.png")?.attachmentId === "att_01",
);
t("exact U+202F query still resolves", regN.resolve(nbspName)?.attachmentId === "att_01");
t(
  "U+00A0 (nbsp) query also resolves via NFKC fold",
  regN.resolve("Screenshot 2026-11-05 at 12.21.20\u00A0PM.png")?.attachmentId === "att_01",
);
t(
  "case-insensitive match intact after NFKC",
  regN.resolve("screenshot 2026-11-05 at 12.21.20 pm.png")?.attachmentId === "att_01",
);
t(
  "substring fuzzy match intact (U+0020 query, U+202F stored)",
  regN.resolve("Screenshot 2026-11-05")?.attachmentId === "att_01",
);
t("nonsense still rejected", regN.resolve("zzz-nope") === null);

console.log("2. Manifest builder");
const m = buildAttachmentManifest(reg.list());
t("manifest has header", m.text.startsWith("[YOY Attachment Manifest"));
t("manifest has 3 lines", m.count === 3 && m.lines.length === 3);
t("manifest line includes name+size", m.lines[0].includes("quarterly-report.txt") && m.lines[0].includes("1.2MB"));
t("manifest instructs read_attachment", m.footer.includes("read_attachment"));
const mEmpty = buildAttachmentManifest([]);
t("empty records → null", mEmpty === null);

console.log("3. Retention (200, not 12)");
const reg2 = new AttachmentRegistry();
const many = Array.from({ length: 230 }, (_, i) => ({
  id: `a${i}`,
  assetType: "document",
  name: `f${i}.txt`,
  transport: { localPath: docPath },
}));
reg2.registerTurn(many);
t("evicts beyond 200", reg2.size() === BUDGET.HANDLE_RETENTION && reg2.size() === 200);
t("oldest evicted first", reg2.list()[0].name === "f30.txt");

console.log("4. readAttachment on-demand");
(async () => {
  const reg3 = new AttachmentRegistry();
  reg3.registerTurn([
    {
      id: "z1",
      assetType: "document",
      name: "quarterly-report.txt",
      transport: { localPath: docPath },
      extraction: { status: "ok" },
    },
  ]);
  reg3.assignDisplayIds();

  const full = await readAttachment(reg3, "att_01");
  t("full read succeeds", full.success === true && full.text.length > 100);

  const q = await readAttachment(reg3, "att_01", { query: "revenue grew" });
  t(
    "query mode returns matching segment",
    q.success && q.meta.matchedSegments >= 1 && q.text.length < full.text.length,
  );
  const q2 = await readAttachment(reg3, "att_01", { query: "nonexistent-term-xyz" });
  t("query miss falls back to full", q2.success && q2.meta.fellBackToFull === true);

  const st = await readAttachment(reg3, "att_01", { mode: "structure" });
  t("structure mode returns metadata", st.success && st.text.includes("File: quarterly-report.txt"));

  const miss = await readAttachment(reg3, "att_99");
  t("unknown id → helpful error", miss.success === false && miss.error.includes("not found"));
  const regGone = new AttachmentRegistry();
  regGone.registerTurn([
    { id: "g1", assetType: "pdf", name: "gone.pdf", transport: { localPath: "/tmp/definitely-missing-gone.pdf" } },
  ]);
  const gone = await readAttachment(regGone, "g1");
  t("missing file → re-attach hint", gone.success === false && gone.error.includes("re-attach"));

  console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exitCode = fail > 0 ? 1 : 0;
})();
