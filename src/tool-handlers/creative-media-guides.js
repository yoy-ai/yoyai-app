/**
 * creative-media-guides.js — [P3-117 2026-10-30 fleet audit] the media family
 * answered "wrong-file" questions with "wrong-parameter" errors.
 *
 * Four real rows, three agents, three machines — and in EVERY one the model had
 * handed a media tool something that is not a media file:
 *
 *   • 2026-10-28T22:26:59.363Z  edit_image {operation:"ai_edit"}
 *       → "input_path is required."            (no shape, no example)
 *   • 2026-10-29T11:47:41.671Z  edit_image {operation:"ai_edit", input_path:"placeholder"}
 *       → "edit_prompt is required for ai_edit operation."
 *   • 2026-10-29T12:06:44.172Z  edit_image {operation:"ai_edit", input_path:"…/AME/c444-knife.py"}
 *       → "edit_prompt is required for ai_edit operation."
 *   • 2026-10-28T14:13:36.086Z  edit_media {operation:"add_text", input_path:"…/ame3/scripts/kb537_spec.py"}
 *       → "add_text requires ffmpeg compiled with libfreetype …"
 *
 * Three of the four were told to fix a PARAMETER (`edit_prompt`, ffmpeg) when the
 * real fault was the FILE: `_editImage` validated `edit_prompt` before it ever
 * looked at `input_path` (pinned body, see r117 G1), and it builds the upload
 * mimeType from the extension alone — so `c444-knife.py` became `image/jpeg` and
 * went to OpenAI as an image. `_editMedia` only checked existence, so a Python
 * script sailed past the gate into the ffmpeg filter probe and came back with a
 * libfreetype lecture about a file ffmpeg was never going to open.
 *
 * The agent's actual intent in those rows was editing SOURCE CODE — its only
 * correct next move is `read_file` / `edit_file`, which no media error mentions.
 *
 * Why this lives outside creative-media-family.js: r117 G1 pins that file's
 * `applyMediaFamily` body byte-exact against its C117 zone + 6 deltas, and the
 * pinned geometry is not ours to re-pin. So the gate is installed as a wrapper
 * on the prototype AFTER the family is applied (creative-tools.js), which also
 * lets it run BEFORE the original method — the parameter-order bug cannot be
 * fixed from an after-the-fact hook without paying for an OpenAI upload first.
 *
 * Contract (same as P3-12 / P3-116):
 *  1. `error` stays byte-identical wherever the original already answered for
 *     the same fault — telemetry, repeat-guard and failure-log row signatures
 *     must not drift.
 *  2. The instruction goes in `message` (the SDK serialises it to the model).
 *  3. A SUCCESS result is returned untouched — no key is invented.
 *  4. Only measured facts are stated: the path that was checked, the extension
 *     that was actually found, the extensions the tool actually accepts.
 *  5. An extension we do not recognise is NOT judged — it passes through to the
 *     real handler, so this cannot block a format we simply forgot to list.
 */

const boundary = require("../runtime/util/boundary-fs");
const path = require("path");

const IMAGE_EXTS = [
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".avif",
  ".gif",
  ".bmp",
  ".tif",
  ".tiff",
  ".heic",
  ".heif",
  ".ico",
  ".svg",
];

const MEDIA_EXTS = [
  // video
  ".mp4",
  ".mov",
  ".m4v",
  ".webm",
  ".mkv",
  ".avi",
  ".flv",
  ".wmv",
  ".mpeg",
  ".mpg",
  ".ts",
  ".3gp",
  // audio
  ".mp3",
  ".wav",
  ".m4a",
  ".aac",
  ".flac",
  ".ogg",
  ".opus",
  ".aiff",
  ".aif",
  ".wma",
  ".amr",
  ".caf",
  // still images are media too
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".avif",
  ".gif",
  ".bmp",
  ".tif",
  ".tiff",
  ".heic",
  ".heif",
];

// Extensions that are definitionally NOT media. Only these get judged — an
// unknown extension falls through to the handler rather than being blocked.
const CODE_EXTS = [
  ".js",
  ".mjs",
  ".cjs",
  ".jsx",
  ".ts",
  ".tsx",
  ".py",
  ".rb",
  ".go",
  ".rs",
  ".java",
  ".kt",
  ".c",
  ".cc",
  ".cpp",
  ".h",
  ".hpp",
  ".m",
  ".swift",
  ".php",
  ".sh",
  ".bash",
  ".zsh",
  ".ps1",
  ".json",
  ".jsonl",
  ".yaml",
  ".yml",
  ".toml",
  ".ini",
  ".cfg",
  ".xml",
  ".html",
  ".htm",
  ".css",
  ".scss",
  ".md",
  ".mdx",
  ".txt",
  ".csv",
  ".tsv",
  ".log",
  ".sql",
  ".lock",
];

