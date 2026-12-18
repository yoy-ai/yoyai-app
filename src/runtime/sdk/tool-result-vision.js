"use strict";
/**
 * tool-result-vision.js — [w1130d] image-in-tool_result (WorkBuddy learn-list #3).
 *
 * THE GAP THIS CLOSES: YOY's screenshot tools returned a file PATH (or raw
 * base64) as JSON. The model was told "PNG auto-delivered" by the prompt but
 * never received pixels in the loop — so "verify what you see" was impossible
 * and every visual check degraded to guessing from the path string. WorkBuddy's
 * production loop attaches the image to the tool RESULT itself (screenshot ->
 * vision model -> self-verify -> act -> verify), which is why their computer-use
 * feedback loop converges.
 *
 * CONTRACT (do not weaken):
 *   1. Pure presentation layer. Tool execution and its result shape are
 *      untouched — the SDK's toModelOutput hook only changes what the MODEL
 *      receives. Renderer/history keep the original JSON result.
 *   2. Fail-closed to text. Any decode/downscale/read failure returns null and
 *      the caller falls back to the SDK default (JSON text of the result). The
 *      model must never receive a bogus image part, and a broken screenshot
 *      must never break the run.
 *   3. Bounded payload. Derivatives are <=1280px JPEG; anything still above
 *      MAX_PAYLOAD_BASE64 is demoted to text.
 *   4. Gated twice, both default-open with a kill-switch:
 *      - only when the current model is vision-capable (build-time decision —
 *        image parts sent to a text-only model are a hard provider 400);
 *      - env YOY_VISION_TOOL_RESULT=0|off|false|no|disabled disables it.
 *   5. The textual part ALWAYS carries the original result message + path, so
 *      the model keeps its file reference for crops/grids/attachments.
 */

const MAX_EDGE = 1280;
const MAX_PAYLOAD_BASE64 = 5 * 1024 * 1024; // ~3.7MB binary — provider-safe
const VISION_TOOL_NAMES = ["take_screenshot", "web_screenshot"];

function visionToolResultEnabled() {
  const raw = process.env.YOY_VISION_TOOL_RESULT;
  if (raw === undefined || raw === null || String(raw).trim() === "") return true;
  const v = String(raw).trim().toLowerCase();
  return !(v === "0" || v === "off" || v === "false" || v === "no" || v === "disabled");
}

const _SOFT_REQUIRE_SHARP = () => {
  try {
    return require("sharp");
  } catch (_e) {
    return null; // expected: sharp is an optional dependency — without it the caller falls back to no resize
  }
};

/** Pull an image source out of a tool result, whatever lane produced it. */
function extractImageSource(output) {
  if (!output || typeof output !== "object") return null;
  if (output.success === false || output.ok === false) return null;
  const p = output.path || output.filePath || output.file_path || output.screenshotPath;
  if (typeof p === "string" && /\.(png|jpe?g|webp|bmp)$/i.test(p)) return { kind: "path", value: p };
  const d = output.image || output.data || output.base64 || output.screenshot;
  if (typeof d === "string" && d.trim()) {
    const m = /^data:([^;,]+);base64,(.+)$/.exec(d.trim());
    if (m) return { kind: "base64", mediaType: m[1], value: m[2] };
    if (/^[A-Za-z0-9+/=\s]{4096,}$/.test(d)) return { kind: "base64", mediaType: "image/png", value: d.trim() };
  }
  return null;
}

function _textOf(output, note) {
  const msg = (output && (output.message || output.summary)) || "Screenshot captured.";
  const p = output && (output.path || output.filePath || output.file_path || output.screenshotPath);
  const ref = typeof p === "string" && p ? `\nFile: ${p}` : "";
  return `${String(msg)}${ref}${note ? `\n${note}` : ""}`;
}

