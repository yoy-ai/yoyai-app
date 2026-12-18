// data-uri.js — single owner for `data:` URI parsing/decoding in the chatroom.
//
// WHY: three call sites (echo-guard.recordRef, echo-guard.isEchoDataUri,
// yoy-link-media-methods._decodeDataUri) each carried a copy of
// /^data:([^;,]+)?(;base64)?,(.*)$/s and disagreed on whether the mime part was
// required, so `data:;base64,…` was opaque to recordRef but decodable elsewhere.
// The payload is message content, so that nested-optional + greedy-tail shape was
// also a ReDoS surface (T2-BC wave-15).
//
// HOW: no regex. A data URI is `<prefix>,<payload>` — split on the first comma,
// O(n), no backtracking, cannot be made to hang. Pure: Buffer only, never throws.

/** Parse a data URI header without decoding the payload. @returns {{mime:(string|null),isBase64:boolean,payload:string}|null} */
function parseDataUri(uri) {
  const s = typeof uri === "string" ? uri : String(uri == null ? "" : uri);
  if (s.length < 6 || s.slice(0, 5).toLowerCase() !== "data:") return null;
  const comma = s.indexOf(",");
  if (comma === -1) return null;
  const header = s.slice(5, comma);
  const payload = s.slice(comma + 1);
  let mime = null;
  let isBase64 = false;
  for (const seg of header.split(";")) {
    if (!seg) continue;
    if (seg.toLowerCase() === "base64") isBase64 = true;
    else if (mime === null) mime = seg;
  }
  return { mime, isBase64, payload };
}

/** Parse + decode a data URI into bytes; null when unparseable (never throws). */
function decodeDataUri(uri, defaultMime = "application/octet-stream") {
  const parsed = parseDataUri(uri);
  if (!parsed) return null;
  const mime = parsed.mime || defaultMime;
  if (parsed.isBase64) return { mime, buf: Buffer.from(parsed.payload, "base64") };
  try {
    return { mime, buf: Buffer.from(decodeURIComponent(parsed.payload), "utf8") };
  } catch (_) {
    return null; // malformed percent-encoding = "not a data URI", never a throw
  }
}

module.exports = { parseDataUri, decodeDataUri };
