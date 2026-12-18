const boundary = require("../runtime/util/boundary-fs.js");
const path = require("path");
const os = require("os");
const logger = require("../runtime/logger.js");
const { execFileSync } = require("child_process");

// Single bounded debug-trail owner — replaces 7 copy-pasted
// `global.YOY_DEBUG console.warn("[catch]", …)` emit sites. Gated on
// global.YOY_DEBUG and capped at 5 emits per process so a failure loop
// cannot flood the console (bounded by design).
const _NORM_TRAIL_CAP = 5;
let _normTrailCount = 0;
function _normTrail(msg) {
  if (!global.YOY_DEBUG || _normTrailCount >= _NORM_TRAIL_CAP) return;
  _normTrailCount += 1;
  console.warn("[AssetNorm:trail]", String(msg).slice(0, 120));
}

// sharp is intentionally NOT used here — Internal AI pipeline and image processing both bundle
// libvips, causing a native class conflict (white screen crash) on macOS when both are
// loaded in the same process. All image operations use Electron's built-in nativeImage instead.
// nativeImage is zero-dep, zero-install, zero conflict — it's part of Electron.
let electronNativeImage = null;
let electronBrowserWindow = null;
try {
  const electron = require("electron");
  electronNativeImage = electron.nativeImage;
  electronBrowserWindow = electron.BrowserWindow;
} catch (_) {
  _normTrail("electron unavailable (unit tests) — image paths skipped by design");
}
const { extractDocumentAsset } = require("./document-extractor");
const { extractAudioAsset } = require("./audio-extractor");
const { extractVideoAsset } = require("./video-extractor");
const { extractSpreadsheetAsset } = require("./spreadsheet-extractor");

/**
 * If attachment has a data URL but no localPath, save to temp file.
 * This allows extractors (PDF, DOCX, XLSX, etc.) to read real file data.
 */
// Row A6 R4: bounded carry of the inline payload for NON-image assets.
// Images already keep their data URL in transport.url; documents had it forced to
// null, so once the materialised temp file was swept a follow-up turn had no bytes
// left. Carrying it here is what lets the registry/rehydration path re-extract the
// same value on the next turn. Cap keeps "index, don't inline" honest for big files.
const INLINE_CARRY_MAX_CHARS = 4 * 1024 * 1024;

function inlineDataUriForCarry(materialized = {}, assetType) {
  if (assetType === "image") return null; // images keep transport.url
  const candidate = materialized.dataUri || materialized.url || "";
  if (typeof candidate !== "string" || candidate.slice(0, 5) !== "data:") return null;
  if (candidate.length > INLINE_CARRY_MAX_CHARS) return null;
  return candidate;
}

function materializeDataUrl(att) {
  const url = String(att.url || "");
  // Check both top-level localPath and transport.localPath (for assets already normalized)
  if (!url.startsWith("data:") || att.localPath || att.path || att.transport?.localPath) return att;

  // Only materialize non-image files (images are sent as data URLs to vision APIs)
  const assetType = inferAssetType(att);
  if (assetType === "image") return att;

  try {
    // Parse data URL: data:[<mediatype>][;base64],<data>
    const match = url.match(/^data:([^;,]*)(?:;base64)?,(.*)$/);
    if (!match?.[2]) return att;

    const base64Data = match[2];
    const buffer = Buffer.from(base64Data, "base64");

    // Create temp file with proper extension
    const name = att.name || att.filename || "attachment";
    const ext = path.extname(name) || ".bin";
    const tmpDir = path.join(os.tmpdir(), "yoy-attachments");
    if (!boundary.exists(tmpDir)) boundary.mkdirp(tmpDir);

    const tmpFile = path.join(tmpDir, `${Date.now()}-${Math.random().toString(36).slice(2)}${ext}`);
    boundary.write(tmpFile, buffer);

    // Return with localPath, real file size, and WITHOUT the huge data URL
    return {
      ...att,
      localPath: tmpFile,
      size: buffer.length,
      sizeBytes: buffer.length,
      url: undefined,
      _tempFile: true,
    };
  } catch (e) {
    // If materialization fails, return original
    return att;
  }
}