const SPECS = {
  _editImage: {
    tool: "edit_image",
    kind: "image",
    exts: IMAGE_EXTS,
    notFound: (p) => `Input file not found: ${p}`,
    notAKind: (p) => `Input is not an image: ${p}`,
    operations: "resize, crop, rotate, text_overlay, convert, composite, adjust, ai_edit",
    hint: "glob for *.png / *.jpg, take a screenshot, or generate one with generate_image",
    example: "/Users/you/Pictures/photo.png",
  },
  _editMedia: {
    tool: "edit_media",
    kind: "media",
    exts: MEDIA_EXTS,
    notFound: (p) => `Input not found: ${p}`,
    notAKind: (p) => `Input is not a media file: ${p}`,
    operations:
      "trim, convert, extract_audio, merge, speed, volume, compress, thumbnail, fade, reverse, rotate, extract_frame, info",
    hint: "glob for the media extension (e.g. *.mp4 / *.mp3), or record one first",
    example: "/Users/you/Movies/clip.mp4",
  },
};

function _extOf(p) {
  try {
    return path.extname(p).toLowerCase();
  } catch (_) {
    return "";
  }
}

function _exists(p) {
  try {
    return boundary.exists(p);
  } catch (_) {
    return false;
  }
}

function _listOf(exts) {
  return exts.slice().sort().join(" ");
}

function _suggest(p) {
  try {
    const { suggestForMissingPath } = require("../runtime/path-suggest");
    return String(suggestForMissingPath(p) || "").trim();
  } catch (_) {
    return "";
  }
}

/**
 * Decide whether `args.input_path` is usable for `spec`.
 *
 * Returns `null` when the value is present, on disk and (when we can tell) the
 * right kind of file — i.e. "the handler's own answer is the right answer".
 * Otherwise `{ error, message }`: `error` matches the string the pinned handler
 * uses for that same fault, `message` carries the instruction.
 */
function mediaInputGate(spec, args) {
  const raw = (args || {}).input_path;
  const given = typeof raw === "string" ? raw.trim() : "";

  if (!given) {
    const sent = raw === undefined ? "was not sent at all" : `was sent as ${JSON.stringify(raw)}`;
    return {
      error: "input_path is required.",
      message: [
        `${spec.tool} edits an existing ${spec.kind} file on disk — input_path ${sent}.`,
        `Pass the absolute path of that file, e.g. "input_path": "${spec.example}".`,
        `If you do not have the path yet: ${spec.hint}.`,
        `Accepted: ${_listOf(spec.exts)}.`,
      ].join(" "),
    };
  }

  const abs = path.resolve(given);
  const hasSep = given.includes("/") || given.includes(path.sep);
  const ext = _extOf(given);

  if (!_exists(abs)) {
    const parts = [
      `${spec.tool} edits an existing ${spec.kind} file on disk, and this one is not there (checked ${abs}).`,
    ];
    if (!hasSep) {
      parts.push(
        `"${given}" is a bare word, not a path — if it stood in for "some file", put the real absolute path there instead.`,
      );
    }
    parts.push(`Retrying "${given}" unchanged cannot succeed — locate the real file first: ${spec.hint}.`);
    if (hasSep) {
      const suggestions = _suggest(abs);
      if (suggestions) parts.push(suggestions);
    }
    return { error: spec.notFound(given), message: parts.join(" ") };
  }

  if (CODE_EXTS.includes(ext)) {
    return {
      error: spec.notAKind(given),
      message: [
        `"${given}" exists, but it is a ${ext.slice(1).toUpperCase()} file — ${spec.tool} only opens ${spec.kind} files, so it cannot read it and no retry will change that.`,
        `If the task is to change THIS file's contents, use read_file to see it and edit_file (or write_file) to change it.`,
        `If you need an input file of another kind: ${spec.hint}.`,
        `${spec.tool} operations are: ${spec.operations}. Accepted types: ${_listOf(spec.exts)}.`,
      ].join(" "),
    };
  }

  // Recognised kind, or a format we do not judge: let the handler answer.
  return null;
}

const INSTALLED = Symbol.for("yoy.mediaInputGuides");

/**
 * Wrap `_editImage` / `_editMedia` so the input gate runs BEFORE the handler.
 * Idempotent — creative-tools.js may apply the mixin more than once.
 */
function installMediaInputGuides(Klass) {
  if (!Klass || !Klass.prototype || Klass.prototype[INSTALLED]) return Klass;
  Klass.prototype[INSTALLED] = true;
  for (const name of Object.keys(SPECS)) {
    const original = Klass.prototype[name];
    if (typeof original !== "function") continue;
    const spec = SPECS[name];
    Klass.prototype[name] = async function (args) {
      const gated = mediaInputGate(spec, args || {});
      if (gated) return { success: false, error: gated.error, message: gated.message };
      return original.call(this, args);
    };
  }
  return Klass;
}

module.exports = { installMediaInputGuides, mediaInputGate, IMAGE_EXTS, MEDIA_EXTS, CODE_EXTS };
