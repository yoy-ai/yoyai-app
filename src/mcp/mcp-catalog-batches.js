// MCP Catalog - historical batch additions (extracted from mcp-catalog.js, AME Cycle 23).
// 100% pure data: verified batch sweeps 2026-09-09..2026-09-12. Zero logic, zero requires.
// Order-preserving contract: mcp-catalog.js spreads MCP_CATALOG_BATCHES after its core
// categories - identical entry order to the pre-split single array. Guard: r29.
// u289 [AME]: pure-data zones now live in two byte-verbatim parts; this file is the
// order-preserving aggregator (zero logic, no reordering). Guard: r198.
const MCP_CATALOG_BATCHES_P1 = require("./mcp-catalog-batches-p1");
const MCP_CATALOG_BATCHES_P2 = require("./mcp-catalog-batches-p2");
const MCP_CATALOG_BATCHES = [...MCP_CATALOG_BATCHES_P1, ...MCP_CATALOG_BATCHES_P2];

module.exports = { MCP_CATALOG_BATCHES };
