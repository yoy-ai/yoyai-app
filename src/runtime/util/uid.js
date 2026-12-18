"use strict";
/**
 * uid.js — SINGLE OWNER for the scheduler run-id shape.
 *
 * monitor-loop.js:13 and schedule-api-family.js:35 held byte-identical copies.
 * The copy's own comment justified itself by citing "index.js L20"; that line
 * does not exist (verified 2026-11-16), so two live copies of a
 * collision-safety-critical id generator were unowned and free to drift.
 *
 * task-queue.js:9 keeps its no-dash/short-suffix variant on purpose: it is a
 * different id shape and routing it here would change persisted task ids.
 */
function newRunId() {
  return Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10);
}

module.exports = { newRunId };
