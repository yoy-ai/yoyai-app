"use strict";

// AME u268 seam-2 (f0710→f0715) — shared immutable constants for the semantic
// module family, lifted VERBATIM from src/memory-dci-pure/semantic.js module
// scope (single source of truth for host + semantic-core-methods.js +
// semantic-backfill-methods.js). Guard-pinned by r204; do not edit without re-pinning.

const TABLE_NAME = "dci_conversations";
const LESSON_TABLE_NAME = "dci_lessons"; // [P1-b] lessons vector index — semantic lesson recall
const EMBEDDING_DIM = 1024; // BGE-M3 native dimension (local only)
const EMBEDDING_MODEL = "bge-m3-local"; // Local model name (no API calls)

// ─── Bullet-proof config ──────────────────────────────────────────────
const MAX_CONCURRENT = 1; // Process ONE embedding at a time
const EMBED_DELAY_MS = 500; // 500ms between each API call
// [2026-11-04] 500 → 300. Measured: 500 queued items × a 1.3GB embedder child on a
// 16GB Mac drove swap to 3.4GB while 1,511 lessons sat unindexed anyway — a bigger
// queue only bought more pressure, not more throughput (MAX_CONCURRENT is 1).
const MAX_QUEUE_SIZE = 300; // Prevent memory exhaustion

const CIRCUIT_BREAKER_THRESHOLD = 5; // 5 consecutive failures → pause
const CIRCUIT_BREAKER_COOLDOWN_MS = 30000; // 30s cooldown after tripping

// [P1-7 2026-10-25] Lesson-backfill failure abort: a dead embedder used to spin
// the whole batch at full speed (delay ran only on success) — 1,000
// "child not running" ERROR lines in 4ms on Eric (2026-10-24 20:43), event-loop
// saturation, false fleet DOWN. 3 consecutive failures → defer the rest to the
// next scheduled run (missing stays non-zero, so it stays resumable).
const LESSON_BACKFILL_ABORT_STREAK = 3;

// ─── [2026-11-04] Lesson-backfill poison quarantine ────────────────────────
// An EMBEDDER-level failure (child dead) still aborts the run. An ITEM-level
// failure (this file will not embed) must NOT: three un-embeddable lessons used
// to freeze the whole queue forever (Brian: "0 indexed, 1511 still missing").
const LESSON_ITEM_MAX_STRIKES = 3;
const LESSON_ITEM_QUARANTINE_MS = 6 * 60 * 60 * 1000; // retry a poisoned key after 6h
const LESSON_QUARANTINE_FILE = "embed-quarantine.json";

// How long a backfill run waits for the ONNX child before giving up WITHOUT
// charging strikes (boot state, not file poison). Child needs ~1-3s.
const LESSON_EMBEDDER_WARMUP_MS = 30000;

// Classifies an embed failure: machine-level vs this-file-level.
const EMBEDDER_LEVEL_RE = /child|not running|sig ?trap|sig ?kill|crash|unavailable|spawn|eagain|emfile|timed? ?out/i;

module.exports = {
  TABLE_NAME,
  LESSON_TABLE_NAME,
  EMBEDDING_DIM,
  EMBEDDING_MODEL,
  MAX_CONCURRENT,
  EMBED_DELAY_MS,
  MAX_QUEUE_SIZE,
  CIRCUIT_BREAKER_THRESHOLD,
  CIRCUIT_BREAKER_COOLDOWN_MS,
  LESSON_BACKFILL_ABORT_STREAK,
  LESSON_ITEM_MAX_STRIKES,
  LESSON_ITEM_QUARANTINE_MS,
  LESSON_QUARANTINE_FILE,
  LESSON_EMBEDDER_WARMUP_MS,
  EMBEDDER_LEVEL_RE,
};
