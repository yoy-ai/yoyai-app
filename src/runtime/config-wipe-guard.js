"use strict";
/**
 * Section-wipe guard (extracted 2026-11-22 so it can be tested without booting
 * the whole config store).
 *
 * WHY: `saveConfig` used to preserve a critical section only when the incoming
 * payload OMITTED it (undefined/null). A payload that carried an EMPTY value
 * (`apiKeys: {}`) sailed straight through and was written to disk — which is how
 * Ivan, Jason and May lost every API key on 2026-11-22 05:32-05:50 local. Their
 * chat then died with the user-facing copy
 * "Sorry, something went wrong. Technical details: allKeys.map is not a function"
 * (an empty object is not iterable). Ivan's config shrank 7168 B -> 1316 B with
 * `apiKeys: {}` and no `models`/`settings` sections at all.
 *
 * RULE LOCKED HERE:
 *   - incoming omits a critical section  -> keep the on-disk section
 *   - incoming EMPTIES a non-empty section -> keep the on-disk section
 *   - a caller that really wants to clear a section must say so explicitly via
 *     config._explicitClear = ["apiKeys"] (nothing in the UI does this today, so
 *     the safe path is the default)
 */

// [2026-11-23 18:28 Boss: "why do all agents have tool issues"] The list was the DEFECT. With only four protected
// sections, a partial saveConfig (a settings panel writing {routing}, a skill toggle writing {skills}) silently deleted
// `security` and `approvedTools` from disk - shell/fileAccess fell back to undefined and every agent that saved once
// became tool-crippled (David 12053B -> 2454B, Fay -> 3158B; both reported "no shell_exec / no file access").
// The rule now covers EVERY section: anything present on disk survives unless the caller clears it explicitly.
const CRITICAL_SECTIONS = ["apiKeys", "personality", "routing", "ui"]; // kept for back-compat callers/tests
const MIN_PROTECTED = new Set(CRITICAL_SECTIONS);

function isEmptyCollection(value) {
  if (Array.isArray(value)) return value.length === 0;
  if (value && typeof value === "object") return Object.keys(value).length === 0;
  return false;
}

/**
 * @param {object} incoming config about to be written (mutated in place)
 * @param {object} disk     config currently on disk
 * @param {{sections?: string[], allowClear?: string[]}} [opts]
 * @returns {{preserved: string[]}}
 */
function applySectionWipeGuard(incoming, disk, opts = {}) {
  const preserved = [];
  if (!incoming || typeof incoming !== "object") return { preserved };
  if (!disk || typeof disk !== "object") return { preserved };
  // default: union of the historical critical list and every key that exists on disk
  const sections =
    Array.isArray(opts.sections) && opts.sections.length
      ? opts.sections
      : Array.from(new Set([...MIN_PROTECTED, ...Object.keys(disk)]));
  const allowClear = Array.isArray(opts.allowClear) ? opts.allowClear : [];
  for (const section of sections) {
    const previous = disk[section];
    if (previous === undefined || previous === null) continue;
    const next = incoming[section];
    const omitted = next === undefined || next === null;
    const emptied = isEmptyCollection(next) && !isEmptyCollection(previous);
    if ((omitted || emptied) && !allowClear.includes(section)) {
      incoming[section] = previous;
      preserved.push(section);
    }
  }
  return { preserved };
}

module.exports = { applySectionWipeGuard, isEmptyCollection, CRITICAL_SECTIONS };
