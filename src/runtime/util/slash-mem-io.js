"use strict";
// slash-mem-io.js — single owner for the /memory slash probe band's read-only IO.
// Extracted byte-identical from src/chatroom/relay-slash-topic-methods.js (debt
// 5.0, 2026-11-16): 5 scattered security/detect-non-literal-fs-filename warnings
// collapsed into this one owner. Same class as config-io.js / secgate-io.js /
// boundary-fs.js (same-day precedent #3304 / #3286): every path reaching these
// ops is produced by the band's own chain — getPath("memories"|"memoryContext"|
// "knowledge", dataDir) joined with fixed literals ("projects/WARRIOR_WAKEUP.md",
// "KNOWLEDGE.md") — never message text. The audit trail for the rule lives here
// (util owners are scope-off repo-side, same as src/runtime/util/*), not as
// inline eslint-disables. Ops stay byte-identical to the originals by design;
// nothing here writes.
const fs = require("node:fs");

/** fs.existsSync — byte-identical existence probe. */
const exists = (p) => fs.existsSync(p);

/** Math.round(statSync(p).size / 1024) — byte-identical size-in-KB probe. */
const sizeKB = (p) => Math.round(fs.statSync(p).size / 1024);

/**
 * Count .json/.md entries in `d` — byte-identical to the /memory file count
 * (callers keep their own degraded-mode catch).
 */
const countMemoryFiles = (d) => fs.readdirSync(d).filter((f) => f.endsWith(".json") || f.endsWith(".md")).length;

module.exports = { exists, sizeKB, countMemoryFiles };
