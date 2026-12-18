/**
 * verdict-extract.js — SINGLE OWNER of the verdictOf() extraction used by the
 * chat-link deploy-verdict suites (w183/w185/w186).
 *
 * Pull the REAL verdictOf() out of scripts/chat-link-rig/deploy.js and hand
 * back a factory that closes over a supplied `report`. No mocks, no copies of
 * the logic under test — the truth tables exercise the shipped bytes.
 *
 * Folded 2026-11-20 debt beat (queue row ::563): the three suites carried
 * byte-identical hand copies of this function (copy-paste-drift family,
 * dup_name 1.8); bodies were verbatim before the fold.
 */
function extractVerdictOf(source) {
  const start = source.indexOf("function verdictOf(");
  if (start === -1) throw new Error("verdictOf not found");
  const end = source.indexOf("\nfunction ", start + 1);
  if (end === -1) throw new Error("end of verdictOf not found");
  const body = source.slice(start, end);
  // eslint-disable-next-line no-new-func
  return new Function("report", body + "\n return verdictOf;");
}

module.exports = { extractVerdictOf };
