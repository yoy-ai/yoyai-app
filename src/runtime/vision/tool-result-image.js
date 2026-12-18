/**
 * [w1132b] Vision in tool results — let the model SEE what a tool captured.
 *
 * WHY. Every screenshot/vision tool returns a *path*. `engine.js` turned that into
 * `JSON.stringify(result)`, so a model that takes a screenshot can never look at it:
 * it reads "saved to C:\...\shot.png" and guesses. That breaks the whole
 * screenshot → look → act loop on Windows, which is exactly the parity gap this
 * lane exists to close.
 *
 * SHAPE
 *  - Anthropic: a `tool_result` accepts content BLOCKS, so the image rides inside the
 *    result itself: [{type:"text",text:"<json>"},{type:"image",source:{...}}].
 *  - OpenAI/compatible: the `tool` role is text-only, so the image is attached to a
 *    follow-up user message right after the tool results.
 *
 * RULES
 *  - The JSON stays in the result even when an image is attached: the path is still
 *    the thing the model needs to EDIT the file.
 *  - Never throw, never read anything that is not an image extension, never attach
 *    more than `maxBytes` (a 40 MB PNG would blow the context window silently).
 *  - Only base64 that sniffs as PNG/JPEG/WEBP is attached: a tool that returns
 *    `{base64: "<some hash>"}` must not be treated as an image.
 */

const IMAGE_MAX_BYTES = 3 * 1024 * 1024; // Anthropic's practical per-image ceiling
const IMAGE_EXT = /\.(png|jpe?g|webp)$/i;

const EXT_MIME = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp" };

/** Magic-byte sniff. Returns mime or null — extensions lie, bytes do not. */
function sniffMime(buf) {
  if (!buf || !buf.length) return null;
  if (buf.length > 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return "image/png";
  }
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
  if (
    buf.length > 12 &&
    buf[0] === 0x52 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x46 &&
    buf[8] === 0x57 &&
    buf[9] === 0x45 &&
    buf[10] === 0x42 &&
    buf[11] === 0x50
  ) {
    return "image/webp";
  }
  return null;
}

/** Default disk reader: the sanctioned single-owner module, never raw fs. */
function defaultReader(p) {
  return require("../util/boundary-fs").read(p);
}

/** Accepts "data:image/png;base64,AAA…" or a bare base64 string; validates by sniff. */
function fromBase64String(raw) {
  if (typeof raw !== "string" || raw.length < 32) return null;
  let mime = null;
  let data = raw;
  const m = /^data:([a-z]+\/[a-z0-9.+-]+);base64,/i.exec(raw);
  if (m) {
    mime = m[1].toLowerCase();
    data = raw.slice(m[0].length);
  }
  if (!/^[A-Za-z0-9+/=\r\n]+$/.test(data)) return null;
  let buf;
  try {
    buf = Buffer.from(data, "base64");
  } catch (e) {
    // expected: a missing/unreadable artefact means "no image for the model" — the tool result text already
    // carries the failure, so this best-effort reader stays silent by design.
    if (e) return null;
  }
  if (!buf || !buf.length) return null;
  const sniffed = sniffMime(buf);
  if (!sniffed) return null; // a base64 blob that is not an image is not an image
  if (mime && mime !== sniffed) mime = sniffed; // trust the bytes
  return { mimeType: sniffed, base64: buf.toString("base64"), bytes: buf.length, origin: "inline" };
}

const PATH_KEYS = ["path", "filePath", "filepath", "savedTo", "screenshotPath", "imagePath", "outputPath"];
const B64_KEYS = ["image", "imageBase64", "base64", "screenshotBase64", "image_b64", "data"];
const URI_KEYS = ["dataUri", "imageUrl", "thumbnailDataUri"];

/**
 * Pull an image out of a tool result.
 * @param {object} result tool result object
 * @param {{readFile?:Function, maxBytes?:number}} [deps] injectable for tests
 * @returns {{mimeType:string, base64:string, bytes:number, origin:string}|null}
 */
