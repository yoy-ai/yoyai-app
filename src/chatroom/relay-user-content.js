// relay-user-content.js — user-content builder family, extracted from
// relay-helpers.js (AME C631, Lane 1). Band is byte-verbatim from the donor
// git blob (lines 85-296); deps are required directly here — the family never
// captures donor locals. Donor re-exports buildRelayUserContent from this file,
// so every existing consumer (relay.js, relay-ai-methods) is untouched.
// [CC 2026-11-18] buildRelayUserContent (Cognitive Complexity 45 → ≤30)
// decomposed into module-level cohesive helpers; every string, branch and
// push-order moved verbatim. Only the dead bare-`fs` require was dropped
// (chatroomFs owns all disk reads here; `fs.` had zero references).

const chatroomFs = require("./chatroom-fs");
const logger = require("../runtime/logger");
const { preprocessImage } = require("./relay-asset-helpers");
const { ensureVisionDerivative, wantsDerivative, admittedPath } = require("./vision-derivative");
const {
  buildFollowUpAssetMemoryLine,
  buildFollowUpPromptAssembly,
  buildAttachmentGroundingDirective,
} = require("./relay-followup-assets");

// ── MIME-authoritative image detection ────────────────────────────────────
// BUG-FIX (2026-11-03): previously this was `a.type === "image" && a.url`.
// The uploader stamps type:"image" on EVERY attachment by default, so a .docx
// / .pdf / .md sailed through here, became an `image_url` content part, and the
// provider rejected the whole request with:
//   ".messages[N].image[0]: You have uploaded an unsupported image"
// MIME is authoritative when present; filename is the fallback; the legacy
// `type` flag is now only the last resort for MIME-less payloads.
const IMG_EXT_RE = /\.(png|jpe?g|gif|webp|bmp|heic|heif|tiff?|svg)$/i;
// A4 row327: extraction-in-flight disk fallback is for TEXT-LIKE files only.
// Binary suffixes keep waiting for the real extraction pipeline — raw PDF/docx
// bytes in a prompt are noise, not content.
const TEXT_FILE_RE = /\.(txt|md|markdown|csv|json|xml|ya?ml|log|ts|js|py|rb|go|rs|c|h|html?|css|sql|ini|conf|env|sh)$/i;
const NON_IMG_EXT_RE =
  /\.(pdf|docx?|xlsx?|pptx?|csv|txt|md|markdown|json|xml|ya?ml|zip|rar|7z|tar|gz|mp3|wav|m4a|aac|ogg|opus|flac|mp4|mov|avi|mkv|webm|exe|dmg|pkg|apk)$/i;

function isRealImageAttachment(a) {
  // A path-only attachment (#4690) deliberately has NO url — its bytes were never
  // read in the renderer. Requiring `url` here dropped every >50MB image out of
  // imageAttachments, so it reached the model as a text note and vision never saw
  // it. A durable local path is an equally real image source. MIME is still
  // authoritative below, so the 2026-11-03 "type:image on a .docx" bug stays fixed.
  const hasDurableSource = !!a && !!(a.url || a.localPath || a.filePath || a.path || a.dataUri);
  if (!hasDurableSource) return false;
  const mime = String(a.mimeType || a.mime || "")
    .toLowerCase()
    .trim();
  if (mime) return mime.startsWith("image/");
  const name = String(a.name || a.filename || a.url || "").toLowerCase();
  if (IMG_EXT_RE.test(name)) return true;
  if (NON_IMG_EXT_RE.test(name)) return false;
  return a.type === "image";
}

// PDF page-1 renderings that extraction already turned into vision-ready images.
function collectPdfVisionAttachments(normalizedAssets) {
  return normalizedAssets
    .filter(
      (asset) =>
        asset?.assetType === "pdf" &&
        asset?.extraction?.visionCandidate?.status === "ready" &&
        asset?.extraction?.visionCandidate?.image,
    )
    .map((asset) => {
      const img = asset.extraction.visionCandidate.image;
      return {
        type: "image",
        name: img.name || `${asset.name || "pdf"}-page1.png`,
        filename: img.name || `${asset.name || "pdf"}-page1.png`,
        mimeType: img.mimeType || "image/png",
        url: img.url || img.fileUrl,
        localPath: img.localPath || null,
        fileUrl: img.fileUrl || null,
        sourcePdf: asset.name || asset.id,
      };
    });
}

