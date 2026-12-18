/**
 * turn-recall-stash.js — single owner of the per-turn recall handoff.
 *
 * PROBLEM (measured on main 2026-11-29 13:51): one agent turn issued TWO full
 * memory searches for the SAME query text —
 *   echo1  runMemoryRecall → searchMemories(text, {limit: adaptive 4/8/12})
 *   echo2  getDciMemoryMsg → getMemoryMessageForQuery(text, 15)
 * Both funnel into DCITools.search → executeTool("memory_search"), which runs the
 * grep + semantic + facts lanes. David measured 1.8 s + 1.0 s inside ONE turn:
 * no LLM cost, pure duplicated latency/CPU.
 *
 * FIX CONTRACT (kept here so both sides agree on ONE budget and ONE lifetime):
 *   • The recall pass — the FIRST of the two to run — searches ONCE at the
 *     DEEPER of the two budgets: max(recallLimit, DCI_INJECT_LIMIT) = 15.
 *   • It stashes that already-formatted search string here.
 *   • The DCI inject path TAKES the stash instead of searching again.
 *
 * HONESTY RULES (why the take() checks are strict):
 *   - query must match byte-for-byte (a different question is a different search)
 *   - depth must match EXACTLY (a deeper copy must never be silently injected:
 *     the inject path's 15-item budget is a hard contract, not a floor)
 *   - the entry expires (STASH_TTL_MS) so a stale turn can never be reused
 *   - take() is single-use: one search answers exactly one inject
 * When any rule fails the caller falls back to its own search — i.e. the pre-fix
 * behaviour — so the worst case is the old cost, never a wrong answer.
 */
"use strict";

// The DCI inject budget (memory_search depth for the injected memory message).
// Declared once: dci-memory-inject.js and working-memory.js both import it, so
// the two budgets can never drift apart silently again.
const DCI_INJECT_LIMIT = 15;

// One turn is seconds, not minutes: the recall arm and the inject arm sit in the
// same _runInner call. Anything older than this is a different turn's result.
const STASH_TTL_MS = Math.max(0, Number(process.env.YOY_RECALL_STASH_TTL_MS) || 8000);

/**
 * Stash the formatted search result for a turn.
 *
 * Deliberately no try/catch: this is three property writes. If the host object is
 * frozen the throw belongs to the caller's existing, logged error boundary
 * (searchMemories) rather than being swallowed here into a silent no-op.
 */
function stashRecall(ms, query, raw, depth) {
  if (!ms || typeof raw !== "string" || !raw) return; // nothing worth handing on
  ms._turnRecallStash = { query, raw, depth, at: Date.now() };
}

/**
 * Take the stash for (query, limit). Returns the formatted string or null.
 * Single-use: a successful take clears the entry so no later call can reuse it.
 * Same no-catch contract as stashRecall — three reads and one write.
 */
function takeRecall(ms, query, limit) {
  const s = ms && ms._turnRecallStash;
  if (!s) return null;
  if (s.query !== query) return null; // a different question is a different search
  if (s.depth !== limit) return null; // never inject a deeper copy than the contract
  if (!(Date.now() - s.at <= STASH_TTL_MS)) {
    ms._turnRecallStash = null; // expired: drop it, never resurrect a stale turn
    return null;
  }
  ms._turnRecallStash = null;
  return typeof s.raw === "string" && s.raw ? s.raw : null;
}

module.exports = { DCI_INJECT_LIMIT, STASH_TTL_MS, stashRecall, takeRecall };
