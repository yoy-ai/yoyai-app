// vision-derivative.js — SINGLE OWNER of vision-sized image derivatives.
//
// WHY THIS EXISTS (2026-11-25): admission has no size gate (#4690). A >50MB
// image is admitted path-only and flagged `needsDerivative: true` so "a
// vision-sized copy is made on read" — but nothing ever consumed that flag.
// `resolveVisionUrl()` then did a full `readFileSync` of a 50MB+ file and
// base64'd it (~70MB string) straight into an `image_url` part. Providers
// reject or time out, so the user's image was admitted and then never seen.
//
// Contract (do not weaken):
//   1. Input is a path that was ALREADY admitted. This module never admits,
//      never rejects, never gates.
//   2. Output is a derivative with max edge <= 1536px, as a data URI.
//   3. The ORIGINAL FILE BYTES ARE NEVER WRITTEN. Only reads.
//   4. A corrupt/undecodable image is reported HONESTLY — { ok:false, code }
//      — so the caller can tell the model the truth instead of shipping a
//      bogus payload or silently dropping the attachment.
const path = require("path");
// Non-literal fs goes through the repo fs owner (boundary-fs) instead of a
// suppression comment, so the audit trail for the non-literal-fs rule lives
// in that module. The path here was already admitted upstream.
const boundary = require("../runtime/util/boundary-fs");

const DERIVATIVE_MAX_EDGE = 1536;
// Above this, a full read + base64 is a payload hazard on its own, even when
// the caller forgot to stamp needsDerivative.
const DERIVATIVE_TRIGGER_BYTES = 10 * 1024 * 1024;

function _softRequireSharp() {
  try {
    return require("sharp");
  } catch (_e) {
    return null;
  }
}

function wantsDerivative(img = {}) {
  if (!img || typeof img !== "object") return false;
  if (img.needsDerivative === true) return true;
  return Number(img.sizeBytes || 0) > DERIVATIVE_TRIGGER_BYTES;
}

// An admitted attachment may carry its path under several field names.
function admittedPath(img = {}) {
  const candidates = [img.localPath, img.filePath, img.path, img.fileUrl];
  for (const c of candidates) {
    if (typeof c === "string" && c.length > 0 && !c.startsWith("data:")) return c;
  }
  if (typeof img.url === "string" && img.url.startsWith("file://")) {
    try {
      return decodeURIComponent(img.url.replace(/^file:\/\/+/, ""));
    } catch (_e) {
      return img.url.replace(/^file:\/\/+/, "");
    }
  }
  return null;
}

/**
 * Produce a vision-sized derivative from an already-admitted image path.
 *
 * @returns {Promise<{ok:true,dataUri:string,bytes:number,width:number,height:number,
 *   maxEdge:number,scaled:boolean,sourceBytes:number} |
 *   {ok:false,code:string,error:string,sourceBytes?:number}>}
 *   code ∈ NO_PATH | ENOENT | NOT_A_FILE | EMPTY_FILE | DECODE_FAILED | NO_DECODER
 */
async function ensureVisionDerivative({ filePath, mimeType, maxEdge = DERIVATIVE_MAX_EDGE } = {}) {
  if (typeof filePath !== "string" || filePath.trim() === "") {
    return { ok: false, code: "NO_PATH", error: "no admitted path to downscale from" };
  }

  let stat = null;
  try {
    stat = boundary.statSync(filePath);
  } catch (e) {
    return { ok: false, code: "ENOENT", error: `cannot stat ${path.basename(filePath)}: ${e.code || e.message}` };
  }
  if (!stat.isFile()) {
    return { ok: false, code: "NOT_A_FILE", error: `${path.basename(filePath)} is not a regular file` };
  }
  if (stat.size === 0) {
    return { ok: false, code: "EMPTY_FILE", error: `${path.basename(filePath)} is 0 bytes`, sourceBytes: 0 };
  }

  const sharp = _softRequireSharp();
  if (!sharp) {
    return {
      ok: false,
      code: "NO_DECODER",
      error: "no image decoder available (sharp missing)",
      sourceBytes: stat.size,
    };
  }

  try {
    // failOn:"error" — a truncated/corrupt file must throw, not silently yield
    // a half-decoded image. limitInputPixels off: >50MP camera files are legal.
    const pipeline = sharp(filePath, { failOn: "error", limitInputPixels: false });
    const meta = await pipeline.metadata();
    if (!meta?.width || !meta.height) {
      return {
        ok: false,
        code: "DECODE_FAILED",
        error: `undecodable image (${mimeType || meta?.format || "unknown"}): no dimensions`,
        sourceBytes: stat.size,
      };
    }

    const longest = Math.max(meta.width, meta.height);
    const scaled = longest > maxEdge;
    let out = pipeline;
    if (scaled) {
      out = out.resize({ width: maxEdge, height: maxEdge, fit: "inside", withoutEnlargement: true });
    }
    // JPEG keeps the payload small and is universally vision-supported.
    const buf = await out.jpeg({ quality: 82, chromaSubsampling: "4:2:0" }).toBuffer();
    if (!buf || buf.length === 0) {
      return {
        ok: false,
        code: "DECODE_FAILED",
        error: "decoder produced an empty derivative",
        sourceBytes: stat.size,
      };
    }

    const outMeta = await sharp(buf).metadata();
    return {
      ok: true,
      dataUri: "data:image/jpeg;base64," + buf.toString("base64"),
      bytes: buf.length,
      width: outMeta?.width || (scaled ? maxEdge : meta.width),
      height: outMeta?.height || (scaled ? maxEdge : meta.height),
      maxEdge,
      scaled,
      sourceBytes: stat.size,
    };
  } catch (e) {
    return {
      ok: false,
      code: "DECODE_FAILED",
      error: `cannot decode ${path.basename(filePath)}: ${e.message}`,
      sourceBytes: stat.size,
    };
  }
}

module.exports = {
  ensureVisionDerivative,
  wantsDerivative,
  admittedPath,
  DERIVATIVE_MAX_EDGE,
  DERIVATIVE_TRIGGER_BYTES,
};