function hasReadyPdfVisionCandidate(normalizedAssets) {
  return normalizedAssets.some(
    (asset) => asset?.assetType === "pdf" && asset?.extraction?.visionCandidate?.status === "ready",
  );
}

// Smart Attach: inject full extracted text when available.
// [W1130 #327] The bytes live on the NORMALIZED ASSET (`extraction.text` /
// `extraction.transcript`) — `att.extractedText` only exists when an upstream
// IPC pre-extracted. Reading that legacy field alone made a routed document
// reach the model as "[Attached file: name]" with ZERO bytes (row #327).
// Resolve text from every owner before falling back to the placeholder.
const RELAY_INLINE_TEXT_MAX = 60000;

function resolveAttachmentText(att, assetsById, assetsByName) {
  const direct = att.extractedText || att.textContent;
  if (typeof direct === "string" && direct.trim()) return direct.trim();
  const extraction = att.extraction || {};
  const fromAsset =
    extraction.text ||
    extraction.transcript ||
    assetsById.get(att.assetId)?.extraction?.text ||
    assetsById.get(att.id)?.extraction?.text ||
    assetsByName.get(att.name || att.filename)?.extraction?.text ||
    assetsByName.get(att.name || att.filename)?.extraction?.transcript ||
    null;
  if (typeof fromAsset === "string" && fromAsset.trim()) return fromAsset.trim();
  // A4 row327 FIX (2026-12-04): extraction-in-flight must not silently downgrade
  // a text attachment to a label-only note — the model gets the NAME but never
  // the BYTES (row-178 "content never reached me", row-311 "filename-only").
  // When the file is already persisted on disk and looks text-like, read the
  // bytes now, same degraded-mode pattern as resolveVisionUrl: try/catch, fall
  // back to the label-only note on any error. Binary suffixes are excluded on
  // purpose: raw PDF/docx bytes in a prompt are noise; those keep waiting for
  // the real extraction pipeline to land.
  const diskPath = att.localPath || att.filePath || att.path;
  if (diskPath && TEXT_FILE_RE.test(String(att.name || att.filename || diskPath))) {
    try {
      const buf = chatroomFs.readFileSync(diskPath);
      const text = buf && buf.toString("utf8");
      if (typeof text === "string" && text.trim()) return text.trim();
    } catch (e) {
      logger.debug("[Attach] Could not read file from disk:", e.message);
    }
  }
  return null;
}

function buildAttachmentNotes(nonImageAttachments, normalizedAssets = []) {
  const assetsById = new Map();
  const assetsByName = new Map();
  for (const asset of normalizedAssets || []) {
    if (!asset) continue;
    if (asset.id) assetsById.set(asset.id, asset);
    if (asset.name) assetsByName.set(asset.name, asset);
  }
  return nonImageAttachments.map((att, idx) => {
    const label = att.name || att.filename || "file";
    const mimeNote = att.mimeType ? " (" + att.mimeType + ")" : "";
    const pageNote = att.pageCount ? " · " + att.pageCount + " pages" : "";
    const resolvedText = resolveAttachmentText(att, assetsById, assetsByName);
    if (resolvedText && resolvedText.length > 20) {
      const body =
        resolvedText.length > RELAY_INLINE_TEXT_MAX
          ? resolvedText.slice(0, RELAY_INLINE_TEXT_MAX) + "\n[truncated for prompt safety]"
          : resolvedText;
      return (
        "--- FILE " +
        (idx + 1) +
        ": " +
        label +
        mimeNote +
        pageNote +
        " ---\n" +
        body +
        "\n--- END FILE " +
        (idx + 1) +
        " ---"
      );
    }
    return "[Attached " + (att.type || "file") + ": " + label + mimeNote + "]";
  });
}

// Resolve vision-ready URL: prefer dataUri (Telegram images), fall back to file:// on-disk read, then raw url
function resolveVisionUrl(img) {
  let visionUrl = img.dataUri || img.url;
  if (!visionUrl?.startsWith("data:") && (img.localPath || img.url?.startsWith("file://"))) {
    try {
      const fPath = img.localPath || img.url.replace(/^file:\/\/+/, "");
      const buf = chatroomFs.readFileSync(fPath);
      visionUrl = "data:" + (img.mimeType || "image/jpeg") + ";base64," + buf.toString("base64");
    } catch (e) {
      logger.debug("[Vision] Could not read image from disk:", e.message);
    }
  }
  return visionUrl;
}

