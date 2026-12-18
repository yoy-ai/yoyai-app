/** [W1110-A28] agent-handoff silent-overwrite pin.
 *
 *  Bug (pre-fix, reproduced 3/3): `_slugDate()` documented "Pid + ms suffix
 *  keeps uniqueness" but sliced the ISO stamp at 19 chars — exactly the seconds
 *  field — so the millisecond component never reached the filename. Two
 *  handoffs for the SAME recipient created inside one second produced an
 *  identical path and `fs.writeFileSync(file, fm, "utf-8")` (default flag "w")
 *  silently replaced the earlier one. Measured on main `ec5de5b92`: three
 *  createHandoff calls in one burst → ONE file on disk, bodies ["BODY-2"] —
 *  two handoffs (and their bodies) were lost with `{ok:true}` returned for all
 *  three, so no caller could ever notice.
 *
 *  These pins are red on that source and green after the fix.
 */
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert";
import { describe, it } from "vitest";

import handoff from "../../runtime/ame/agent-handoff";
import { mkTmpDir } from "../helpers/tmp-dir.js";

const tmpDir = (p) => mkTmpDir(p);

/** Run fn with Date.now pinned, so the timestamp is controllable. */
function withFrozenNow(ms, fn) {
  const real = Date.now;
  Date.now = () => ms;
  try {
    return fn();
  } finally {
    Date.now = real;
  }
}

describe("w1110-A28 agent-handoff slug uniqueness (silent overwrite)", () => {
  it("A28-1 keeps all 3 same-second handoffs for ONE recipient (was: 2 silently lost)", () => {
    const sk = tmpDir("ame-ah-a281-");
    const subjects = ["A original", "B correction", "C followup"];
    const results = subjects.map((subject, i) =>
      handoff.createHandoff(sk, { from: "fay", to: "grace", subject, body: `BODY-${i}` }),
    );

    assert.ok(
      results.every((r) => r.ok === true),
      "every createHandoff must report ok",
    );
    assert.equal(
      new Set(results.map((r) => r.file)).size,
      3,
      "three calls must produce three DISTINCT paths (pre-fix: 1 identical path)",
    );

    const pending = handoff.scanHandoffs(sk, "grace");
    assert.equal(pending.length, 3, "all three handoffs must still be pending");
    assert.deepEqual(
      pending.map((p) => p.body).sort(),
      ["BODY-0", "BODY-1", "BODY-2"],
      "no handoff body may be overwritten",
    );
    assert.deepEqual(pending.map((p) => p.subject).sort(), [...subjects].sort());
  });

  it("A28-2 filename carries the milliseconds the docblock promised", () => {
    const sk = tmpDir("ame-ah-a282-");
    const r = withFrozenNow(Date.UTC(2026, 10, 9, 15, 46, 55, 794), () =>
      handoff.createHandoff(sk, { from: "fay", to: "grace", subject: "stamp", body: "x" }),
    );
    const base = path.basename(r.file);
    // YYYY-MM-DDTHH-mm-ss-mmm-<pid>-<from>-to-<to>.md
    const m = base.match(/^(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2})-(\d{3})-(\d+)-fay-to-grace\.md$/);
    assert.ok(m, `filename must keep the ms segment, got: ${base}`);
    assert.equal(m[2], "794", "the millisecond component must survive into the slug");
  });

  it("A28-3 same-millisecond burst is disambiguated by a counter, never overwritten", () => {
    const sk = tmpDir("ame-ah-a283-");
    const fixed = Date.UTC(2026, 10, 9, 1, 2, 3, 456);
    const results = withFrozenNow(fixed, () =>
      ["first", "second", "third"].map((subject) =>
        handoff.createHandoff(sk, { from: "fay", to: "grace", subject, body: subject }),
      ),
    );
    assert.equal(new Set(results.map((r) => r.file)).size, 3, "frozen clock must still yield 3 paths");
    assert.ok(
      results.slice(1).some((r) => /-2\.md$|-3\.md$/.test(r.file)),
      "collisions must be resolved with a numeric suffix",
    );
    assert.equal(handoff.scanHandoffs(sk, "grace").length, 3, "all three must be readable back as pending");
  });

  it("A28-4 regression guard: creation uses exclusive create, not a plain overwrite", () => {
    const src = fs.readFileSync(path.join(__dirname, "..", "..", "runtime", "ame", "agent-handoff.js"), "utf-8");
    assert.ok(
      /flag:\s*"wx"/.test(src),
      'createHandoff must write with flag "wx" (exclusive) so an existing handoff throws EEXIST',
    );
    assert.ok(
      !/writeFileSync\(\s*file\s*,\s*fm\s*,\s*"utf-8"\s*\)/.test(src),
      'the old silent-overwrite call writeFileSync(file, fm, "utf-8") must not come back',
    );
    assert.ok(
      !/iso\.slice\(0,\s*19\)/.test(src),
      "the 19-char slice is what dropped the milliseconds — it must not come back",
    );
  });

  it("A28-5 unchanged contract: missing required fields still return {ok:false}", () => {
    const sk = tmpDir("ame-ah-a285-");
    assert.deepEqual(handoff.createHandoff(sk, { from: "fay", to: "grace" }), {
      ok: false,
      file: null,
    });
    assert.deepEqual(handoff.createHandoff("", { from: "fay", to: "grace", subject: "s" }), {
      ok: false,
      file: null,
    });
  });
});
