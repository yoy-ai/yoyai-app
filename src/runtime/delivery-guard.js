"use strict";
/**
 * Shared delivery guard (2026-10-15)
 *
 * ROOT CAUSE it fixes: Office editors create a tiny lock file next to any open
 * document (`~$YourDoc.docx`). Our deliverable scanners/pushers only filtered by
 * file EXTENSION, so the lock file's ".docx" matched and it was pushed to the
 * chatroom as a 3rd "docx card" — which the user then reported as
 * "the third one cannot be opened".
 *
 * Also covers: macOS resource forks ("._foo"), editor backups ("foo~"), dotfiles,
 * partial downloads (".crdownload"), temp/swap files, and OS metadata.
 *
 * Single source of truth — every delivery path (D02 shell scan, workspace output
 * watcher, relay onFileSaved funnel, main.js watcher push) must use this.
 */
const TEMP_OR_LOCK_RE =
  /(^~\$|^\._|^\.~|^\.|~$|\.tmp$|\.part$|\.crdownload$|\.swp$|\.swo$|\.DS_Store$|\.pyc$|Thumbs\.db$|desktop\.ini$)/i;

// [P3-171 2026-11-01] INTERNAL ARTIFACT CLASSIFICATION — Boss report 22:45:
// agents' internal work products (test files, txt notes, mission journals,
// playbooks, state files) kept auto-posting into the chat/Telegram as file
// cards. A real product (WhatsApp/OpenAI) never spams users with its own
// internals. These patterns are UNAMBIGUOUSLY internal — a user deliverable
// never names this way.
const INTERNAL_DIR_SEGMENTS = new Set([
  "missions",
  "AME",
  "__pycache__",
  "node_modules",
  "coverage",
  ".nyc_output",
  "system",
  "backups",
  "failure-log",
]);
const INTERNAL_BASENAME_RE =
  /^(\.deploy-pending.*|mission\.json\..*|mission\.json|journal\.(md|jsonl|json)|findings\.md|playbook\.md|state\.json|.*\.log|.*\.test\.js|.*\.spec\.(js|ts)|test_.*|.*_test\..*|tmp.*|scratch.*|draft.*|.*\.pid|.*\.lock|package-lock\.json|.*\.tsbuildinfo)$/i;

/** True when a filename (or path) must NOT be delivered as a chatroom file card. */
function isTempOrLockName(name) {
  if (!name) return true;
  const base = String(name).split(/[\\/]/).pop() || "";
  return TEMP_OR_LOCK_RE.test(base);
}

/** [P3-171] True when a path is an INTERNAL work artifact — never a user deliverable. */
function isInternalArtifact(filePath) {
  if (!filePath) return true;
  const p = String(filePath).replace(/\\/g, "/");
  const segments = p.split("/").filter(Boolean);
  for (const seg of segments) {
    if (INTERNAL_DIR_SEGMENTS.has(seg)) return true;
  }
  const base = segments[segments.length - 1] || "";
  if (INTERNAL_BASENAME_RE.test(base)) return true;
  return false;
}

// [2026-12-16] SCRATCH TEXT DUMP CLASSIFICATION — Boss report 09:08:
// "internal txt files keep leaking into the chatroom".
// ROOT CAUSE: the chat-card whitelist in _notifyFileSaved includes "txt", and the
// denylists above only catch known-internal NAME shapes. A neutral scratch dump
// written into the projects workspace (src-tree.txt, leaklines.txt, rm-sec1.txt …)
// passed every filter and became a chat card.
// RULE: a .txt is a deliverable ONLY when it lands in a deliverables zone
// (workspace/output, Desktop, Downloads, Documents). Anywhere else it is scratch.
const DELIVERABLE_ZONE_RE = /(^|\/)(workspace\/output|Desktop|Downloads|Documents)(\/|$)/i;
function isScratchTextDump(filePath) {
  if (!filePath) return false;
  const p = String(filePath).replace(/\\/g, "/");
  if (!/\.txt$/i.test(p)) return false;
  return !DELIVERABLE_ZONE_RE.test(p);
}

module.exports = { isTempOrLockName, isInternalArtifact, isScratchTextDump };
