/**
 * Attachment Registry — P1 of the Attachment Manifest (Lazy-Load) design.
 * Design: ~/YOY/Eric/workspace/projects/Attachment-Manifest-Design-2026-09-22.md
 *
 * Principle: "Index, don't inline."
 * - Current turn injects a compact MANIFEST (one line per file, ~40 tokens each)
 * - File CONTENT is read on-demand via the `read_attachment` tool
 * - Same DCI philosophy as the memory system: map + retrieval, not full dump
 *
 * This module is dependency-light on purpose: plain Node, no Electron APIs,
 * so it is unit-testable in plain `node` (see tests/unit/attachment-registry-test.js).
 */

"use strict";

const chatroomFs = require("./chatroom-fs");
const fs = require("fs");
const path = require("path");

// ── Budget guardrails (design §5.4) ─────────────────────────────────────────
const BUDGET = {
  INLINE_TEXT_TOTAL_CHARS: 60000, // per-turn inline extraction budget (ALL files combined)
  SMALL_FILE_INLINE_CHARS: 3000, // files with extracted text ≤ this stay inline (fast path)
  INLINE_IMAGE_MAX_COUNT: 4,
  INLINE_IMAGE_MAX_BYTES: 2 * 1024 * 1024, // 2MB per image
  MANIFEST_MAX_ENTRIES: 200,
  HANDLE_RETENTION: 200, // was 12 — P3 raises to 200 and this registry owns retention
};

// ── Inline payload carry (row A6 R4) ────────────────────────────────────────
// "Index, don't inline" still holds for big files: only a bounded inline payload
// is carried, and only when the bytes are the ONLY transport left (a data: URL).
const INLINE_CARRY_MAX_CHARS = 4 * 1024 * 1024;

function pickInlineDataUrl(asset) {
  if (!asset) return null;
  const transport = asset.transport || {};
  const candidates = [transport.url, transport.dataUri, transport.dataUrl, asset.url, asset.dataUri, asset.dataUrl];
  for (const candidate of candidates) {
    if (typeof candidate !== "string") continue;
    if (candidate.slice(0, 5) !== "data:") continue;
    if (candidate.length > INLINE_CARRY_MAX_CHARS) continue;
    return candidate;
  }
  return null;
}

const EXTRACTABLE_TYPES = new Set(["pdf", "document", "spreadsheet", "audio", "video", "generic_file"]);

// ── Registry class ──────────────────────────────────────────────────────────
class AttachmentRegistry {
  constructor() {
    this._byId = new Map(); // attachmentId -> full record
    this._order = []; // insertion order of ids
  }

  /**
   * Register normalized assets from the CURRENT turn (called by relay BEFORE the engine run).
   * Returns the manifest entries that were registered.
   */
  registerTurn(normalizedAssets = [], routePlan = null) {
    const assetRoutes = Array.isArray(routePlan?.assetRoutes) ? routePlan.assetRoutes : [];
    const routeByAssetId = new Map();
    for (const route of assetRoutes) {
      if (route?.assetId) routeByAssetId.set(route.assetId, route);
    }

    const registered = [];
    for (const asset of normalizedAssets) {
      if (!asset?.id) continue;
      const record = this._buildRecord(asset, routeByAssetId.get(asset.id) || null);
      this._set(record);
      registered.push(record);
    }
    this._evict();
    return registered;
  }

  /**
   * Register legacy-style handles (from relay's recentAssetHandles) so follow-up
   * turns can still resolve ids issued in previous manifests.
   */
  registerHandles(handles = []) {
    for (const h of handles) {
      if (!h) continue;
      const id = h.attachmentId || h.assetId;
      if (!id || this._byId.has(id)) continue;
      this._set({
        attachmentId: id,
        assetId: h.assetId || id,
        assetType: h.assetType || "file",
        name: h.name || h.assetId || "file",
        mimeType: h.mimeType || null,
        localPath: h.transport?.localPath || h.localPath || null,
        fileUrl: h.transport?.fileUrl || h.fileUrl || null,
        bytes: h.transport?.sizeBytes || h.sizeBytes || null,
        routeMode: h.routeMode || null,
        extractedStatus: h.extractionStatus || null,
        extractedTextReady: !!h.extractedTextReady,
        extractedChars: h.extractedChars || null,
        truncated: !!h.truncated,
        registeredAt: h.timestamp || Date.now(),
        source: "legacy-handle",
      });
    }
    this._evict();
  }

