/**
 * mime-types.js — SINGLE OWNER for extension -> MIME resolution.
 *
 * Collapses 3 drifted inline tables that each answered the same question:
 *   relay-rich-card-extractors.js  image map  (".png" dotted keys)
 *   creative-io-infra.js           _getMimeType (bare keys, 17 entries)
 *   creative-python-qr3d-family.js 3D map      (bare keys, 4 entries)
 * Keys are bare extensions (no leading dot); callers may pass either a
 * dotted ext, a bare ext, or a full path — bareExt() normalises all three.
 */
const _DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const _XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const _PPTX = "application/vnd.openxmlformats-officedocument.presentationml.presentation";
const _ODF = "application/vnd.oasis.opendocument.";
const OCTET = "application/octet-stream";

const MIME_BY_EXT = Object.freeze({
  docx: _DOCX,
  xlsx: _XLSX,
  pptx: _PPTX,
  pdf: "application/pdf",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
  svgz: "image/svg+xml",
  bmp: "image/bmp",
  ico: "image/x-icon",
  odt: _ODF + "text",
  ods: _ODF + "spreadsheet",
  odp: _ODF + "presentation",
  blend: "application/x-blender",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  mp4: "video/mp4",
  glb: "model/gltf-binary",
  gltf: "model/gltf+json",
  stl: "model/stl",
  obj: "text/plain",
});

const IMAGE_EXTS = Object.freeze(new Set(["png", "jpg", "jpeg", "gif", "webp", "svg", "svgz", "bmp", "ico"]));

const bareExt = (p) =>
  String(p || "")
    .toLowerCase()
    .replace(/^.*\./, "");
const mimeFor = (p, fallback = OCTET) => MIME_BY_EXT[bareExt(p)] || fallback;
const isImageExt = (p) => IMAGE_EXTS.has(bareExt(p));

module.exports = { MIME_BY_EXT, OCTET, mimeFor, isImageExt, bareExt };