function inferAssetType(att = {}) {
  const explicitType = String(att.type || "").toLowerCase();
  if (explicitType === "image") return "image";
  if (explicitType === "video") return "video";
  if (explicitType === "audio") return "audio";
  if (explicitType === "pdf") return "pdf";
  if (explicitType === "doc" || explicitType === "docx") return "document";
  if (explicitType === "csv" || explicitType === "xlsx" || explicitType === "xls") return "spreadsheet";

  const mime = String(att.mimeType || "").toLowerCase();
  const name = String(att.name || att.filename || "").toLowerCase();

  if (mime.startsWith("image/")) return "image";
  if (mime.startsWith("video/")) return "video";
  if (mime.startsWith("audio/")) return "audio";
  if (mime === "application/pdf" || name.endsWith(".pdf")) return "pdf";
  if (mime.includes("wordprocessingml") || mime.includes("msword") || name.endsWith(".doc") || name.endsWith(".docx"))
    return "document";
  if (
    mime.includes("spreadsheetml") ||
    mime.includes("excel") ||
    mime.includes("csv") ||
    mime.includes("opendocument.spreadsheet") ||
    // [2026-11-24 #4610] a TSV that arrives by mime and has no extension was the
    // last spreadsheet shape still typed generic_file → dropped from follow-up
    // context. Caught by assettype-ods-tsv-spreadsheet.test.js, not by reading.
    mime.includes("tab-separated-values") ||
    name.endsWith(".csv") ||
    name.endsWith(".tsv") ||
    name.endsWith(".xlsx") ||
    name.endsWith(".xls") ||
    name.endsWith(".ods")
  )
    return "spreadsheet";

  // Text-based documents: plain text, RTF, markdown, code files
  if (
    mime === "text/plain" ||
    mime === "text/rtf" ||
    mime === "text/markdown" ||
    mime === "application/rtf" ||
    // 2026-11-24: relay (relay-asset-helpers.inferRelayAssetType) already routed these two
    // mimes to document; canonical did not, so an attachment with a JSON/XML mime and no
    // matching extension became generic_file here and was then dropped by
    // selectRelevantFollowUpAssets() (keeps pdf|document) — silently, no error.
    mime === "application/json" ||
    mime === "application/xml" ||
    name.endsWith(".txt") ||
    name.endsWith(".rtf") ||
    name.endsWith(".md") ||
    name.endsWith(".json") ||
    name.endsWith(".xml") ||
    name.endsWith(".html") ||
    name.endsWith(".htm") ||
    name.endsWith(".log")
  )
    return "document";

  if (explicitType === "file") return "generic_file";
  return "generic_file";
}

function inferInlineBytes(att = {}) {
  const declared = Number(att.sizeBytes || att.size || 0);
  if (declared > 0) return declared;
  const url = String(att.url || "");
  if (url.startsWith("data:")) return Math.ceil(url.length * 0.75);
  return 0;
}