function extractToolImage(result, deps = {}) {
  const maxBytes = Number.isFinite(deps.maxBytes) ? deps.maxBytes : IMAGE_MAX_BYTES;
  const readFile = typeof deps.readFile === "function" ? deps.readFile : deps.disableDiskRead ? null : defaultReader;
  if (!result || typeof result !== "object" || Array.isArray(result)) return null;
  // [win-sync w1132b] a FAILED tool that still carries a path (e.g. a stale screenshot from a previous run) must not
  // put an image in front of the model as if this turn produced it — the JSON text already says it failed.
  if (result.success === false || result.ok === false) return null;

  // 1) explicit base64 / data URI on the result or on modelSafe
  const carriers = [result];
  if (result.modelSafe && typeof result.modelSafe === "object") carriers.push(result.modelSafe);
  for (const carrier of carriers) {
    for (const k of [...URI_KEYS, ...B64_KEYS]) {
      const v = carrier[k];
      if (typeof v !== "string") continue;
      const hit = fromBase64String(v);
      if (hit) {
        if (hit.bytes > maxBytes) return null;
        return hit;
      }
    }
  }

  // 2) a file on disk — only for image extensions, only through the injected reader
  if (!readFile) return null;
  for (const carrier of carriers) {
    for (const k of PATH_KEYS) {
      const p = carrier[k];
      if (typeof p !== "string" || !IMAGE_EXT.test(p)) continue;
      let buf;
      try {
        buf = readFile(p);
      } catch (e) {
        if (e) continue; // expected: tool said it saved a file that is not there → no image
      }
      if (!buf || !buf.length || buf.length > maxBytes) continue;
      const mime = sniffMime(buf);
      if (!mime) continue;
      return { mimeType: mime, base64: Buffer.from(buf).toString("base64"), bytes: buf.length, origin: p };
    }
  }
  return null;
}

/**
 * Anthropic `tool_result.content`: blocks instead of a bare string when we have an image.
 * Falls back to the exact previous string when we do not, so nothing else changes.
 * @param {object} result
 * @param {object} [image] result of extractToolImage
 */
function anthropicToolResultContent(result, image) {
  let text;
  try {
    text = JSON.stringify(result);
  } catch (e) {
    // expected: stringification is best-effort — falling back to String(result) loses nothing the model needs
    if (e) text = String(result);
  }
  if (!image) return text;
  return [
    { type: "text", text },
    {
      type: "image",
      source: { type: "base64", media_type: image.mimeType, data: image.base64 },
    },
  ];
}

/**
 * OpenAI-compatible follow-up user message carrying the image(s) a tool produced.
 * Text-only `tool` messages stay untouched; this rides after them.
 * @param {Array<{tool:string, image:object}>} shots
 */
function openAIVisionFollowUp(shots) {
  const list = Array.isArray(shots) ? shots.filter((s) => s && s.image) : [];
  if (!list.length) return null;
  const content = [
    {
      type: "text",
      text: `[Tool image${list.length > 1 ? "s" : ""}] ${list
        .map((s) => s.tool + " (" + s.image.mimeType + ", " + Math.round(s.image.bytes / 1024) + " KB)")
        .join(
          ", ",
        )} — the capture${list.length > 1 ? "s" : ""} shown below, so you can read ${list.length > 1 ? "them" : "it"} instead of guessing.`,
    },
  ];
  for (const s of list) {
    content.push({
      type: "image_url",
      image_url: { url: `data:${s.image.mimeType};base64,${s.image.base64}`, detail: "low" },
    });
  }
  return { role: "user", content };
}

module.exports = {
  IMAGE_MAX_BYTES,
  extractToolImage,
  anthropicToolResultContent,
  openAIVisionFollowUp,
  sniffMime,
  fromBase64String,
};