  _buildRecord(asset, route) {
    const transport = asset.transport || {};
    const extraction = asset.extraction || {};
    // R4 fix (2026-11-24, row A6 files:followup-assets-flat-transport): the record
    // kept only path-ish fields, so an attachment whose bytes live inline (base64
    // data URL) and whose temp localPath has been swept lost its content on the
    // NEXT turn — rehydration handed the extractor a dead path and the second
    // prompt degraded to status:"unavailable". Carry the inline payload (bounded)
    // so a follow-up turn reads back the same value the first turn already saw.
    const inlineDataUrl = pickInlineDataUrl(asset);
    return {
      attachmentId: asset.attachmentId || asset.id, // manifest id (att_XX when issued later)
      assetId: asset.id,
      assetType: asset.assetType || "file",
      name: asset.name || asset.display?.label || asset.id,
      // P4: channel isolation — carried from normalized asset.source.channel (telegram/discord/desktop…)
      channel: asset.source?.channel || asset.channel || null,
      mimeType: asset.mimeType || null,
      localPath: transport.localPath || asset.localPath || asset.path || null,
      fileUrl: transport.fileUrl || asset.fileUrl || null,
      // Bounded inline payload (data: URL) — lets the NEXT turn re-extract the
      // same bytes when localPath is a swept temp file.
      url: inlineDataUrl,
      bytes: Number(transport.sizeBytes || asset.sizeBytes || 0) || null,
      routeMode: route?.mode || null,
      extractedStatus: extraction.status || null,
      extractedTextReady: !!(extraction.text || extraction.transcript),
      extractedChars: extraction.text
        ? String(extraction.text).length
        : extraction.transcript
          ? String(extraction.transcript).length
          : 0,
      truncated: !!extraction.truncated,
      pages: extraction.pages || null,
      // Video: extractVideoAsset() samples real JPEG frames and returns
      // meta.frameCount + frames[]. _buildRecord dropped both, so the index
      // (and therefore the model) never learned a clip was decomposed into
      // frames at all. Carry the count (frames[] length is the on-disk truth;
      // meta.frameCount is the reported one) so the manifest can show it.
      frameCount:
        Number(extraction.meta && extraction.meta.frameCount) ||
        (Array.isArray(extraction.frames) ? extraction.frames.length : 0) ||
        null,
      visionCandidate: extraction.visionCandidate || null,
      registeredAt: Date.now(),
      source: "turn",
    };
  }

  _set(record) {
    const id = record.attachmentId;
    const prev = this._byId.get(id);
    if (prev) {
      // Re-attach: keep original registration time, refresh the rest
      record.registeredAt = prev.registeredAt;
      this._byId.set(id, record);
      return;
    }
    this._byId.set(id, record);
    this._order.push(id);
  }

  _evict() {
    while (this._order.length > BUDGET.HANDLE_RETENTION) {
      const drop = this._order.shift();
      this._byId.delete(drop);
    }
  }

  get(id) {
    return this._byId.get(String(id)) || null;
  }

  /** Resolve by id OR by fuzzy name match (att_01 / filename / assetId). */
  resolve(query) {
    const q = String(query || "").trim();
    if (!q) return null;
    if (this._byId.has(q)) return this._byId.get(q);
    // Fuzzy: filename / assetId match (case-insensitive)
    // [2026-11-08 fix] Unicode-normalised comparison — macOS screenshot filenames
    // use U+202F NARROW NO-BREAK SPACE before "PM"; LLMs emit plain U+0020 and the
    // byte-level mismatch defeated exact AND includes match (Fay lane 11-05: 2/4
    // read_attachment failures, name "identical" to the eye). NFKC folds
    // U+202F/U+00A0/U+2009 → U+0020 so lookups succeed regardless of which side
    // carries the exotic space. Registry keys/ids are ASCII so this is a no-op there.
    const lower = q.normalize("NFKC").toLowerCase();
    for (const id of this._order) {
      const r = this._byId.get(id);
      if (!r) continue;
      const rName = String(r.name).normalize("NFKC").toLowerCase();
      if (rName === lower) return r;
      const rAssetId = String(r.assetId).normalize("NFKC").toLowerCase();
      if (rAssetId === lower) return r;
      if (lower.length >= 3 && rName.includes(lower)) return r;
    }
    return null;
  }

  list() {
    return this._order.map((id) => this._byId.get(id)).filter(Boolean);
  }

  size() {
    return this._byId.size;
  }

  /**
   * Issue stable att_XX display ids for a turn's records (mutates record.attachmentId).
   * Numbering is per-registry-order so follow-ups can keep referencing earlier ids.
   */
  assignDisplayIds() {
    const newOrder = [];
    this._order.forEach((id, idx) => {
      const r = this._byId.get(id);
      if (!r) return;
      this._byId.delete(id);
      r.attachmentId = `att_${String(idx + 1).padStart(2, "0")}`;
      this._byId.set(r.attachmentId, r);
      newOrder.push(r.attachmentId);
    });
    this._order = newOrder;
  }
}

