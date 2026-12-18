'use strict';
// SOLE OWNER of the u264 seam-guard tally harness (debt beat 2026-11-20).
// Was 4 byte-identical hand copies in r189/r190/r192/r193 (md5 6e4cbecd).
// Returns a FRESH tally per suite — guards must never share counters.
// Usage: const tally = require('./helpers/guard-tally');
//        const check = tally.check;   // call sites stay byte-identical
//        ... at the end: tally.pass / tally.fail / tally.report('rXXX label')
module.exports = function makeTally() {
  const t = { pass: 0, fail: 0 };
  t.check = function (id, desc, cond) {
    if (cond) { t.pass++; console.log('  PASS ' + id + ' ' + desc); }
    else { t.fail++; console.log('  FAIL ' + id + ' ' + desc); }
  };
  return t;
};
