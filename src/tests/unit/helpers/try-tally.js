"use strict";
// SOLE OWNER of the try/catch check harness (debt beat 2026-11-20).
// Was 3 byte-identical hand copies in r197-u265-imap-smtp-once-split,
// r198-u265-imap-smtp-once-verbatim, r200-u266-dci-migrate-part
// (proven identical before deletion: 241 bytes, sha256 74add697aaba x3).
//
// Each suite gets a FRESH tally — guards must never share counters.
//   const tally = require('./helpers/try-tally')();
//   const t = tally.t;              // call sites stay byte-identical
//   tally.report('r197', 5);        // log + fail-on-error + pass floor
//
// report() throws instead of calling vitest expect() so this owner stays
// framework-free (the same file is runnable standalone, as its header says).
// Failure semantics are unchanged: a non-zero fail count or a pass count that
// does not clear the suite's floor still fails the enclosing it() block.
module.exports = function makeTryTally() {
  const tally = { pass: 0, fail: 0, failures: [] };
  tally.t = function (name, fn) {
    try {
      fn();
      tally.pass++;
      console.log("  ok " + name);
    } catch (e) {
      tally.fail++;
      tally.failures.push(name + " :: " + e.message);
      console.log("  FAIL " + name + " :: " + e.message);
    }
  };
  tally.report = function (label, minPass) {
    console.log(label + ": " + tally.pass + " passed, " + tally.fail + " failed");
    if (tally.fail) throw new Error(label + " failing checks: " + tally.failures.join(" | "));
    if (!(tally.pass > minPass)) throw new Error(label + ": only " + tally.pass + " passed, floor is >" + minPass);
  };
  return tally;
};