// ── Manifest builder ────────────────────────────────────────────────────────
/**
 * Build the manifest block injected into the prompt (design §5.2).
 * Pure function over registry records.
 */
function buildAttachmentManifest(records = [], { manifestVersion = 1 } = {}) {
  const list = records.slice(0, BUDGET.MANIFEST_MAX_ENTRIES);
  if (list.length === 0) return null;

  const lines = list.map((r, i) => {
    const id = r.attachmentId || `att_${String(i + 1).padStart(2, "0")}`;
    const size = r.bytes ? _fmtBytes(r.bytes) : "?";
    const pages = r.pages ? ` ${r.pages}p` : "";
    const frames = r.frameCount ? ` ${r.frameCount} frames` : "";
    const extracted = r.extractedTextReady
      ? ` text:${Number(r.extractedChars || 0).toLocaleString()} chars${r.truncated ? " (truncated)" : ""}`
      : "";
    const p = r.localPath ? ` | ${r.localPath}` : "";
    return `${id} | ${r.assetType} | ${r.name} | ${size}${pages}${frames}${extracted}${p}`;
  });

  const header = `[YOY Attachment Manifest v${manifestVersion} — ${list.length} file${list.length === 1 ? "" : "s"} registered in workspace]`;
  const footer =
    `[End of manifest] Use read_attachment(id) to read any file's content on demand. ` +
    `Do NOT assume you have seen a file's content unless it is inlined above or you have called read_attachment.`;

  return { header, lines, footer, text: [header, ...lines, footer].join("\n"), count: list.length };
}

// ── Read-on-demand (the engine behind the read_attachment tool) ─────────────
/**
 * Read an attachment on demand. Re-extracts from disk when needed.
 * Returns { success, text, meta } — NEVER a base64 payload.
 */
async function readAttachment(registry, target, { query: searchQuery = null, mode = "text", maxChars = 60000 } = {}) {
  const record = registry.resolve(target);
  if (!record) {
    return {
      success: false,
      error: `Attachment not found: "${target}". Recently registered: ${
        registry
          .list()
          .slice(-8)
          .map((r) => `${r.attachmentId} (${r.name})`)
          .join(", ") || "(none)"
      }`,
    };
  }
  if (!record.localPath || !chatroomFs.existsSync(record.localPath)) {
    return {
      success: false,
      error: `Attachment "${record.name}" (${record.attachmentId}) is no longer on disk (path: ${record.localPath || "none"}). Ask the user to re-attach if needed.`,
    };
  }

  let text = "";
  const meta = { id: record.attachmentId, name: record.name, type: record.assetType, mode };

  try {
    const ext = path.extname(record.localPath).toLowerCase();
    const assetShape = {
      id: record.assetId,
      assetType: record.assetType,
      mimeType: record.mimeType,
      name: record.name,
      transport: { localPath: record.localPath },
    };

    if (mode === "structure") {
      return { success: true, text: _describeStructure(record), meta };
    }

    if (record.assetType === "spreadsheet" || ext === ".csv" || ext === ".tsv") {
      const { extractSpreadsheetAsset } = require("../ai/spreadsheet-extractor");
      const out = await extractSpreadsheetAsset(assetShape, { maxRows: mode === "rows" ? 200 : 100, maxChars });
      text = out.text || "";
      meta.rows = out.rows || null;
    } else if (record.assetType === "audio") {
      const { extractAudioAsset } = require("../ai/audio-extractor");
      const out = await extractAudioAsset(assetShape, { maxChars });
      text = out.transcript || out.text || "";
      meta.transcribed = !!text;
    } else if (record.assetType === "video") {
      const { extractVideoAsset } = require("../ai/video-extractor");
      const out = await extractVideoAsset(assetShape, { maxChars });
      text = out.text || "";
    } else if (record.assetType === "image") {
      // [2026-11-24 row 217] A PNG is not pixels-only: it can carry a real text layer in
      // tEXt/zTXt/iTXt chunks. Extract it BEFORE falling back to the vision pointer,
      // otherwise text physically inside the file is unreachable and unverifiable.
      const isPng = ext === ".png" || String(record.mimeType || "").toLowerCase() === "image/png";
      if (isPng) {
        const { extractPngText } = require("../ai/png-text-extractor");
        const png = extractPngText(record.localPath);
        if (png.text) {
          return {
            success: true,
            status: "ready",
            text: png.text,
            meta: {
              ...meta,
              status: "ready",
              textLayer: "png-chunks",
              chunks: png.chunks,
              truncated: png.truncated,
              assetId: record.assetId,
              mimeType: record.mimeType,
              bytes: record.bytes,
            },
          };
        }
      }
      // Images are analysed by the VISION model (sent inline), not by text extraction.
      // Return an actionable pointer instead of an empty string.
      // _buildRecord carries the vision candidate as record.visionCandidate — reading
      // record.extraction.* here always yielded undefined, so the ready branch was dead.
      const vc = record.visionCandidate;
      if (vc && vc.status === "ready" && vc.image) {
        return {
          success: true,
          text: `[${record.name} is an image — rendered/ready for direct vision analysis. Analyse the image itself; there is no text layer to extract.]`,
          meta: { ...meta, vision: "ready", note: "analyse-inline-image" },
        };
      }
      return {
        success: true,
        text: `[${record.name} is an image (${record.mimeType}). It is sent to the vision model inline when attached. If you cannot see it, the active model has no vision — ask the user to switch to a vision-capable model, or re-attach so YOY re-routes it.]`,
        meta: { ...meta, vision: vc?.status || "n/a", note: "vision-only-no-text-layer" },
      };
    } else {
      // pdf / document / generic_file
      const { extractDocumentAsset } = require("../ai/document-extractor");
      const out = await extractDocumentAsset(assetShape, { maxChars });
      text = out.text || "";
      meta.truncated = !!out.truncated;
      if (out.status === "unavailable" || (!text && out.reason)) {
        return {
          success: false,
          error: `Extraction unavailable for "${record.name}": ${out.reason}. If this is a scanned PDF ask the user to attach a text-based version, or re-attach so YOY can route it to vision.`,
        };
      }
    }
  } catch (e) {
    return { success: false, error: `read_attachment failed on "${record.name}": ${e.message}` };
  }

  // Optional query-scoped retrieval (DCI-style): return only matching segments
  if (searchQuery) {
    const segs = _matchSegments(text, searchQuery);
    if (segs.length > 0) {
      return {
        success: true,
        text: segs.join("\n\n---\n\n"),
        meta: { ...meta, query: searchQuery, matchedSegments: segs.length, totalChars: text.length },
      };
    }
    return {
      success: true,
      text: `(no segment matching "${searchQuery}" — returning full text instead)\n\n${text.slice(0, maxChars)}`,
      meta: { ...meta, query: searchQuery, matchedSegments: 0, fellBackToFull: true, totalChars: text.length },
    };
  }

  if (text.length > maxChars) {
    text =
      text.slice(0, maxChars) +
      `\n…[truncated at ${maxChars.toLocaleString()} chars — call read_attachment again with a query to narrow]`;
  }

  return { success: true, text, meta };
}

