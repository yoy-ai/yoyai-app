/**
 * relay-operational-methods.js
 * [V1 Cleanup - Final] All operational state routing removed.
 * Pure DCI uses its own fact system — this file kept as empty stub for backward compat.
 */
function applyOperationalMethods(proto) {
  proto._runOperationalRouting = async () => null;
}
module.exports = { applyOperationalMethods };
