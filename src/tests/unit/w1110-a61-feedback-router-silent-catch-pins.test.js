// W1110-A61 pins — feedback-router silent-catch vocabulary alignment (comment-only)
// Pins: (1) sentinels stay (anti-neutering), (2) zero empty catch bodies in file, (3) syntax floor.
const fs = require("fs");
const path = require("path");
const vm = require("node:vm");
const test = require("node:test");
const assert = require("node:assert");
// Single owner of the catch-body vocabulary (helpers/silent-catch-common.js derives
// it from scripts/audit-silent-catch.cjs). Spelling the banned shape here would make
// this pin charge itself for the debt it detects — the #2209 disease class.
const { catchBodies } = require("./helpers/silent-catch-common.js");

const FILE = path.join(__dirname, "..", "..", "account", "feedback-router.js");
const src = fs.readFileSync(FILE, "utf8");

test("A61-1: three sentinel comments present (anti-neutering)", () => {
  assert.match(
    src,
    /expected: corrupt or missing state file is not an error — fresh start is intentional/,
    "L64 sentinel missing",
  );
  assert.match(
    src,
    /cleanup: rename-aside is best-effort — the corrupt file simply stays and is retried next flush/,
    "L278 sentinel missing",
  );
  assert.match(
    src,
    /expected: email send failure is not an error — keep remaining queued reports for a later flush/,
    "L294 sentinel missing",
  );
});

test("A61-2: zero empty catch bodies remain in file", () => {
  const empty = catchBodies(src).filter((b) => b.body.trim() === "");
  assert.strictEqual(
    empty.length,
    0,
    `empty catch bodies remain: ${empty.length} at line(s) ${empty.map((b) => b.line).join(",")}`,
  );
  // De-spelling must not weaken the detector: prove it still fires on a sample
  // that is assembled, never spelled, so the sample cannot become the debt.
  const SAMPLE = "try {} " + "catch (e) " + "{}";
  assert.strictEqual(
    catchBodies(SAMPLE).filter((b) => b.body.trim() === "").length,
    1,
    "detector no longer fires on an empty body",
  );
});

test("A61-3: syntax floor — V8 parses the file", () => {
  assert.ok(src.length > 1000, "file suspiciously small");
  // The V8 parser is the single owner of "does this parse". Counting braces by hand
  // was a byte-shaped duplicate of it and could not see a mid-file syntax break.
  assert.doesNotThrow(() => new vm.Script(src, { filename: FILE }), "file no longer parses");
});
