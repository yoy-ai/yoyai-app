#!/usr/bin/env node
/** probe: short-query retrieval on FactIndex after a retraction-shaped ingest */
const path = require("path");
const { FactIndex } = require(path.join(__dirname, "..", "src/memory-dci-pure/fact-extractor.js"));
function mkIndex() {
  const idx = Object.create(FactIndex.prototype);
  idx._facts = []; idx._byEntity = new Map(); idx._byCategory = new Map();
  idx._bySession = new Map(); idx._loaded = true; idx._idf = null;
  idx._log = { info(){}, warn(){}, error(){}, debug(){} };
  return idx;
}
const idx = mkIndex();
idx.addFacts("s1", [{ subject: "Boss", predicate: "car is", object: "Tesla", category: "personal", date: "2026-01-01" }], "2026-01-01");
idx.addFacts("s2", [{ subject: "Boss", predicate: "car is", object: "none", category: "personal", date: "2026-06-01" }], "2026-06-01");
for (const q of ["car", "Tesla", "Boss car", "car is", "what car does Boss drive"]) {
  const r = idx.search(q, 10);
  console.log(JSON.stringify({ q, n: r.length, objs: r.map(x => x.object), superseded: r.map(x => !!x.superseded) }));
}
// control: single-fact index, same short query
const idx2 = mkIndex();
idx2.addFacts("s1", [{ subject: "Boss", predicate: "car is", object: "Tesla", category: "personal", date: "2026-01-01" }], "2026-01-01");
console.log(JSON.stringify({ control_single: "car", n: idx2.search("car", 10).length }));