function estimateImageBytes(img, optimizedUrl) {
  return (
    Number(img.sizeBytes || 0) ||
    (String(optimizedUrl || "").startsWith("data:") ? Math.ceil(String(optimizedUrl || "").length * 0.75) : 0)
  );
}

function compressedImageNote(img) {
  return (
    "[Attached image: " +
    (img.name || img.filename || "image") +
    (img.sourcePdf ? " (rendered from PDF " + img.sourcePdf + ")" : "") +
    (img.mimeType ? " (" + img.mimeType + ")" : "") +
    " - YOY compressed this image for payload safety, but the actual image is still attached below for direct vision analysis.]"
  );
}

// Inject localPath so AI can call edit_image with the correct input_path.
// Without this the AI sees the image visually but has no path to pass to the tool.
function imageLocalPathNote(img, imgLocalPath) {
  return (
    `[Image "${img.name || img.filename || "image"}" local path: "${imgLocalPath}" — ` +
    `if the user wants to edit this image use this path as input_path for edit_image. ` +
    `Use operation "ai_edit" with an edit_prompt for AI content changes (requires OpenAI key). ` +
    `Use local ops (resize, crop, rotate, text_overlay, convert, adjust) for geometric/colour transforms.]`
  );
}

// v1.5.160: Mandatory attachment acknowledgement — AI must confirm it received the attachment(s)
function attachmentAcknowledgementNote(effectiveImageAttachments, nonImageAttachments) {
  const attSummary = [
    ...effectiveImageAttachments.map((a) => `image: ${a.name || a.filename || "photo"}`),
    ...nonImageAttachments.map((a) => `${a.type || "file"}: ${a.name || a.filename || "file"}`),
  ].join(", ");
  return (
    `[IMPORTANT: User attached ${attSummary}. You MUST acknowledge receiving the attachment(s) in your response. ` +
    `If the user asks you to edit/modify an image, use the localPath provided above with the edit_image tool. ` +
    `Do NOT say you cannot see or did not receive the attachment.]`
  );
}

// A derivative that could not be produced is reported, never hidden: the model
// is told the image exists but cannot be shown, so it can ask instead of
// pretending to have looked at it.
function derivativeUnavailableNote(img, res) {
  const name = img.name || img.filename || "image";
  return (
    `[Attached image: ${name} - YOY could not build a vision-sized copy of this image ` +
    `(${res.code}: ${res.error}). The file is still saved and its local path is given below, ` +
    `but its pixels were NOT shown to you. Say so honestly; do not describe what you did not see.]`
  );
}

// Vision branch: ordered content parts (text → pdf-directive → per-image notes/url/path → file notes → follow-ups → ack).
async function buildVisionUserContentParts({
  userText,
  normalizedAssets,
  effectiveImageAttachments,
  nonImageAttachments,
  attachmentNotes,
  followUpAssetLine,
  followUpPromptLine,
  preflight,
}) {
  const userContent = [];
  if (userText) userContent.push({ type: "text", text: userText });
  if (hasReadyPdfVisionCandidate(normalizedAssets)) {
    userContent.push({
      type: "text",
      text: "[YOY instruction: attached image-heavy PDF has already been rendered into direct vision input. Analyse it now. Do not ask whether to OCR, describe later, or request permission to continue. If the user asks for text/details/name/ID/DOB, read them directly from the rendered page image.]",
    });
  }
  const preflightWantsCompression =
    Array.isArray(preflight?.actions) && preflight.actions.includes("compress-or-extract-images");
  for (const img of effectiveImageAttachments) {
    // >50MB images are admitted path-only and flagged needsDerivative (#4690).
    // Before this branch existed the flag had NO consumer: resolveVisionUrl
    // full-read 50MB+ and base64'd it into the payload, so vision never saw it.
    const imgPath = admittedPath(img);
    if (wantsDerivative(img) && imgPath) {
      const derivative = await ensureVisionDerivative({
        filePath: imgPath,
        mimeType: img.mimeType,
      });
      if (derivative.ok) {
        userContent.push({
          type: "text",
          text:
            `[Attached image: ${img.name || img.filename || "image"} - downscaled to ` +
            `${derivative.width}x${derivative.height} (max edge ${derivative.maxEdge}px) for vision; ` +
            `the original file on disk is unchanged.]`,
        });
        userContent.push({
          type: "image_url",
          image_url: { url: derivative.dataUri, detail: "auto" },
        });
        userContent.push({ type: "text", text: imageLocalPathNote(img, imgPath) });
      } else {
        userContent.push({ type: "text", text: derivativeUnavailableNote(img, derivative) });
        userContent.push({ type: "text", text: imageLocalPathNote(img, imgPath) });
      }
      continue;
    }
    const visionUrl = resolveVisionUrl(img);
    const optimizedUrl = await preprocessImage(visionUrl);
    const needsCompressionNote = preflightWantsCompression || estimateImageBytes(img, optimizedUrl) > 50000;
    if (needsCompressionNote) {
      userContent.push({ type: "text", text: compressedImageNote(img) });
    }
    userContent.push({ type: "image_url", image_url: { url: optimizedUrl, detail: "auto" } });
    const imgLocalPath = img.localPath || img.fileUrl || img.path || null;
    if (imgLocalPath) {
      userContent.push({ type: "text", text: imageLocalPathNote(img, imgLocalPath) });
    }
  }
  if (attachmentNotes.length > 0) {
    userContent.push({ type: "text", text: attachmentNotes.join("\n") });
  }
  if (followUpAssetLine) {
    userContent.push({ type: "text", text: followUpAssetLine });
  }
  if (followUpPromptLine) {
    userContent.push({ type: "text", text: followUpPromptLine });
  }
  if (effectiveImageAttachments.length > 0 || nonImageAttachments.length > 0) {
    userContent.push({
      type: "text",
      text: attachmentAcknowledgementNote(effectiveImageAttachments, nonImageAttachments),
    });
  }
  return userContent;
}