// ── Helpers ─────────────────────────────────────────────────────────────────
function _fmtBytes(n) {
  if (!n || n < 0) return "?";
  const units = ["B", "KB", "MB", "GB"];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(v >= 10 || i === 0 ? 0 : 1)}${units[i]}`;
}

function _describeStructure(record) {
  const parts = [
    `File: ${record.name}`,
    `Type: ${record.assetType}`,
    `Size: ${record.bytes ? _fmtBytes(record.bytes) : "?"}`,
  ];
  if (record.pages) parts.push(`Pages: ${record.pages}`);
  if (record.extractedTextReady) {
    parts.push(
      `Extracted text: ${Number(record.extractedChars || 0).toLocaleString()} chars (truncated: ${record.truncated ? "yes" : "no"})`,
    );
  }
  if (record.localPath) parts.push(`Path: ${record.localPath}`);
  parts.push(`Vision candidate: ${record.visionCandidate ? record.visionCandidate.status : "none"}`);
  return parts.join("\n");
}

function _matchSegments(text, query) {
  const q = String(query || "").toLowerCase();
  if (!q || !text) return [];
  // Split into paragraphs, score by term hits; return top segments in original order
  const paras = String(text)
    .split(/\n{2,}/)
    .filter((p) => p.trim().length > 0);
  const terms = q.split(/\s+/).filter((t) => t.length >= 2);
  const scored = paras.map((p, i) => {
    const lower = p.toLowerCase();
    let score = 0;
    for (const t of terms) {
      if (lower.includes(t)) score += 1;
    }
    return { p, i, score };
  });
  const hits = scored.filter((s) => s.score > 0).sort((a, b) => b.score - a.score || a.i - b.i);
  const picked = hits.slice(0, 6).sort((a, b) => a.i - b.i); // back to original order
  return picked.map((s) => s.p.trim().slice(0, 2000));
}

module.exports = {
  AttachmentRegistry,
  buildAttachmentManifest,
  readAttachment,
  BUDGET,
};
