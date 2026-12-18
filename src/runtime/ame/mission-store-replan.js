// mission-store-replan.js — [u271] replan/journal family lifted byte-verbatim
// from mission-store.js zone L755-L826 (original zone sha1 61dbd60820c9ae40b3553bdc2071cff25776c881;
// transform = dedent 2 spaces + "function " prefix on the two method heads).
// Do not hand-edit: regenerate via surgery-u271-seam1.cjs if the source zone changes.

const fs = require("fs");

/**
 * Apply a new plan version. `mutator` receives a draft copy of units and
 * returns the new units array. Records rationale + diff to the journal.
 */
function applyReplan(mutator, rationale = "") {
  const d = this._ensureLoaded();
  const before = d.units.map((u) => u.id);
  const next = mutator(d.units.map((u) => ({ ...u })));
  if (!Array.isArray(next)) throw new Error("applyReplan: mutator must return an array of units");
  // [AME-FIX] Re-stamp updatedAt only for units that are new or whose content actually
  // changed. Blanket re-stamping reset the audit timestamp of untouched units on every
  // replan, destroying per-unit history and the staleness signal.
  const _prevById = new Map(d.units.map((u) => [u.id, u]));
  const _stamp = this._now();
  d.units = next.map((u, i) => {
    const n = this._normUnit(u, i);
    const prev = _prevById.get(n.id);
    const _fp = (x) => JSON.stringify({ t: x.title, s: x.status, d: x.dependsOn, r: x.result, b: x.blockers, k: x.semanticKey });
    if (!prev || _fp(prev) !== _fp(n)) n.updatedAt = _stamp;
    return n;
  });
  d.planVersion += 1;
  this._persist();
  this._appendJournal({
    type: "replan",
    version: d.planVersion,
    rationale,
    before,
    after: d.units.map((u) => u.id),
  });
  return d;
}

/** Read the full journal (auditable mission history).
 *
 * W57 — per-line tolerance. A journal is appended line-by-line, so a process
 * kill mid-write (or a partial fsync) leaves ONE torn line. The previous
 * implementation ran `.map(JSON.parse)` inside a single try/catch: one torn
 * line threw, the catch returned [], and the ENTIRE audit trail silently
 * disappeared — a crashed mission looked like it had never run at all.
 * Now: only the corrupt line is skipped, and the count is surfaced instead
 * of swallowed, so "history is incomplete" is observable rather than a lie.
 */
function readJournal() {
  let raw;
  try {
    raw = fs.readFileSync(this.journalPath, "utf-8");
  } catch {
    return []; // no journal yet — normal for a fresh mission
  }
  const entries = [];
  let corrupted = 0;
  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const entry = JSON.parse(trimmed);
      if (entry && typeof entry === "object") entries.push(entry);
      else corrupted += 1;
    } catch {
      corrupted += 1;
    }
  }
  this.lastJournalCorruption = corrupted;
  if (corrupted > 0) {
    console.warn(
      `[mission-store:${this.id}] readJournal: skipped ${corrupted} corrupt line(s); ` +
        `${entries.length} valid entr(y/ies) recovered`,
    );
  }
  return entries;
}

module.exports = { applyReplan, readJournal };