// Extract/non-vision branch: images become text-only notes.
function buildExtractImageNotes(effectiveImageAttachments) {
  return effectiveImageAttachments.map((img) => {
    const imgPath = img.localPath || img.transport?.localPath || null;
    const pathNote = imgPath
      ? ` — LOCAL FILE PATH: ${imgPath} (use this exact path with edit_image / generate_video imageUrl / read_file)`
      : "";
    return (
      "[Attached image: " +
      (img.name || img.filename || "image") +
      (img.sourcePdf ? " from PDF " + img.sourcePdf : "") +
      (img.mimeType ? " (" + img.mimeType + ")" : "") +
      pathNote +
      " - YOY routed this as extract-only for provider safety.]"
    );
  });
}

async function buildRelayUserContent({
  userText,
  attachments,
  routePlan,
  preflight,
  supportsVision,
  recentAssetHandles,
}) {
  const assetRoutes = Array.isArray(routePlan?.assetRoutes) ? routePlan.assetRoutes : [];
  const normalizedAssets = Array.isArray(routePlan?.normalizedAssets) ? routePlan.normalizedAssets : [];
  const imageRoute = assetRoutes.find((r) => r.assetType === "image") || null;
  const imageMode = imageRoute?.mode || "raw";
  // Complement of isRealImageAttachment — must use the SAME predicate, otherwise
  // a mislabelled .docx is dropped from BOTH lists (never vision, never extracted).
  const imageAttachments = (attachments || []).filter(isRealImageAttachment);
  const nonImageAttachments = (attachments || []).filter((a) => !isRealImageAttachment(a));
  const effectiveImageAttachments = [...imageAttachments, ...collectPdfVisionAttachments(normalizedAssets)];
  const hasImages = effectiveImageAttachments.length > 0;
  const attachmentNotes = buildAttachmentNotes(nonImageAttachments, normalizedAssets);
  const followUpAssetLine = buildFollowUpAssetMemoryLine(recentAssetHandles);
  const followUpPromptLine = buildFollowUpPromptAssembly(userText, recentAssetHandles);
  const attachmentGroundingLine = buildAttachmentGroundingDirective(recentAssetHandles);

  if (hasImages && supportsVision && imageMode !== "extract") {
    return {
      userContent: await buildVisionUserContentParts({
        userText,
        normalizedAssets,
        effectiveImageAttachments,
        nonImageAttachments,
        attachmentNotes,
        followUpAssetLine,
        followUpPromptLine,
        preflight,
      }),
      imageMode,
      hasImages,
      imageAttachments: effectiveImageAttachments,
      nonImageAttachments,
    };
  }

  return {
    userContent: [
      userText,
      ...buildExtractImageNotes(effectiveImageAttachments),
      ...attachmentNotes,
      followUpAssetLine,
      followUpPromptLine,
      attachmentGroundingLine,
    ]
      .filter(Boolean)
      .join("\n\n"),
    imageMode,
    hasImages,
    imageAttachments,
    nonImageAttachments,
  };
}

module.exports = { buildRelayUserContent };
