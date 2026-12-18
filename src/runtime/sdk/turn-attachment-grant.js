/**
 * turn-attachment-grant — a file the user ATTACHED to this turn is readable for this turn.
 *
 * FOUND BY A KEYED E2E RUN (Charles, 2026-12-07, UAT inst-charles-e2e @ main 7a7e526e8):
 *   With a real key and 'Access My Files' OFF (the default), 7 of 10 attached files came back
 *   "CANNOT-READ — arrived without its content inline, and it isn't in YOY's own storage".
 *   Log: `[block-run] read_file ✗ 3ms`. attachment-content.js had just told the model
 *   "use read_file / list_directory on the paths above to read any file on disk" — and
 *   read_file refused the path in three milliseconds. The product contradicted itself.
 *
 * THE RULE: handing a file to the assistant IS the consent to read THAT file. The global
 * 'Access My Files' toggle keeps its meaning (reach anything on the computer); this grant is
 * narrower — the exact resolved paths of this turn's attachments, nothing else:
 *   - a sibling file in the same folder is NOT granted
 *   - a path that merely starts with an attached path is NOT granted (exact match, resolved)
 *   - the grant is replaced on every turn: a turn without attachments grants nothing
 *   - it is read-only: write/edit tools never consult it
 *   - one debug line per grant, so the trail shows what was opened and why
 *
 * No module-level mutable state. Deps: path only.
 */
"use strict";

const path = require("path");

/** Absolute, resolved paths a user handed over this turn (files, plus a folder manifest's root). */
function collectAttachmentPaths(attachments) {
  const out = [];
  for (const att of Array.isArray(attachments) ? attachments : []) {
    if (!att || typeof att !== "object") continue;
    const raw = att.type === "folder-manifest" ? att.inputDir || att.path || "" : att.localPath || att.originalPath || att.path || "";
    if (typeof raw !== "string" || !raw.trim()) continue;
    let p = raw.trim();
    if (p === "~" || p.startsWith("~/")) p = path.join(process.env.HOME || "", p.slice(1));
    try {
      out.push(path.resolve(p));
    } catch (e) {
      // an unresolvable path grants nothing — never widen the boundary on a malformed string,
      // and never silently: the census counts a comment-only catch as debt.
      console.debug("[turn-grant] skipped an unresolvable attachment path: " + ((e && e.message) || e));
    }
  }
  return out;
}

/** Register this turn's attachment paths on the executor. Returns the paths granted. */
function grantTurnAttachmentPaths(agent, attachments) {
  const ex = agent && agent.toolExecutor;
  if (!ex || typeof ex.grantTurnPaths !== "function") return [];
  const paths = collectAttachmentPaths(attachments);
  ex.grantTurnPaths(paths);
  return paths;
}

module.exports = { collectAttachmentPaths, grantTurnAttachmentPaths };
