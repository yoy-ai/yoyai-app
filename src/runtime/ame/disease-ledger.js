/**
 * [AME v2 Wave 2.3] Disease Ledger — the known-defect index.
 *
 * "有 tick 用 400+ actions 淨係證明『呢啲全部已經 log 咗』" (Ivan P6).
 * Improvement steps become TABLE LOOKUPS against this ledger, never
 * re-archaeology. Keyed by file:line, three statuses:
 *   open        — disease confirmed on main, no cure anywhere
 *   cured-lane  — cure exists on an AME lane (awaiting port)
 *   rowed       — cure rowed for porting / already on main
 */

const fs = require("fs");
const path = require("path");

const { withRmwLockSync } = require("../util/rmw-lock");
const { writeFileAtomicSync } = require("../util/atomic-write");

const FILE = "disease-ledger.json";
const STATUSES = new Set(["open", "cured-lane", "rowed"]);

function _load(ledgerPath) {
  try {
    const raw = JSON.parse(fs.readFileSync(ledgerPath, "utf-8"));
    return raw && typeof raw === "object" && raw.entries && typeof raw.entries === "object" ? raw : { entries: {} };
  } catch {
    return { entries: {} };
  }
}

function _save(ledgerPath, data) {
  fs.mkdirSync(path.dirname(ledgerPath), { recursive: true });
  // [C-Eric H2 fix 2026-11-01] a fixed ".tmp" name let two concurrent writers
  // (two ticks on the same mission dir) collide on one scratch file. Now routed
  // through the shared atomic-write owner: temp is pid+ts+random (unique per
  // writer) and the owner reaps its own residue when a write dies.
  writeFileAtomicSync(ledgerPath, JSON.stringify(data, null, 2), "utf-8");
}

/**
 * Upsert a disease entry.
 * @param {string} missionsDir
 * @param {object} e {key: "src/file.js:123", status, ref?, note?}
 * @returns {{ok: boolean, entry: object|null, created: boolean}}
 */
function upsert(missionsDir, e = {}) {
  if (!missionsDir || !e.key || !STATUSES.has(e.status)) return { ok: false, entry: null, created: false };
  const ledgerPath = path.join(missionsDir, FILE);

  // [W1110-A29 2026-11-10] Lost-update fix (C774 family). The old body was
  // _load() → mutate → _save(): the H2 pid-suffixed scratch made each write
  // atomic (no torn file), but the read→mutate→write WINDOW stayed
  // unserialised, so two concurrent ticks both read the same base document and
  // the last writer's rename dropped the other tick's confirmed disease —
  // silently, which is exactly what this ledger exists to prevent. The read
  // now happens INSIDE withRmwLockSync (cross-process lockfile CAS beside the
  // ledger), so the second writer re-reads the first writer's result.
  let outcome = { ok: false, entry: null, created: false };
  withRmwLockSync(ledgerPath, () => {
    const data = _load(ledgerPath); // fresh authoritative read, under the lock
    const prev = data.entries[e.key] || null;
    const entry = {
      status: e.status,
      ref: e.ref || (prev && prev.ref) || null,
      note: e.note || (prev && prev.note) || "",
      firstSeen: (prev && prev.firstSeen) || new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    data.entries[e.key] = entry;
    try {
      _save(ledgerPath, data);
    } catch {
      outcome = { ok: false, entry: prev, created: false };
      return;
    }
    outcome = { ok: true, entry, created: !prev };
  });
  return outcome;
}

/** All entries with a given status (or all). */
function query(missionsDir, status = null) {
  const data = _load(path.join(missionsDir || "", FILE));
  const out = [];
  for (const [key, v] of Object.entries(data.entries)) {
    if (!status || v.status === status) out.push({ key, ...v });
  }
  out.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
  return out;
}

/** Is this exact file:line a KNOWN disease? (the improvement-step table lookup) */
function isKnown(missionsDir, key) {
  const data = _load(path.join(missionsDir || "", FILE));
  return Object.prototype.hasOwnProperty.call(data.entries, key);
}

function counts(missionsDir) {
  const all = query(missionsDir);
  const c = { open: 0, "cured-lane": 0, rowed: 0, total: all.length };
  for (const e of all) c[e.status] = (c[e.status] || 0) + 1;
  return c;
}

module.exports = { upsert, query, isKnown, counts, DISEASE_FILE: FILE };
