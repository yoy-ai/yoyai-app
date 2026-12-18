/**
 * Single owner for "part zone" extraction in split-lineage guards.
 *
 * Why this exists: `function zoneOfPart(...)` had been hand-copied into three
 * split tests (r150, r28, r155) and the copies drifted apart while KEEPING the
 * name:
 *   - r28 / r155 strip everything above the part's header close ("\n *\/\n")
 *   - r150 slices the mixin class body between `class X {` and the export tail
 * Both are legitimate zones, but under one name a fix to one test silently
 * re-pinned the wrong bytes in another — the same drift that made three stray
 * definitions count as one in r120/r125/r87 (see helpers/source-pin.js).
 * Two mechanisms, two explicit names, one file that owns the slicing rules.
 *
 * Neither helper reaches into git history: a sha256 over the returned zone
 * cannot age out when history is rewritten or gc'd.
 */
const fs = require("fs");

/**
 * Everything after the part's header block comment, with the single trailing
 * newline dropped. Used by the "middle-cut" lineage guards (r28, r155).
 */
function bodyAfterHeader(partPath) {
  const part = fs.readFileSync(partPath, "utf8");
  const marker = "\n */\n";
  const at = part.indexOf(marker);
  if (at < 0) throw new Error("header marker not found in " + partPath);
  const body = part.slice(at + marker.length);
  if (!body.endsWith("\n")) throw new Error("part must end with single newline: " + partPath);
  return body.slice(0, -1);
}

/**
 * Body of `classOpen` in the part (e.g. "class FooMethods {"), up to but not
 * including the class close that precedes `module.exports`; trailing newline
 * kept so the pin covers the zone's own terminator. Used by the mixin-split
 * guard (r150).
 */
function mixinZone(partPath, classOpen) {
  const t = fs.readFileSync(partPath, "utf8");
  const NL = t.includes("\r\n") ? "\r\n" : "\n";
  const open = classOpen + NL;
  const i = t.indexOf(open);
  if (i < 0) throw new Error("part: mixin class open not found");
  const j = t.indexOf(NL + "}" + NL + NL + "module.exports", i);
  if (j < 0) throw new Error("part: mixin class close not found");
  return t.slice(i + open.length, j + NL.length);
}

module.exports = { bodyAfterHeader, mixinZone };
