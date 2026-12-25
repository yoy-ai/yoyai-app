/**
 * relay-utils.js — Standalone utility functions extracted from relay.js
 *
 * Contains:
 * - _buildSelfAccessContext() — Self-Access Mode prompt builder
 * - _mdToHtml() — moved to ./relay-md-html.js (C635), re-exported below
 * - _extractRichCard() — Binary file → rich card dispatcher; per-format bodies
 *   live in ./relay-rich-card-extractors.js (debt beat 2026-11-17)
 * - _esc/_docxXmlToCard/_xlsxZipToCard/_csvToCard() — moved to ./relay-doc-converters.js (C637), re-exported below
 */

const chatroomFs = require("./chatroom-fs");
const logger = require("../runtime/logger");

// C664 seam: _buildSelfAccessContext body lives in ./relay-selfaccess-family.js (verbatim extraction);
// re-exported via module.exports below so every consumer/pin stays byte-stable.
const { _buildSelfAccessContext } = require("./relay-selfaccess-family");

// ─────────────────────────────────────────────────────────────────────────────
// RICH CARD HELPERS — extract human-readable HTML from office/document files
// so the chatroom can render content inline (no folder hunting required).
// ─────────────────────────────────────────────────────────────────────────────

// C635 seam: _mdToHtml body lives in ./relay-md-html.js (verbatim extraction);
// re-exported via module.exports below so every consumer/pin stays byte-stable.
const { _mdToHtml } = require("./relay-md-html");
const { _esc, _docxXmlToCard, _xlsxZipToCard, _csvToCard } = require("./relay-doc-converters"); // C637: family moved out, re-exported below

// ─────────────────────────────────────────────────────────────────────────────
// SINGLE OWNERS — each of these replaced a hand-rolled copy (count in comment).
// ─────────────────────────────────────────────────────────────────────────────

// Archive listing shell: `unzip -l` and `tar tf` were hand-rolled twice with the
// same argv-array + timeout shape. argv array (not a shell string) is what keeps a
// path containing a quote or space a single argument, so no per-platform quoting.
function _listViaCmd(bin, flag, arcPath) {
  const { execFileSync } = require("child_process");
  return execFileSync(bin, [flag, arcPath], { windowsHide: true, encoding: "utf8", timeout: 5000 }).slice(0, 10000);
}

// C-batch seam (debt beat 2026-11-17): per-format rich-card extractors live in
// ./relay-rich-card-extractors.js (verbatim extraction). This file keeps the
// 25MB cap guard, the zip/ODT branches pinned by w1110-A58, and the dispatch
// order — behaviour is byte-identical to the pre-split if-chain.
const {
  _extractDocCard,
  _extractTextCard,
  _extractMediaCard,
  _unzipBuffer,
  _PLACEHOLDER_ONLY,
} = require("./relay-rich-card-extractors");
const { videoProxyFor, PROXY_EXTS } = require("./relay-video-proxy");
const { imageProxyFor, PROXY_EXTS: IMAGE_PROXY_EXTS } = require("./relay-image-proxy");

// [2026-12-24] Non-web video containers (.mov/.avi/.mkv/...) get an ffmpeg MP4
// proxy so the chatroom <video> can play them inline. The marker prefix lets the
// renderer swap src; no proxy (no ffmpeg / failure) → undefined → old fallback.
const VIDEO_PROXY_MARKER = "__VIDEO_PROXY__";
async function _extractVideoProxyCard(ext, filePath) {
  if (!PROXY_EXTS.has(ext)) return undefined;
  const proxyPath = await videoProxyFor(filePath);
  if (!proxyPath) return undefined;
  return { text: `[Video: ${ext.slice(1)}] inline preview`, html: VIDEO_PROXY_MARKER + proxyPath, title: null };
}

// [2026-12-25] HEIC/HEIF photos (iPhone default) are undecodable by Chromium —
// they showed no rich card at all. Same marker pattern as the video proxy: a
// backend JPEG proxy path the renderer points the <img> at; no proxy → old path.
const IMAGE_PROXY_MARKER = "__IMAGE_PROXY__";
async function _extractImageProxyCard(ext, filePath) {
  if (!IMAGE_PROXY_EXTS.has(ext)) return undefined;
  const proxyPath = await imageProxyFor(filePath);
  if (!proxyPath) return undefined;
  return { text: `[Photo: ${ext.slice(1)}] inline preview`, html: IMAGE_PROXY_MARKER + proxyPath, title: null };
}