function fileUrlToLocalPath(input) {
  const value = String(input || "").trim();
  if (!/^file:\/\//i.test(value)) return null;
  try {
    let normalized = decodeURIComponent(value.replace(/^file:\/\//i, ""));
    normalized = normalized.replace(/^\/+/, "");
    if (/^[A-Za-z]:/.test(normalized)) {
      return normalized.replace(/\//g, path.sep);
    }
    return path.sep + normalized.replace(/\//g, path.sep);
  } catch (_) {
    return null;
  }
}

// ─── PDF first-page rendering ────────────────────────────────────────────────
// Single owner of the asset-result shape — every strategy below returns through
// this, so the data-URL / fileUrl / sizeBytes contract cannot drift per branch.
function _pdfImageResult(pdfPath, localPath, buffer, mimeType, ext) {
  const base = path.basename(pdfPath, path.extname(pdfPath));
  return {
    type: "image",
    name: `${base}-page1.${ext}`,
    mimeType,
    localPath,
    fileUrl: `file:///${localPath.replace(/\\/g, "/")}`,
    url: `data:${mimeType};base64,${buffer.toString("base64")}`,
    sizeBytes: buffer.length,
    sourcePdfPath: pdfPath,
  };
}

// Single owner of magic-byte sniffing — never trust the extension alone.
function _pdfMagicProfile(buf) {
  const sig = buf.slice(0, 8);
  const isPdfByMagic = sig[0] === 0x25 && sig[1] === 0x50 && sig[2] === 0x44 && sig[3] === 0x46; // %PDF
  const isJpegByMagic = sig[0] === 0xff && sig[1] === 0xd8 && sig[2] === 0xff;
  const isPngByMagic = sig[0] === 0x89 && sig[1] === 0x50 && sig[2] === 0x4e && sig[3] === 0x47;
  const isWebPByMagic = sig[0] === 0x52 && sig[1] === 0x49 && sig[2] === 0x46 && sig[3] === 0x41; // RIFF (WebP)
  return {
    isPdfByMagic,
    isJpegByMagic,
    isPngByMagic,
    isWebPByMagic,
    isTrueImage: isJpegByMagic || isPngByMagic || isWebPByMagic,
  };
}

function _isPngMagic(buf) {
  return buf[0] === 0x89 && buf[1] === 0x50;
}

// Single owner of PNG→JPEG recompression via nativeImage (zero-dep, no libvips
// conflict). Returns null when unavailable or when the result is too small.
function _compressToJpeg(buf, quality = 85) {
  if (!electronNativeImage) return null;
  try {
    const jpegBuf = electronNativeImage.createFromBuffer(buf).toJPEG(quality);
    return jpegBuf && jpegBuf.length > 1000 ? jpegBuf : null;
  } catch (err) {
    _normTrail(err?.message || String(err).slice(0, 80));
    return null;
  }
}

// Strategy 1: Mislabeled file — magic bytes confirm it's a real image
// (JPEG/PNG/WebP), not actually a PDF. Convert to PNG via nativeImage.
function _tryMislabeledImage(pdfPath, fileBuffer, pngPath, isTrueImage) {
  if (!electronNativeImage || !isTrueImage) return null;
  try {
    const ni = electronNativeImage.createFromBuffer(fileBuffer);
    if (ni.isEmpty()) return null;
    const { width, height } = ni.getSize();
    if (!(width > 0 && height > 0)) return null;
    const converted = ni.toPNG();
    boundary.write(pngPath, converted);
    logger.debug(
      `[AssetNorm] Mislabeled image detected as PDF — converted to PNG via nativeImage (${converted.length} bytes)`,
    );
    return _pdfImageResult(pdfPath, pngPath, converted, "image/png", "png");
  } catch (imgErr) {
    _normTrail(`mislabel probe: ${imgErr?.message || imgErr}`.slice(0, 120));
    return null;
  }
}

// Strategy 3: pdftoppm, if available.
function _tryPdftoppm(pdfPath, outBase, pngPath) {
  try {
    execFileSync("pdftoppm", ["-png", "-f", "1", "-singlefile", pdfPath, outBase], {
      windowsHide: true,
      stdio: "ignore",
      timeout: 15000,
    });
    if (!boundary.exists(pngPath)) return null;
    const buffer = boundary.read(pngPath);
    // Always validate magic bytes — never return a non-PNG masquerading as PNG
    if (buffer.length > 1000 && _isPngMagic(buffer)) {
      logger.debug(`[AssetNorm] ✅ pdftoppm success → PNG ${Math.round(buffer.length / 1024)}KB`);
      return _pdfImageResult(pdfPath, pngPath, buffer, "image/png", "png");
    }
    logger.debug(
      `[AssetNorm] pdftoppm produced invalid PNG (magic: ${buffer[0]?.toString(16)} ${buffer[1]?.toString(16)}) — skipping`,
    );
    return null;
  } catch (pdftoppmErr) {
    _normTrail(`pdftoppm unavailable (no poppler): ${pdftoppmErr?.message || pdftoppmErr}`.slice(0, 120));
    return null;
  }
}

// Strategy 4: Windows WinRT native PDF renderer (Windows.Data.Pdf — built into
// Windows 10+). Uses the ContentType=WindowsRuntime namespace-loading pattern.
const _WINRT_PS_LINES = [
  "param($PdfIn, $PngOut)",
  "try {",
  "  $null = [Windows.Storage.StorageFile, Windows.Storage, ContentType=WindowsRuntime]",
  "  $null = [Windows.Data.Pdf.PdfDocument, Windows.Data.Pdf, ContentType=WindowsRuntime]",
  "  $null = [Windows.Storage.Streams.InMemoryRandomAccessStream, Windows.Storage.Streams, ContentType=WindowsRuntime]",
  "  $null = [Windows.Storage.Streams.DataReader, Windows.Storage.Streams, ContentType=WindowsRuntime]",
  "  $null = [Windows.Data.Pdf.PdfPageRenderOptions, Windows.Data.Pdf, ContentType=WindowsRuntime]",
  "  $sf = [Windows.Storage.StorageFile]::GetFileFromPathAsync($PdfIn).GetAwaiter().GetResult()",
  "  $doc = [Windows.Data.Pdf.PdfDocument]::LoadFromFileAsync($sf).GetAwaiter().GetResult()",
  '  if ($doc.PageCount -lt 1) { Write-Output "FAIL:empty"; exit }',
  "  $page = $doc.GetPage(0)",
  "  $stream = [Windows.Storage.Streams.InMemoryRandomAccessStream]::new()",
  "  $opts = [Windows.Data.Pdf.PdfPageRenderOptions]::new()",
  "  $opts.DestinationWidth = 1200",
  "  $page.RenderToStreamAsync($stream, $opts).GetAwaiter().GetResult()",
  "  $stream.Seek(0)",
  "  $reader = [Windows.Storage.Streams.DataReader]::CreateDataReader($stream)",
  "  $reader.LoadAsync([uint32]$stream.Size).GetAwaiter().GetResult() | Out-Null",
  "  $bytes = [byte[]]::new($stream.Size)",
  "  $reader.ReadBytes($bytes)",
  "  [System.IO.File]::WriteAllBytes($PngOut, $bytes)",
  '  Write-Output "OK:$($bytes.Length)"',
  '} catch { Write-Output "FAIL:$($_.Exception.Message.Substring(0, [Math]::Min(80, $_.Exception.Message.Length)))" }',
];

// WinRT output → asset. Prefers JPEG via nativeImage, falls back to raw PNG.
function _winRtPayload(pdfPath, outBase, pngOutPath, trimmed) {
  if (!trimmed.startsWith("OK:") || !boundary.exists(pngOutPath)) return null;
  const buf = boundary.read(pngOutPath);
  if (!(buf.length > 1000) || !_isPngMagic(buf)) {
    logger.debug(
      `[AssetNorm] WinRT output is not PNG (magic: ${buf[0].toString(16)} ${buf[1].toString(16)}) — skipping`,
    );
    return null;
  }
  const jpegBuf = _compressToJpeg(buf);
  if (jpegBuf) {
    const jpgPath = `${outBase}-winrt.jpg`;
    boundary.write(jpgPath, jpegBuf);
    logger.debug(`[AssetNorm] ✅ WinRT PDF → JPEG ${Math.round(jpegBuf.length / 1024)}KB (nativeImage)`);
    return _pdfImageResult(pdfPath, jpgPath, jpegBuf, "image/jpeg", "jpg");
  }
  const rawBuf = boundary.read(pngOutPath);
  logger.debug(`[AssetNorm] ✅ WinRT PDF → PNG ${Math.round(rawBuf.length / 1024)}KB`);
  return _pdfImageResult(pdfPath, pngOutPath, rawBuf, "image/png", "png");
}

function _tryWinRt(pdfPath, outBase, isPdfByMagic) {
  if (process.platform !== "win32" || !isPdfByMagic) return null;
  const pngOutPath = `${outBase}-winrt.png`;
  const psScriptPath = `${outBase}-winrt.ps1`;
  try {
    // Script written to a temp file to avoid inline escaping issues
    boundary.write(psScriptPath, _WINRT_PS_LINES.join("\r\n"), "utf8");
    const { execSync } = require("child_process");
    const result = execSync(
      `powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "${psScriptPath}" -PdfIn "${pdfPath}" -PngOut "${pngOutPath}"`,
      { timeout: 20000, windowsHide: true, encoding: "utf8" },
    );
    try {
      boundary.remove(psScriptPath);
    } catch (err) {
      _normTrail(err?.message || String(err).slice(0, 80));
    }
    const trimmed = (result || "").trim();
    logger.debug(`[AssetNorm] WinRT result: ${trimmed.slice(0, 100)}`);
    return _winRtPayload(pdfPath, outBase, pngOutPath, trimmed);
  } catch (winrtErr) {
    logger.debug(`[AssetNorm] WinRT failed: ${(winrtErr.message || "").slice(0, 80)}`);
    return null;
  }
}

// Strategy 5: Electron hidden BrowserWindow capture. Chromium has a built-in PDF
// renderer — screenshot the first page. Works on all platforms, zero deps.
function _capturePdfPageViaElectron(pdfPath, capturedPath) {
  return new Promise((resolve) => {
    let win = null;
    const settle = (ok) => {
      clearTimeout(timer);
      try {
        if (win) win.destroy();
      } catch (err) {
        _normTrail(err?.message || String(err).slice(0, 80));
      }
      resolve(ok);
    };
    const timer = setTimeout(() => {
      try {
        if (win && !win.isDestroyed()) win.destroy();
      } catch (err) {
        _normTrail(err?.message || String(err).slice(0, 80));
      }
      resolve(false);
    }, 15000);
    try {
      win = new electronBrowserWindow({
        width: 1200,
        height: 1600,
        show: false,
        webPreferences: {
          offscreen: false, // don't use offscreen — let Chromium render normally in hidden window
          contextIsolation: true,
          sandbox: false, // sandbox off so local file:// PDF loads cleanly
          nodeIntegration: false,
        },
      });
      win.webContents.on("did-finish-load", async () => {
        try {
          await new Promise((r) => setTimeout(r, 1500)); // let PDFium render the first page
          const image = await win.webContents.capturePage();
          const pngData = image.toPNG();
          if (pngData && pngData.length > 1000) {
            boundary.write(capturedPath, pngData);
            settle(true);
          } else {
            settle(false);
          }
        } catch (err) {
          _normTrail(err?.message || String(err).slice(0, 80));
          settle(false);
        }
      });
      win.webContents.on("did-fail-load", () => settle(false));
      win.loadURL("file:///" + pdfPath.replace(/\\/g, "/"));
    } catch (winErr) {
      settle(false);
    }
  });
}

async function _tryElectronCapture(pdfPath, outBase, isPdfByMagic) {
  if (!electronBrowserWindow || !isPdfByMagic) return null;
  try {
    const capturedPath = `${outBase}-electron.png`;
    const captureSuccess = await _capturePdfPageViaElectron(pdfPath, capturedPath);
    if (!captureSuccess || !boundary.exists(capturedPath)) return null;
    const rawBuffer = boundary.read(capturedPath);
    // Compress PNG capture → JPEG. The window was sized to 1200×1600, so no resize.
    const jpegBuf = _compressToJpeg(rawBuffer);
    if (jpegBuf) {
      const jpgPath = `${outBase}-electron.jpg`;
      boundary.write(jpgPath, jpegBuf);
      logger.debug(`[AssetNorm] ✅ Electron PDF capture → JPEG ${Math.round(jpegBuf.length / 1024)}KB (nativeImage)`);
      return _pdfImageResult(pdfPath, jpgPath, jpegBuf, "image/jpeg", "jpg");
    }
    // nativeImage unavailable (test context) — return raw PNG
    logger.debug(`[AssetNorm] ✅ Electron PDF capture → PNG ${Math.round(rawBuffer.length / 1024)}KB`);
    return _pdfImageResult(pdfPath, capturedPath, rawBuffer, "image/png", "png");
  } catch (electronErr) {
    logger.debug(`[AssetNorm] Electron PDF capture failed: ${electronErr.message}`);
    return null;
  }
}

async function tryRenderPdfFirstPageToImage(pdfPath) {
  if (!pdfPath || !boundary.exists(pdfPath)) return null;
  try {
    const outBase = path.join(os.tmpdir(), "yoy-pdf-vision", `${Date.now()}-${Math.random().toString(36).slice(2)}`);
    boundary.mkdirp(path.dirname(outBase));
    const pngPath = `${outBase}.png`;

    // Read the file once upfront — used for magic-byte check and all strategies
    let fileBuffer = null;
    try {
      fileBuffer = boundary.read(pdfPath);
    } catch (_) {
      return null;
    }

    const magic = _pdfMagicProfile(fileBuffer);
    logger.debug(
      `[AssetNorm] PDF path magic: isPdf=${magic.isPdfByMagic} isJpeg=${magic.isJpegByMagic} isPng=${magic.isPngByMagic} file=${path.basename(pdfPath)}`,
    );

    // Strategy 1: mislabeled image
    const mislabeled = _tryMislabeledImage(pdfPath, fileBuffer, pngPath, magic.isTrueImage);
    if (mislabeled) return mislabeled;

    // Strategy 2: sharp PDF rendering (removed — required libvips+poppler which is not
    // installed on most systems, and caused libvips native crashes on macOS).
    // Strategy 5 (Electron BrowserWindow) is the reliable cross-platform alternative.

    // Strategy 3: pdftoppm
    const viaPdftoppm = _tryPdftoppm(pdfPath, outBase, pngPath);
    if (viaPdftoppm) return viaPdftoppm;

    // Strategy 4: Windows WinRT
    const viaWinRt = _tryWinRt(pdfPath, outBase, magic.isPdfByMagic);
    if (viaWinRt) return viaWinRt;

    // Strategy 5: Electron hidden BrowserWindow capture
    logger.debug(`[AssetNorm] Strategy 5: electronAvailable=${!!electronBrowserWindow} isPdf=${magic.isPdfByMagic}`);
    const viaElectron = await _tryElectronCapture(pdfPath, outBase, magic.isPdfByMagic);
    if (viaElectron) return viaElectron;

    // All strategies failed - return null; raw bytes fallback will handle API injection
    return null;
  } catch (e) {
    return null;
  }
}

async function normalizeAttachment(att = {}, index = 0, options = {}) {
  // Materialize data URLs to temp files for non-image assets
  const materialized = materializeDataUrl(att);
  const basics = _deriveAssetBasics(materialized, index);
  const paths = _deriveAssetPaths(materialized);
  // Row src::ai::asset-normalizer::path-only-sizebytes-backfill (2026-11-26): inferInlineBytes
  // only knows a declared size or a data:-URL length, so a path-only attachment (#4690 sends a
  // path and no bytes) normalised to sizeBytes 0 — the registry then stored bytes:null and the
  // manifest the model reads printed "?". The file is on disk, so its size is knowable: stat it
  // BEFORE _buildNormalizedAsset snapshots basics into the record. Declared size always wins.
  await _backfillSizeFromDisk(basics, paths);
  const normalized = _buildNormalizedAsset(att, materialized, index, basics, paths);

  await _applyDocumentExtraction(normalized, options);
  await _applyAudioExtraction(normalized, options);
  await _applyVideoExtraction(normalized, options);
  await _applySpreadsheetExtraction(normalized, options);

  return normalized;
}

function _deriveAssetBasics(materialized, index) {
  const assetType = inferAssetType(materialized);
  return {
    assetType,
    mimeType: materialized.mimeType || "application/octet-stream",
    name: materialized.name || materialized.filename || `${assetType}-${index + 1}`,
    sizeBytes: inferInlineBytes(materialized),
    media: materialized.media || null,
  };
}

function _deriveAssetPaths(materialized) {
  const derivedFileUrl =
    materialized.fileUrl || (/^file:\/\//i.test(String(materialized.url || "")) ? materialized.url : null);
  const derivedLocalPath =
    materialized.transport?.localPath ||
    materialized.localPath ||
    materialized.path ||
    fileUrlToLocalPath(derivedFileUrl || materialized.url) ||
    null;
  return { derivedFileUrl, derivedLocalPath };
}

// A path-only attachment declares no size and carries no inline payload, so the only source of
// truth left is the file itself. One bounded stat; never overrides a declared size; a path that
// cannot be stat'ed leaves sizeBytes at 0 (the caller already renders that as "unknown").
async function _backfillSizeFromDisk(basics, { derivedLocalPath }) {
  if (basics.sizeBytes || !derivedLocalPath) return;
  try {
    const st = await boundary.promises.stat(derivedLocalPath);
    if (st.isFile() && st.size > 0) basics.sizeBytes = st.size;
  } catch (e) {
    // Unreadable / vanished path — keep 0, do not guess, do not throw. Logged, not swallowed:
    // an empty body here is an EMPTY catch site by the silent-catch audit (scripts/audit-silent-catch.cjs).
    logger.debug(`[AssetNorm] sizeBytes backfill skipped: ${e && e.message}`);
  }
}

function _buildNormalizedAsset(
  att,
  materialized,
  index,
  { assetType, mimeType, name, sizeBytes, media },
  { derivedFileUrl, derivedLocalPath },
) {
  return {
    id: materialized.assetId || materialized.mediaId || materialized.id || `asset_${index + 1}`,
    assetType,
    originType: String(materialized.type || "file").toLowerCase() || "file",
    name,
    mimeType,
    sizeBytes,
    transport: {
      hasInlineData: !!String(materialized.url || materialized.dataUri || "").startsWith("data:"),
      // PREFER dataUri (Telegram images carry base64 here) so vision APIs get a fetchable
      // inline payload instead of file:// URLs they cannot read. Fall back to raw url.
      url: assetType !== "image" ? null : materialized.dataUri || materialized.url || null,
      // R4 fix (2026-11-24, row A6 files:followup-assets-flat-transport): non-image
      // assets used to lose the inline payload here (url forced to null), so a later
      // turn — registry record, rehydration — had no bytes left once the temp
      // localPath was swept. Keep the inline data URL on its own bounded field.
      dataUri: inlineDataUriForCarry(materialized, assetType),
      localPath: derivedLocalPath,
      fileUrl: derivedFileUrl,
      mediaId: materialized.mediaId || media?.id || null,
    },
    source: {
      channel: att.channel || null,
      provider: att.provider || null,
      messageId: att.messageId || null,
    },
    extraction: {
      status: "pending",
      text: null,
      transcript: null,
      keyframes: null,
      structured: null,
      truncated: false,
      reason: null,
    },
    display: {
      label: name,
      subtitle: mimeType,
    },
    // Don't store huge data URLs in raw — just keep metadata
    raw: materialized._tempFile
      ? { ...materialized, url: "[materialized-to-disk]", _tempFile: undefined }
      : materialized,
  };
}

async function _applyDocumentExtraction(normalized, options) {
  const assetType = normalized.assetType;
  if (options.extractDocuments !== false && (assetType === "pdf" || assetType === "document")) {
    const extraction = await extractDocumentAsset(normalized, { maxChars: options.maxDocumentChars || 4000 });
    normalized.extraction = {
      ...normalized.extraction,
      status: extraction.status,
      text: extraction.text || null,
      structured: extraction.text
        ? { kind: extraction.kind, textPreview: extraction.text.slice(0, 500) }
        : extraction.status === "image-heavy"
          ? {
              kind: extraction.kind,
              routeHint: "vision-candidate",
              imageObjectCount: extraction.imageObjectCount || 0,
              pageCount: extraction.pageCount || 0,
            }
          : null,
      truncated: !!extraction.truncated,
      reason: extraction.reason || null,
    };

    if (assetType === "pdf" && extraction.status === "image-heavy" && options.enablePdfVisionFallback !== false) {
      await _applyPdfVisionFallback(normalized, extraction);
    }
  }
}

async function _applyPdfVisionFallback(normalized, extraction) {
  const pdfPath = normalized.transport.localPath || normalized.raw?.localPath || normalized.raw?.path || null;
  const renderedImage = await tryRenderPdfFirstPageToImage(pdfPath);
  if (renderedImage) {
    normalized.extraction.visionCandidate = {
      status: "ready",
      pageCount: extraction.pageCount || 0,
      imageObjectCount: extraction.imageObjectCount || 0,
      image: renderedImage,
    };
  } else {
    // Render failed — store raw PDF bytes so vision-capable APIs can read it natively
    // Claude (Anthropic) accepts raw PDF via document type; GPT-4o+ via file type
    const rawBase64 = _loadRawPdfBase64(normalized);
    normalized.extraction.visionCandidate = {
      status: rawBase64 ? "raw-bytes-only" : "unavailable",
      rawBase64: rawBase64 || null,
      rawMimeType: "application/pdf",
      pageCount: extraction.pageCount || 0,
      imageObjectCount: extraction.imageObjectCount || 0,
      reason: rawBase64 ? "pdf-render-failed-raw-bytes-stored" : "pdf-render-unavailable",
    };
    if (rawBase64) {
      logger.debug(
        `[AssetNorm] ✅ Image-heavy PDF: stored raw bytes (${Math.round((rawBase64.length * 0.75) / 1024)}KB) for native API injection`,
      );
    } else {
      logger.debug(`[AssetNorm] ❌ Image-heavy PDF: could not store raw bytes — visionCandidate=unavailable`);
    }
  }
}

function _loadRawPdfBase64(normalized) {
  let rawBase64 = null;
  const pdfRawPath =
    normalized.transport.localPath ||
    normalized.raw?.localPath ||
    normalized.raw?.path ||
    fileUrlToLocalPath(normalized.transport.fileUrl || normalized.raw?.url || "") ||
    null;
  logger.debug(
    `[AssetNorm] Raw bytes fallback: pdfRawPath=${pdfRawPath} exists=${pdfRawPath ? boundary.exists(pdfRawPath) : false}`,
  );
  if (pdfRawPath && boundary.exists(pdfRawPath)) {
    try {
      const rawBuffer = boundary.read(pdfRawPath);
      if (rawBuffer.length > 0 && rawBuffer.length <= 20 * 1024 * 1024) {
        // max 20MB
        rawBase64 = rawBuffer.toString("base64");
      }
    } catch (readErr) {
      logger.debug(`[AssetNorm] Raw bytes read error: ${readErr.message}`);
    }
  } else if (pdfRawPath) {
    logger.debug(`[AssetNorm] Raw bytes path does not exist: ${pdfRawPath}`);
  } else {
    logger.debug(
      `[AssetNorm] Raw bytes: no path available — transport.localPath=${normalized.transport.localPath} fileUrl=${normalized.transport.fileUrl}`,
    );
  }
  return rawBase64;
}

async function _applyAudioExtraction(normalized, options) {
  if (options.extractAudio !== false && normalized.assetType === "audio") {
    const audioExtraction = await extractAudioAsset(normalized, {
      maxFileSizeBytes: options.maxAudioFileSizeBytes || 25 * 1024 * 1024,
      whisperApiKey: options.whisperApiKey || null,
      groqApiKey: options.groqApiKey || null,
      googleApiKey: options.googleApiKey || null,
      maxTranscriptChars: options.maxTranscriptChars || 8000,
    });
    normalized.extraction = {
      ...normalized.extraction,
      status: audioExtraction.status,
      transcript: audioExtraction.transcript || null,
      truncated: !!audioExtraction.truncated,
      reason: audioExtraction.reason || null,
    };
  }
}

async function _applyVideoExtraction(normalized, options) {
  if (options.extractVideo !== false && normalized.assetType === "video") {
    const videoExtraction = await extractVideoAsset(normalized, {
      maxFileSizeBytes: options.maxVideoFileSizeBytes || 100 * 1024 * 1024,
    });
    normalized.extraction = {
      ...normalized.extraction,
      status: videoExtraction.status,
      transcript: videoExtraction.transcript || null,
      frames: videoExtraction.frames || null,
      truncated: !!videoExtraction.truncated,
      reason: videoExtraction.reason || null,
    };
  }
}

async function _applySpreadsheetExtraction(normalized, options) {
  if (options.extractSpreadsheet !== false && normalized.assetType === "spreadsheet") {
    const spreadsheetExtraction = await extractSpreadsheetAsset(normalized, {
      maxChars: options.maxSpreadsheetChars || 4000,
    });
    normalized.extraction = {
      ...normalized.extraction,
      status: spreadsheetExtraction.status,
      text: spreadsheetExtraction.text || null,
      structured: spreadsheetExtraction.structured || null,
      truncated: !!spreadsheetExtraction.truncated,
      reason: spreadsheetExtraction.reason || null,
    };
  }
}

async function normalizeAttachments(attachments = [], options = {}) {
  const normalized = await Promise.all(
    (Array.isArray(attachments) ? attachments : []).map((att, index) => normalizeAttachment(att, index, options)),
  );

  if (options.expandVisionReadyPdfToImage !== false) {
    const expanded = [];
    for (const asset of normalized) {
      expanded.push(asset);
      if (
        asset?.assetType === "pdf" &&
        asset?.extraction?.visionCandidate?.status === "ready" &&
        asset?.extraction?.visionCandidate?.image
      ) {
        const img = asset.extraction.visionCandidate.image;
        expanded.push({
          id: `${asset.id}__vision_image`,
          assetType: "image",
          originType: "image",
          name: img.name || `${asset.name || "pdf"}-page1.png`,
          mimeType: img.mimeType || "image/png",
          sizeBytes: Number(img.sizeBytes || 0),
          transport: {
            hasInlineData: !!String(img.url || "").startsWith("data:"),
            url: img.url || null,
            localPath: img.localPath || null,
            fileUrl: img.fileUrl || null,
            mediaId: asset.transport?.mediaId || null,
          },
          source: {
            channel: asset.source?.channel || null,
            provider: asset.source?.provider || null,
            messageId: asset.source?.messageId || null,
          },
          extraction: {
            status: "ready",
            text: null,
            transcript: null,
            keyframes: null,
            structured: {
              kind: "vision-ready-image-from-pdf",
              sourcePdfAssetId: asset.id,
              sourcePdfName: asset.name || null,
            },
            truncated: false,
            reason: "derived-from-image-heavy-pdf",
          },
          display: {
            label: img.name || `${asset.name || "pdf"}-page1.png`,
            subtitle: "Rendered from PDF for direct vision analysis",
          },
          raw: {
            sourcePdfAssetId: asset.id,
            sourcePdfName: asset.name || null,
            sourcePdfPath: img.sourcePdfPath || asset.transport?.localPath || null,
            derivedFromVisionCandidate: true,
          },
        });
      }
    }
    return expanded;
  }

  return normalized;
}

module.exports = {
  normalizeAttachments,
};
