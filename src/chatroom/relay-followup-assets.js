// relay-followup-assets.js — follow-up document asset memory and rehydration family.

// Spreadsheets are extractable documents too (src/ai/asset-normalizer.js:104/123 returns
// "spreadsheet", src/ai/spreadsheet-extractor.js pulls cell text). Before this the
// allow-list was pdf|document only, so an attached .csv/.xlsx was classified correctly
// upstream and then silently dropped here — "what's in this spreadsheet?" answered
// with no attachment context at all.
const FOLLOW_UP_ASSET_TYPES = new Set(["pdf", "document", "spreadsheet"]);

function isFollowUpAsset(asset) {
  return !!asset && FOLLOW_UP_ASSET_TYPES.has(asset.assetType);
}

function followUpAssetLabel(assetType) {
  if (assetType === "pdf") return "PDF";
  if (assetType === "spreadsheet") return "spreadsheet";
  return "document";
}

function buildFollowUpAssetMemoryLine(assets = []) {
  const usableAssets = (Array.isArray(assets) ? assets : []).filter(isFollowUpAsset);
  if (usableAssets.length === 0) return "";
  if (usableAssets.length === 1) {
    const asset = usableAssets[0];
    const readinessText = asset.extractedTextReady ? "ready to reuse" : "still processing";
    return "[Recent document context available: " + (asset.name || asset.assetId) + " (" + readinessText + ")]";
  }

  const summaries = usableAssets.slice(0, 3).map((asset) => {
    const readinessText = asset.extractedTextReady ? "ready to reuse" : "still processing";
    return (asset.name || asset.assetId) + " (" + readinessText + ")";
  });
  return "[Recent document context available: " + summaries.join(" | ") + "]";
}

function detectDocumentFollowUpIntent(userText = "") {
  const text = String(userText || "")
    .trim()
    .toLowerCase();
  if (!text) return false;

  if (
    /^(yes|yeah|yep|ok|okay|sure|please|go ahead|do it|try again|extract|extract it|read it|read this|read the file|analyze it|analyse it|describe it|visual description|overall summary|summary|1\.|2\.)$/.test(
      text,
    )
  ) {
    return true;
  }

  const followUpPatterns = [
    /\b(summarise|summarize|explain|review|analyse|analyze|continue|expand on|go deeper on|what about|tell me about|extract|read|describe|visual)\b/,
    /\b(that|this|it|the document|the doc|the pdf|the file|the attachment|the one above|the previous pdf|the previous file)\b/,
    // R3 fix (2026-11-24, row A6 files:followup-assets-flat-transport): the gate
    // required the literal bigram "the file" / "the attachment", so the phrasing
    // users actually type — "quote the passphrase from THE ATTACHED FILE exactly"
    // — fell through and the attachment was never rehydrated. Measured on main
    // @957c0bbec: detectDocumentFollowUpIntent(...) === false for that sentence.
    /\b(attached file|attached document|attached pdf|attached spreadsheet|attached csv|attached json)\b/,
    /\b(page|section|paragraph|table|figure|bullet|part)\b/,
    /\b(again|more|next|rest of|same document|same file|go ahead|do it|please|already attached|attached in last few message|last few message|same pdf|use the attachment)\b/,
    // P3 (2026-09-25): Cantonese/Bilingual follow-up intent — the gate was
    // English-only, so Chinese/ Cantonese follow-ups ("sum 下呢個 file") never
    // matched and attachments were never rehydrated for CJK users.
    /(總結|撮要|摘要|講下|講一下|說明|解釋|分析|繼續|詳細|係咩|咩嚟|睇下|睇一下|讀下|讀取|抽出|提取|描述|總覽|頭先|啱啱|之前嗰|上一個|呢個|嗰個|個檔案|個file|個pdf|附件|再嚟|多啲|跟住落嚟|就得|得喇|好呀|好啊|係呀|唔該)/,
  ];
  const matchedCount = followUpPatterns.reduce((count, pattern) => count + (pattern.test(text) ? 1 : 0), 0);
  return matchedCount >= 1;
}

function selectRelevantFollowUpAssets(userText = "", assets = []) {
  const usableAssets = (Array.isArray(assets) ? assets : []).filter(isFollowUpAsset);
  if (usableAssets.length === 0) return [];

  const text = String(userText || "").toLowerCase();
  const scored = usableAssets.map((asset, index) => {
    let score = 0;
    if (asset.extractedTextReady) score += 3;
    if (asset.routeMode === "extract") score += 2;
    if (asset.name && text.includes(String(asset.name).toLowerCase())) score += 5;
    if (asset.assetType === "pdf" && /\bpdf\b/.test(text)) score += 2;
    if (asset.assetType === "document" && /\b(doc|docx|document)\b/.test(text)) score += 2;
    if (asset.assetType === "spreadsheet" && /\b(csv|xlsx|xls|sheet|spreadsheet|table)\b/.test(text)) score += 2;
    score += Math.max(0, 20 - index);
    return { asset, score };
  });

  return scored
    .sort((a, b) => b.score - a.score)
    .slice(0, 2)
    .map((entry) => entry.asset);
}

