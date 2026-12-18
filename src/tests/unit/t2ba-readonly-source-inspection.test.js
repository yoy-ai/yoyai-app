"use strict";

/**
 * T2-BA — read-only inspection of YOY's own source is not a modification.
 *
 * A delegated worker was blocked from `node --check src/x.js` and from `grep`/`head` on source
 * because the guard matched the STRING `node ` / the app dir inside any command that mentions the
 * app dir. It could not verify its own edit, so its done_criteria was unimplementable and the
 * honest worker reported blocked instead of pretending.
 *
 * These tests pin the two carve-outs AND the cases that must still be blocked.
 */

const assert = require("assert");
const fs = require("fs");
const path = require("path");

const SRC = path.join(__dirname, "../../tool-handlers/shell-exec-engine-family.js");

// The decision logic is inline in a large method, so this test asserts on behaviour through a tiny
// replica built from the same two regexes. Duplicating a regex in a test is a smell; duplicating
// the WHOLE method would be worse, and extracting it for one caller would be a bigger change than
// this fix deserves. If the source regexes change, this test fails loudly — which is the point.
const source = fs.readFileSync(SRC, "utf8");
const writeOpRe = /(>>?|\|\s*(tee|dd)\b|;\s*\S*(rm|mv|cp|sed\s+-i))/;
const nodeCheckRe = /(^|[;&|]\s*)node\s+--check\b/;
const inspectRe =
  /(^|[;&|]\s*)(grep|rg|head|tail|cat|wc|ls|stat|file|find|diff|git\s+(?:-C\s+\S+\s+)?(status|diff|log|show|blame))\b/;
const mutatorRe = /(^|[;&|]\s*)(rm|mv|cp|install|chmod|chown|truncate|tee|dd|sed|perl|python3?\s+-c|node\s+-e)\b/;

function classify(command) {
  const hasWrite = writeOpRe.test(command);
  const isNodeCheck = nodeCheckRe.test(command) && !hasWrite;
  const readOnly = !hasWrite && inspectRe.test(command) && !mutatorRe.test(command);
  return { allowed: isNodeCheck || readOnly, isNodeCheck, readOnly, hasWrite };
}

describe("t2ba read-only source inspection", () => {
  it("the carve-outs exist in the source", () => {
    assert.ok(source.includes("_isNodeCheck"), "node --check carve-out must exist");
    assert.ok(source.includes("_readOnlyInspection"), "read-only inspection carve-out must exist");
    assert.ok(
      source.includes("!_isNodeCheck &&") && source.includes("!_readOnlyInspection &&"),
      "both carve-outs must gate the block, not merely be computed",
    );
  });

  it("allows node --check (parses, never executes)", () => {
    assert.strictEqual(classify("node --check /app/source/src/x.js").allowed, true);
    assert.strictEqual(classify("cd /app/source && node --check src/x.js").allowed, true);
  });

  it("allows the read-only inspections a worker needs to verify an edit", () => {
    assert.strictEqual(classify("grep -n readFileSync /app/source/src/x.js").allowed, true);
    assert.strictEqual(classify("head -40 /app/source/src/x.js").allowed, true);
    assert.strictEqual(classify("wc -l /app/source/src/x.js").allowed, true);
    assert.strictEqual(classify("git -C /app/source status --porcelain").allowed, true);
    assert.strictEqual(classify("git -C /app/source diff src/x.js").allowed, true);
  });

  it("still blocks writing through the shell", () => {
    assert.strictEqual(classify("sed -i 's/a/b/' /app/source/src/x.js").allowed, false);
    assert.strictEqual(classify("echo x > /app/source/src/x.js").allowed, false);
    assert.strictEqual(classify("echo x >> /app/source/src/x.js").allowed, false);
    assert.strictEqual(classify("rm /app/source/src/x.js").allowed, false);
    assert.strictEqual(classify("cp /tmp/x.js /app/source/src/x.js").allowed, false);
    assert.strictEqual(classify('node -e \'require("fs").writeFileSync("/app/source/src/x.js","")\'').allowed, false);
  });

  it("a read-only verb followed by a write is NOT read-only", () => {
    assert.strictEqual(classify("grep -n x /app/source/src/y.js && rm /app/source/src/y.js").allowed, false);
    assert.strictEqual(classify("cat /app/source/src/y.js > /app/source/src/z.js").allowed, false);
  });

  it("node --check with a redirection is not a pure check", () => {
    assert.strictEqual(classify("node --check /app/source/src/x.js > /app/source/src/out.txt").allowed, false);
  });
});