// C-batch pass 2 (same file — A58 source-pins forbid moving these bodies out
// of relay-utils.js): the pinned zip/ODT branches get their own functions so
// _extractRichCard itself drops under the 30-pt complexity threshold.
function _extractArchiveCard(ext, buf, filePath) {
  // -- ZIP/TAR/GZ: archive file listing --
  if (ext === ".zip" || ext === ".tar" || ext === ".gz") {
    try {
      let _arcPath = filePath && String(filePath).trim() ? String(filePath) : "";
      let _tmpArc = null;
      let listOut = "";
      try {
        if (!_arcPath && buf && buf.length && buf.length <= 20 * 1024 * 1024) {
          _tmpArc = require("path").join(
            require("os").tmpdir(),
            "yoy-arc-" + Date.now() + "-" + Math.random().toString(36).slice(2, 8) + ext,
          );
          chatroomFs.writeFileSync(_tmpArc, buf);
          _arcPath = _tmpArc;
        }
        if (!_arcPath) {
          listOut = "Archive contents unavailable (no file path provided).";
        } else if (ext === ".zip") {
          try {
            const _zf = _unzipBuffer(chatroomFs.readFileSync(_arcPath));
            listOut = Object.keys(_zf)
              .slice(0, 200)
              .map((k, i) => String(i + 1).padStart(4) + "  " + k + "  (" + _zf[k].length + " bytes)")
              .join("\n");
          } catch (_zfErr) {
            // best-effort: fflate parse failed — shell unzip fallback below is the designed recovery path (W1110-A58)
            listOut = _listViaCmd("unzip", "-l", _arcPath);
          }
        } else {
          listOut = _listViaCmd("tar", "tf", _arcPath);
        }
      } catch (e) {
        // best-effort: both fflate and shell listing failed — degrade to a user-visible message on the rich card (W1110-A58)
        logger.debug("[RichCard] archive listing failed:", e.message);
        listOut = "Unable to list archive contents.";
      } finally {
        if (_tmpArc) {
          try {
            chatroomFs.unlinkSync(_tmpArc);
          } catch (e) {
            /* cleanup: best-effort temp-file unlink — already-gone is fine (W1110-A58) */ logger.debug(
              "[RichCard] temp archive unlink skipped:",
              e?.message || e,
            );
          }
        }
      }
      const html =
        '<div style="padding:14px;background:#1e1e2e;color:#cdd6f4;border-radius:8px;font-size:12px;max-height:360px;overflow-y:auto;font-family:monospace;"><div style="color:#fab387;font-size:11px;margin-bottom:8px;">ARCHIVE \u2022 ' +
        ext.toUpperCase() +
        '</div><pre style="margin:0;white-space:pre-wrap;">' +
        _esc(listOut) +
        "</pre></div>";
      return { text: listOut.slice(0, 20000), html, title: null };
    } catch (e) {
      logger.debug("[RichCard] archive card build failed:", e.message);
      return null;
    }
  }
  return undefined;
}

async function _extractOdfCard(ext, buf) {
  if (ext === ".odt" || ext === ".ods" || ext === ".odp") {
    try {
      const _JSZip = require("jszip");
      const zip = await _JSZip.loadAsync(buf);
      const contentXml = await zip.file("content.xml").async("string");
      if (contentXml) {
        const texts = [];
        const textMatches = contentXml.match(/<text:p[^>]*>(.*?)<\/text:p>/gs) || [];
        for (const tm of textMatches.slice(0, 80)) {
          const clean = tm.replace(/<[^>]+>/g, "").trim();
          if (clean) texts.push(clean);
        }
        const cellMatches = contentXml.match(/<table:table-cell[^>]*>.*?<\/table:table-cell>/gs) || [];
        for (const cm of cellMatches.slice(0, 100)) {
          const clean = cm.replace(/<[^>]+>/g, "").trim();
          if (clean) texts.push(clean);
        }
        if (texts.length > 0) {
          const label = { ".odt": "Document", ".ods": "Spreadsheet", ".odp": "Presentation" }[ext];
          const html = texts
            .slice(0, 60)
            .map((t) => "<div style='margin:2px 0;'>" + t.substring(0, 200) + "</div>")
            .join("");
          return { text: "[" + label + " preview]", html: html, title: null };
        }
      }
    } catch (e) {
      // expected: ODF extraction unavailable/failed — falling through to the generic binary handler below is the designed path (W1110-A58)
      logger.debug("[RichCard] ODF extraction skipped:", e.message);
    }
  }
  return undefined;
}

async function _extractRichCard(ext, buf, filePath = "") {
  const _RICH_CARD_MAX = 25 * 1024 * 1024; // 25MB cap — prevents OOM on huge text/docs
  if (!_PLACEHOLDER_ONLY.has(ext) && buf.length > _RICH_CARD_MAX) {
    logger.debug(`[Relay] ⚠️ Rich card skipped — ${Math.round(buf.length / 1024 / 1024)}MB > 25MB limit`);
    return null;
  }
  try {
    const docCard = await _extractDocCard(ext, buf);
    if (docCard !== undefined) return docCard;
    const textCard = _extractTextCard(ext, buf);
    if (textCard !== undefined) return textCard;
    const arcCard = _extractArchiveCard(ext, buf, filePath);
    if (arcCard !== undefined) return arcCard;
    const odfCard = await _extractOdfCard(ext, buf);
    if (odfCard !== undefined) return odfCard;

    const videoProxyCard = await _extractVideoProxyCard(ext, filePath);
    if (videoProxyCard !== undefined) return videoProxyCard;

    const imageProxyCard = await _extractImageProxyCard(ext, filePath);
    if (imageProxyCard !== undefined) return imageProxyCard;

    const mediaCard = _extractMediaCard(ext, buf);
    if (mediaCard !== undefined) return mediaCard;
  } catch (e) {
    logger.debug("[RichCard] Extraction error:", e.message);
  }
  return null;
}

module.exports = {
  _buildSelfAccessContext,
  _mdToHtml,
  _extractRichCard,
  _esc,
  _docxXmlToCard,
  _xlsxZipToCard,
  _csvToCard,
};
