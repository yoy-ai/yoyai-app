/**
 * engine-helpers-document-lines.js — document-extraction line assembly.
 * Single-owner split from buildEngineUserMessageParts (engine-helpers.js)
 * by the 2026-11-16 debt beat: body is byte-verbatim C37 zone content,
 * seam-extracted params (normalizedAssets, routeByAssetId) so the r43 G2
 * pristine prefix contract stays intact in the orchestrator.
 */

function _documentLineBudget({ normalizedAssets, routeByAssetId }) {
  // ── P2 Budget Guard (Attachment Manifest design §5.4) ──────────────────
  // "Index, don't inline": small files stay inline (fast path); large files are
  // manifest-only when there are many of them — read on demand via read_attachment.
  const INLINE_TEXT_TOTAL_CHARS = 60000; // matches BUDGET in chatroom/attachment-registry.js
  const SMALL_FILE_INLINE_CHARS = 3000;
  let _inlineCharsUsed = 0;
  const _assetsWithText = normalizedAssets.filter((a) => a?.extraction?.text || a?.extraction?.transcript).length;

  const extractedDocumentLines = [];
  for (const asset of normalizedAssets) {
    const route = routeByAssetId.get(asset.id);
    // Include all extractable types: pdf, document, spreadsheet, audio, video
    const extractableTypes = ["pdf", "document", "spreadsheet", "audio", "video", "generic_file"];

    // [W1121 #327 fix] An asset the router never routed must not silently
    // vanish from the prompt: with extraction text ready, fall back to inline
    // so the attached bytes still reach the model (budget guard below keeps
    // large payloads manifest-only). Routed assets keep the router mode.
    const effectiveRoute = route?.mode
      ? route
      : asset?.extraction?.text || asset?.extraction?.transcript
        ? { assetId: asset.id, mode: "inline" }
        : null;
    if (!effectiveRoute || !extractableTypes.includes(asset.assetType)) continue;

    const line = _documentLineForAsset(asset, effectiveRoute, {
      _assetsWithText,
      _inlineCharsUsed,
      INLINE_TEXT_TOTAL_CHARS,
      SMALL_FILE_INLINE_CHARS,
    });
    if (line) extractedDocumentLines.push(line);
  }

  return { extractedDocumentLines };
}

function _documentLineForAsset(asset, route, _budget) {
  const baseLabel = asset.name || asset.display?.label || asset.id;
  const surfaceLabel =
    asset.assetType === "pdf"
      ? "PDF"
      : asset.assetType === "spreadsheet"
        ? "spreadsheet"
        : asset.assetType === "audio"
          ? "audio"
          : asset.assetType === "video"
            ? "video"
            : "document";

  const extractedText = asset.extraction?.text || asset.extraction?.transcript || null;
  const _textLen = extractedText ? String(extractedText).length : 0;
  // P2: small files always inline; large files only when few (≤2) AND budget remains
  const _mayInline =
    !!extractedText &&
    (_textLen <= _budget.SMALL_FILE_INLINE_CHARS ||
      (_budget._assetsWithText <= 2 && _budget._inlineCharsUsed + _textLen <= _budget.INLINE_TEXT_TOTAL_CHARS));
  if (extractedText && _mayInline) {
    _budget._inlineCharsUsed += _textLen;
    return `[YOY extracted ${surfaceLabel} content from ${baseLabel}${asset.extraction.truncated ? " (truncated for prompt safety)" : ""}]\n${extractedText}`;
  } else if (extractedText && !_mayInline) {
    // P2 manifest-only path: content is registered in the workspace — read on demand
    return `[YOY registered ${surfaceLabel} ${baseLabel} (${_textLen.toLocaleString()} chars extracted) — content NOT inlined for prompt safety. Call read_attachment("${baseLabel}") to read it now; pass a query to get only matching segments.]`;
  } else if (asset.assetType === "pdf" && asset.extraction?.visionCandidate?.status === "ready") {
    return `[YOY detected ${baseLabel} as an image-heavy PDF and rendered it into an image for direct vision analysis. Do NOT ask the user whether OCR should proceed. The rendered page image is already the OCR/vision-ready input. Read/extract/analyse directly from it.]`;
  } else if (asset.assetType === "pdf" && asset.extraction?.visionCandidate?.status === "raw-bytes-only") {
    return `[YOY detected ${baseLabel} as an image-based PDF. The raw PDF bytes have been sent directly to your vision API so you can read the document natively. Analyze the document content directly. Do NOT call read_file, do NOT ask about OCR, do NOT ask permission — just read and respond.]`;
  } else {
    return `[YOY attached ${surfaceLabel}: ${baseLabel} - extracted content is not available (${asset.extraction?.reason || "no extractable content"}). Do NOT attempt to read the file via tools. If this is a scanned/image PDF, tell the user clearly that you need a text-based PDF or they can paste the key content.]`;
  }
  return null;
}

function _hasReadyVisionPdf(normalizedAssets) {
  return normalizedAssets.some(
    (asset) => asset?.assetType === "pdf" && asset?.extraction?.visionCandidate?.status === "ready",
  );
}
module.exports = { _documentLineBudget, _documentLineForAsset, _hasReadyVisionPdf };
