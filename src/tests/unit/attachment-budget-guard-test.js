/** P2 Budget Guard test — locks the manifest-first inline policy */
"use strict";
const { buildEngineUserMessageParts } = require("../../ai/engine");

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

const mkAsset = (id, name, text) => ({
  id,
  assetType: "pdf",
  name,
  mimeType: "application/pdf",
  transport: { localPath: "/tmp/" + name, sizeBytes: 1000 },
  extraction: { status: "ok", text, truncated: false },
});

// Single owner for "build a plan, flatten it, count manifest-only notices".
// Every block below asks the engine the same two questions.
const plan = (assets, extra = {}) => {
  const routePlan = { normalizedAssets: assets, assetRoutes: assets.map((a) => ({ assetId: a.id, mode: "extract" })) };
  const flat = JSON.stringify(
    buildEngineUserMessageParts({ userText: "hi", attachments: [], routePlan, ...extra }).content,
  );
  return { flat, notInlined: (flat.match(/content NOT inlined/g) || []).length };
};

console.log("1. Small files (≤3000 chars) still inline");
{
  const { flat, notInlined } = plan([mkAsset("a1", "small.pdf", "SMALL CONTENT ".repeat(100))]); // ~1500 chars
  t("small text inlined", flat.includes("SMALL CONTENT"));
  t("no manifest-only notice", notInlined === 0);
}

console.log("2. Large file alone (1 file, 40K chars) — still inline under budget");
{
  const { flat, notInlined } = plan([mkAsset("b1", "big.pdf", "X".repeat(40000))]);
  t("40K single file inlined (≤2 files, within 60K)", flat.includes("XXXX") && notInlined === 0);
}

console.log("3. MANY large files (5 × 40K) — manifest-only beyond first 1-2");
{
  const assets = Array.from({ length: 5 }, (_, i) =>
    mkAsset("c" + i, "doc" + i + ".pdf", String.fromCharCode(65 + i).repeat(40000)),
  );
  const { flat, notInlined } = plan(assets);
  t("ALL 5 large files manifest-only (5 text files > 2 threshold)", notInlined === 5);
  t("manifest-only notice points at read_attachment", flat.includes("read_attachment") && flat.includes("doc0.pdf"));
  t("no large content inlined (AAAA absent)", !flat.includes("AAAA"));
}

console.log("3b. Exactly 2 files within budget (2 × 25K = 50K ≤ 60K) — both inline");
{
  const { flat, notInlined } = plan([
    mkAsset("e0", "two-a.pdf", "J".repeat(25000)),
    mkAsset("e1", "two-b.pdf", "K".repeat(25000)),
  ]);
  t("both files inlined (50K within 60K budget)", flat.includes("JJJJ") && flat.includes("KKKK"));
  t("no manifest-only notice", notInlined === 0);
}

console.log("3c. 3 large files — 3rd exceeds 60K budget → manifest-only");
{
  const assets = [
    mkAsset("f0", "three-a.pdf", "M".repeat(30000)),
    mkAsset("f1", "three-b.pdf", "N".repeat(25000)),
    mkAsset("f2", "three-c.pdf", "O".repeat(30000)),
  ];
  const { flat, notInlined } = plan(assets);
  t("3+ large files → ALL manifest-only (design: multi-file = manifest-first)", notInlined === 3);
  t("no large content leaked inline", !flat.includes("MMMM") && !flat.includes("NNNN") && !flat.includes("OOOO"));
}

console.log("4. Vision branch unaffected (image + manifest still co-exist)");
{
  const img = { type: "image", name: "photo.jpg", mimeType: "image/jpeg", url: "data:image/jpeg;base64,AAAA" };
  const { flat, notInlined } = plan([mkAsset("d1", "report.pdf", "R".repeat(80000))], {
    attachments: [img],
    attachmentManifest: "[YOY Attachment Manifest v1 — 1 file]",
  });
  t("vision content has image", flat.includes("image_url"));
  t("vision branch includes manifest", flat.includes("[YOY Attachment Manifest"));
  t("80K single file over 60K budget → manifest-only", notInlined === 1);
}

console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
if (fail > 0) throw new Error(`attachment-budget-guard: ${fail} failed`);