function buildFollowUpPromptAssembly(userText = "", assets = []) {
  if (!detectDocumentFollowUpIntent(userText)) return "";
  const selectedAssets = selectRelevantFollowUpAssets(userText, assets);
  if (selectedAssets.length === 0) return "";

  const detailLines = selectedAssets.map((asset) => {
    const label = followUpAssetLabel(asset.assetType);
    const extractionState = asset.extractedTextReady ? "text ready" : "text still processing";
    const preview = asset.extractedTextPreview
      ? " preview: " + asset.extractedTextPreview.replace(/\s+/g, " ").trim().slice(0, 160)
      : "";
    return "- " + (asset.name || asset.assetId) + " [" + label + ", " + extractionState + "]" + preview;
  });

  return (
    "[Follow-up document context: the user likely means a recent attachment. Use the document(s) below as the first reference point before treating the request as unrelated new context.\n" +
    detailLines.join("\n") +
    "\n]"
  );
}

// R2 fix (2026-11-24, row A6 files:followup-assets-flat-transport): the follow-up
// consumers read ONLY asset.transport.*, but AttachmentRegistry.list() hands back
// FLAT records (record.localPath / record.fileUrl — see attachment-registry.js:102
// _buildRecord). Real registry output therefore degraded to "path unavailable"
// and rehydrate 0 even when the file was on disk. One resolver, both shapes.
function resolveAssetReference(asset, key) {
  if (!asset) return null;
  const transport = asset.transport || {};
  if (key === "localPath") {
    return transport.localPath || asset.localPath || asset.path || null;
  }
  if (key === "fileUrl") {
    return transport.fileUrl || asset.fileUrl || null;
  }
  if (key === "url") {
    return transport.url || asset.url || null;
  }
  if (key === "mediaId") {
    return transport.mediaId || asset.mediaId || null;
  }
  return null;
}

function buildAttachmentGroundingDirective(assets = []) {
  // Include ALL file types the user attached — not just PDFs
  const usableAssets = (Array.isArray(assets) ? assets : []).filter(
    (asset) => asset?.assetType && asset.assetType !== "image",
  );
  if (usableAssets.length === 0) return "";
  const lines = usableAssets.map((asset, i) => {
    const actualPath =
      resolveAssetReference(asset, "localPath") ||
      resolveAssetReference(asset, "fileUrl") ||
      resolveAssetReference(asset, "url") ||
      null;
    const visionHint = asset.extractionStatus === "image-heavy" ? " (image-heavy PDF: use vision analysis)" : "";
    const pathInstruction = actualPath
      ? `call read_file("${actualPath}") to read it`
      : "path unavailable — ask user to confirm the file location";
    return `File ${i + 1}: "${asset.name || asset.assetId}"${visionHint} → ${pathInstruction}`;
  });
  return (
    `[ATTACHED FILES (${usableAssets.length} total) — read these files as instructed:\n` +
    lines.join("\n") +
    "\nAlways reference files by the exact path shown above. If a user says 'the file', 'this one', 'that document', refer to the numbered list above. NEVER guess or invent file paths.]"
  );
}

function buildRehydratedAttachmentsForFollowUp(userText = "", recentAssets = []) {
  if (!detectDocumentFollowUpIntent(userText)) return [];
  const selectedAssets = selectRelevantFollowUpAssets(userText, recentAssets);
  return selectedAssets
    .flatMap((asset) => {
      const assetLocalPath = resolveAssetReference(asset, "localPath");
      const assetFileUrl = resolveAssetReference(asset, "fileUrl");
      const assetUrl = resolveAssetReference(asset, "url");
      const hasManagedReference = !!(assetLocalPath || assetFileUrl || assetUrl);
      if (!hasManagedReference) return [];

      const baseAttachment = {
        type: asset.assetType === "pdf" ? "file" : asset.assetType || "file",
        assetId: asset.assetId || null,
        mediaId: resolveAssetReference(asset, "mediaId"),
        name: asset.name || asset.assetId || "attachment",
        filename: asset.name || asset.assetId || "attachment",
        mimeType: asset.mimeType || (asset.assetType === "pdf" ? "application/pdf" : "application/octet-stream"),
        url: assetUrl || assetFileUrl || null,
        fileUrl: assetFileUrl,
        localPath: assetLocalPath,
        path: assetLocalPath,
        _yoyCanonical: true,
        _rehydratedFromRecentAsset: true,
        _sourceAssetId: asset.assetId || null,
        _sourceRouteMode: asset.routeMode || null,
      };

      const visionImage = asset.visionCandidateImage;
      if (
        asset.assetType === "pdf" &&
        visionImage &&
        (visionImage.url || visionImage.fileUrl || visionImage.localPath)
      ) {
        return [
          {
            type: "image",
            assetId: `${asset.assetId || asset.name || "pdf"}__vision_image`,
            mediaId: asset.transport?.mediaId || null,
            name: visionImage.name || `${asset.name || "pdf"}-page1.png`,
            filename: visionImage.name || `${asset.name || "pdf"}-page1.png`,
            mimeType: visionImage.mimeType || "image/png",
            url: visionImage.url || visionImage.fileUrl || null,
            fileUrl: visionImage.fileUrl || null,
            localPath: visionImage.localPath || null,
            path: visionImage.localPath || null,
            sourcePdf: asset.name || asset.assetId || null,
            derivedFromVisionCandidate: true,
            _yoyCanonical: true,
            _rehydratedFromRecentAsset: true,
            _sourceAssetId: asset.assetId || null,
            _sourceRouteMode: asset.routeMode || null,
            _preferVisionOnly: true,
          },
        ];
      }

      return [baseAttachment];
    })
    .filter((att) => att && (att.url || att.localPath || att.fileUrl));
}

module.exports = {
  buildFollowUpAssetMemoryLine,
  detectDocumentFollowUpIntent,
  selectRelevantFollowUpAssets,
  buildFollowUpPromptAssembly,
  buildAttachmentGroundingDirective,
  buildRehydratedAttachmentsForFollowUp,
};
