/**
 * W1109 pin test — semantic-tools silent-catch sweep (10 sites -> 0 unacknowledged)
 * Census logic is NOT re-implemented here. helpers/silent-catch-ast.js is the single
 * owner of the AST walk AND of the audit vocabulary: HANDLER_MEMBERS/HANDLER_CALLEES/
 * SENTINEL_RE are derived from scripts/audit-silent-catch.cjs, never re-typed.
 * Census contract: file findings = 0 (was 10 EMPTY).
 */
const path = require("path");
const { unhandledCatches } = require("./helpers/silent-catch-ast");

const FILE = path.join(__dirname, "..", "..", "runtime", "sdk", "semantic-tools.js");
const { src, unhandled } = unhandledCatches(FILE);

test("semantic-tools.js: zero unacknowledged catch sites (census pin, single owner)", () => {
  expect(unhandled).toHaveLength(0);
});

test("degradation trails: 3 warn sites anchored (2 memory read + 1 urgency embedding)", () => {
  expect(src).toContain("[SEM-TOOLS] skip corrupted memory file:");
  expect(src).toContain("[SEM-TOOLS] memory dir not readable:");
  expect(src).toContain("[SEM-TOOLS] urgency embedding failed — keyword-only scoring:");
});

// Site ids are NAMED, never counted. The red-on-main this replaces was a silent
// numeric drift: #3450 (b61cba3ec) consolidated find_duplicates/kb + cluster/kb into
// the single `${toolName}/kb` owner in _collectScopeItems() but left the pin at 7,
// so the guard stayed red while the production code was correct. Naming the sites
// forces any future consolidation to be a deliberate, reviewable edit — a bare count
// can drift again without anyone noticing.
const OPTIONAL_SITES = [
  "`${toolName}/kb`", // single owner: covers semantic_find_duplicates + semantic_cluster
  '"semantic_recall/search"',
  '"semantic_recall/kb"',
  '"semantic_recall/domain-facts"',
  '"semantic_find_files/kb"',
  '"semantic_find_files/search"',
];

// Marker vocabulary in ONE place (header contract: never re-typed per assertion).
const MARKER_RE = /optional source — /g;

test("optional-source sentinels: every fallback-probe site named + acknowledged", () => {
  for (const site of OPTIONAL_SITES) {
    expect(src).toContain(`_optionalSourceTrail(${site}, e)`);
  }
  // No markerless trail site, and no orphan marker.
  expect((src.match(MARKER_RE) || []).length).toBe(OPTIONAL_SITES.length);
});