/** Downscale raw image bytes via sharp. Returns {data, mediaType} or null. */
async function _downscale(buf) {
  const sharp = _SOFT_REQUIRE_SHARP();
  if (!sharp) return null; // fail-closed: no decoder, no image part
  try {
    if (!buf?.length) return null;
    const out = await sharp(buf, { failOn: "error", limitInputPixels: false })
      .resize({ width: MAX_EDGE, height: MAX_EDGE, fit: "inside", withoutEnlargement: true })
      .jpeg({ quality: 82, chromaSubsampling: "4:2:0" })
      .toBuffer();
    if (!out?.length) return null;
    return { data: out.toString("base64"), mediaType: "image/jpeg" };
  } catch (_e) {
    return null; // expected: a decode/resize failure demotes to text — presentation must never break a run
  }
}

// Deliberately NOT reaching for chatroom/vision-derivative.js here: that module
// is the ATTACHMENT contract (admitted files + boundary-fs + a cached derivative
// file next to the source). A tool-result view must read the path the tool just
// wrote, decode in memory, and write nothing — no attachment plumbing, no
// boundary dependency, works in any process.
const MAX_SOURCE_BYTES = 40 * 1024 * 1024;

function _readBoundedFile(p) {
  try {
    const st = require("node:fs").statSync(p);
    if (!st.isFile() || st.size <= 0 || st.size > MAX_SOURCE_BYTES) return null;
    return require("node:fs").readFileSync(p);
  } catch (_e) {
    return null;
  }
}

/**
 * Build the model-facing output for a screenshot tool call.
 * @returns {Promise<{type:'content',value:Array<object>}|null>} null = use SDK default (text/json)
 */
async function buildScreenshotModelOutput(output) {
  try {
    const src = extractImageSource(output);
    if (!src) return null;
    let srcBuf = null;
    if (src.kind === "path") srcBuf = _readBoundedFile(src.value);
    else srcBuf = Buffer.from(src.value, "base64");
    if (!srcBuf) return null;
    const der = await _downscale(srcBuf);
    if (!der) return null;
    const data = der.data;
    const mediaType = der.mediaType;
    if (!data || data.length > MAX_PAYLOAD_BASE64) return null;
    return {
      type: "content",
      value: [
        {
          type: "text",
          text: _textOf(
            output,
            "(The attached image IS the actual output, downscaled to fit. Read values, text and layout from the IMAGE itself — do not guess from the file name.)",
          ),
        },
        { type: "image-data", data, mediaType },
      ],
    };
  } catch (_e) {
    return null; // expected: never break a run over presentation
  }
}

/**
 * The AI SDK's createToolModelOutput returns whatever toModelOutput gives it —
 * there is NO "null means use the default" path (the SDK then calls
 * mapToolResultOutput(null) and throws `Cannot read properties of null
 * (reading 'type')`, killing the whole turn). [w1219 2026-12-18] Reproduce:
 * any take_screenshot whose file is missing/unreadable → buildScreenshotModelOutput
 * returns null → next request crashes. Mirrors the SDK's own default shape:
 * string → text, anything else (incl. null/undefined) → json.
 */
function _fallbackModelOutput(output) {
  if (typeof output === "string") return { type: "text", value: output };
  return { type: "json", value: output === undefined ? null : output };
}

/**
 * Attach toModelOutput to the screenshot tools. Pure: returns the SAME map when
 * nothing applies (no vision, disabled, no such tools) so callers can use the
 * result unconditionally.
 * @param {{tools: object, visionCapable: boolean}} p
 */
function applyVisionToolOutput({ tools, visionCapable }) {
  if (!tools || typeof tools !== "object") return tools;
  if (visionCapable !== true) return tools;
  if (!visionToolResultEnabled()) return tools;
  let out = tools;
  for (const name of VISION_TOOL_NAMES) {
    const t = out[name];
    if (!t || typeof t !== "object" || typeof t.toModelOutput === "function") continue;
    if (out === tools) out = { ...tools };
    out[name] = Object.assign({}, t, {
      toModelOutput: async ({ output }) => {
        const vision = await buildScreenshotModelOutput(output);
        // [w1219] never return null — it is not a fallback signal to the SDK.
        return vision ?? _fallbackModelOutput(output);
      },
    });
  }
  return out;
}

module.exports = {
  MAX_EDGE,
  VISION_TOOL_NAMES,
  visionToolResultEnabled,
  extractImageSource,
  buildScreenshotModelOutput,
  applyVisionToolOutput,
  _fallbackModelOutput,
};
