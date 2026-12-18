"use strict";

/**
 * Filename sanitisation that keeps every language readable.
 *
 * History: the generators used `name.replace(/[^a-z0-9_ -]/gi, "_")`, which
 * turned any non-ASCII title into a row of underscores — a Chinese report
 * called 「網站基建報告」 landed on Desktop as 「______」. That is data loss in
 * the one place the user actually sees it: the filename.
 *
 * What a filesystem genuinely cannot take is small: path separators, NUL,
 * control characters, and the Windows-reserved set. Everything else — CJK,
 * emoji, accents, dashes — is perfectly legal on macOS, Linux and Windows.
 */

const PATH_SEP_AND_NUL = /[/\\\u0000]/g;
const RESERVED_OR_CONTROL = /[<>:"|?*\u0001-\u001f]/g;
// [D44-F002] Windows silently strips trailing dots/spaces, so "report." and
// "report" collide on disk. Strip them ourselves for cross-platform parity.
const TRAILING_DOTS_SPACES = /[.\s]+$/;
// [D44-F002] Windows-reserved device names — can NEVER be created as a file,
// even with an extension ("CON.docx" fails too). We prefix an underscore.
const RESERVED_DEVICE_NAME = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

/**
 * Turn arbitrary text into a safe, still-human-readable filename stem.
 * @param {string} name raw name (usually a document title)
 * @param {string} [fallback] used when nothing readable survives
 * @returns {string} filename stem — no extension, no path separators
 */
function safeStem(name, fallback = "file") {
  let cleaned = String(name == null ? "" : name)
    .replace(PATH_SEP_AND_NUL, "")
    .replace(RESERVED_OR_CONTROL, "")
    .replace(/^[.\s]+/, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 180)
    // [D44-F002] strip trailing dots/spaces AFTER the slice too, so a name cut
    // at 180 chars can never end in a Windows-illegal trailing dot/space.
    .replace(TRAILING_DOTS_SPACES, "");
  if (!cleaned) return String(fallback);
  // [D44-F002] Windows-reserved device name (checked on the head before the
  // first dot, so "CON.docx" is caught as well) → prefix an underscore.
  const head = cleaned.split(".")[0];
  if (RESERVED_DEVICE_NAME.test(head)) cleaned = "_" + cleaned;
  return cleaned;
}

module.exports = { safeStem };
