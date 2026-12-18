/**
 * w199-live-blob-lineage.test.js — W199
 *
 * The gate that turns W198's hand-run "is this live blob in git at all?" into
 * something that runs on every deploy. These tests pin the parts that must not
 * drift:
 *   1. the git blob id recipe (sha1("blob <len>\0" + bytes), length in BYTES)
 *   2. the three per-asset statuses and the worst-wins reduction
 *   3. controls and method disagreement can only ever produce UNMEASURABLE,
 *      never a pass — a gate that cannot fail is not a gate
 */
import { describe, it, expect } from "vitest";
import path from "path";
import { createRequire } from "module";

const require = createRequire(import.meta.url);
const rig = require(path.resolve(process.cwd(), "scripts/chat-link-rig/live-blob-lineage.js"));

const { gitBlobSha, classifyAsset, worseOf, verdictForWorst, exitFor, evaluateLineage } = rig;

const OK_CONTROL = { positiveOk: true, negativeOk: true };
const A = (name, found, reachable) => ({ name, found, reachable });

describe("W199 git blob id recipe", () => {
  it("T1: empty blob is e69de29bb2d1d6434b8b29ae775ad8c2e48c5391", () => {
    expect(gitBlobSha(Buffer.alloc(0))).toBe("e69de29bb2d1d6434b8b29ae775ad8c2e48c5391");
  });

  it('T2: "hello\\n" is ce013625030ba8dba906f756967f9e9ca394464a (git hash-object value)', () => {
    expect(gitBlobSha(Buffer.from("hello\n"))).toBe("ce013625030ba8dba906f756967f9e9ca394464a");
  });

  it("T3: length header counts BYTES, not characters (multibyte content)", () => {
    const s = "é"; // 2 bytes in UTF-8
    const buf = Buffer.from(s, "utf8");
    expect(buf.length).toBe(2);
    // same bytes, reached via a string and via a Buffer, must agree
    expect(gitBlobSha(s)).toBe(gitBlobSha(buf));
    expect(gitBlobSha(s)).not.toBe(gitBlobSha(Buffer.from("\u00e9".normalize("NFD"), "utf8").slice(0, 1)));
  });

  it("T4: a one-byte change changes the id (no accidental truncation)", () => {
    expect(gitBlobSha(Buffer.from("abc"))).not.toBe(gitBlobSha(Buffer.from("abd")));
  });
});

describe("W199 per-asset classification", () => {
  it("T5: found + reachable => COMMITTED", () => {
    expect(classifyAsset(A("sw.js", true, true))).toBe("COMMITTED");
  });

  it("T6: found but unreachable => UNCOMMITTED_UPLOAD (dangling blob)", () => {
    expect(classifyAsset(A("sw.js", true, false))).toBe("UNCOMMITTED_UPLOAD");
  });

  it("T7: not found => OUT_OF_BAND", () => {
    expect(classifyAsset(A("sw.js", false, false))).toBe("OUT_OF_BAND");
  });

  it("T8: unreachable is meaningless when not found (OUT_OF_BAND wins)", () => {
    expect(classifyAsset(A("sw.js", false, true))).toBe("OUT_OF_BAND");
  });

  it("T9: severity order is total and worst-wins", () => {
    expect(worseOf("COMMITTED", "COMMITTED")).toBe("COMMITTED");
    expect(worseOf("COMMITTED", "UNCOMMITTED_UPLOAD")).toBe("UNCOMMITTED_UPLOAD");
    expect(worseOf("UNCOMMITTED_UPLOAD", "OUT_OF_BAND")).toBe("OUT_OF_BAND");
    expect(worseOf("OUT_OF_BAND", "COMMITTED")).toBe("OUT_OF_BAND");
  });
});

describe("W199 verdict reduction", () => {
  it("T10: all assets committed => LINEAGE_COMMITTED exit 0", () => {
    const r = evaluateLineage({
      assets: [A("sw.js", true, true), A("chat.js", true, true), A("strings.js", true, true)],
      control: OK_CONTROL,
    });
    expect(r.verdict).toBe("LINEAGE_COMMITTED");
    expect(r.exitCode).toBe(0);
  });

  it("T11: one OUT_OF_BAND beats two COMMITTED => OUT_OF_BAND exit 1", () => {
    const r = evaluateLineage({
      assets: [A("sw.js", true, true), A("chat.js", false, false), A("strings.js", true, true)],
      control: OK_CONTROL,
    });
    expect(r.verdict).toBe("OUT_OF_BAND");
    expect(r.exitCode).toBe(1);
  });

  it("T12: dangling blob => UNCOMMITTED_UPLOAD exit 1", () => {
    const r = evaluateLineage({
      assets: [A("sw.js", true, false), A("chat.js", true, true)],
      control: OK_CONTROL,
    });
    expect(r.verdict).toBe("UNCOMMITTED_UPLOAD");
    expect(r.exitCode).toBe(1);
  });

  it("T13: OUT_OF_BAND outranks UNCOMMITTED_UPLOAD", () => {
    const r = evaluateLineage({
      assets: [A("sw.js", true, false), A("chat.js", false, false)],
      control: OK_CONTROL,
    });
    expect(r.verdict).toBe("OUT_OF_BAND");
  });
});

describe("W199 cannot-measure is never a pass", () => {
  it("T14: all assets committed BUT positive control failed => UNMEASURABLE exit 2", () => {
    const r = evaluateLineage({
      assets: [A("sw.js", true, true)],
      control: { positiveOk: false, negativeOk: true },
    });
    expect(r.verdict).toBe("UNMEASURABLE");
    expect(r.exitCode).toBe(2);
  });

  it("T15: all assets committed BUT negative control failed => UNMEASURABLE exit 2", () => {
    const r = evaluateLineage({
      assets: [A("sw.js", true, true)],
      control: { positiveOk: true, negativeOk: false },
    });
    expect(r.verdict).toBe("UNMEASURABLE");
    expect(r.exitCode).toBe(2);
  });

  it("T16: missing control object entirely => UNMEASURABLE", () => {
    const r = evaluateLineage({
      assets: [A("sw.js", true, true)],
      control: null,
    });
    expect(r.verdict).toBe("UNMEASURABLE");
    expect(r.exitCode).toBe(2);
  });

  it("T17: sha1 method disagreement => UNMEASURABLE even though nothing is found to be dirty", () => {
    const r = evaluateLineage({
      assets: [A("sw.js", true, true)],
      control: OK_CONTROL,
      methodAgrees: false,
    });
    expect(r.verdict).toBe("UNMEASURABLE");
    expect(r.exitCode).toBe(2);
  });

  it("T18: a required asset that could not be read => UNMEASURABLE, not OUT_OF_BAND", () => {
    const r = evaluateLineage({
      assets: [A("sw.js", true, true)],
      control: OK_CONTROL,
      missing: ["chat.js"],
    });
    expect(r.verdict).toBe("UNMEASURABLE");
    expect(r.unmeasurable.join(" ")).toContain("chat.js");
  });

  it("T19: zero assets measured => UNMEASURABLE", () => {
    const r = evaluateLineage({ assets: [], control: OK_CONTROL });
    expect(r.verdict).toBe("UNMEASURABLE");
  });
});

describe("W199 measured evidence survives the reduction", () => {
  it("T23: bytes/sha256/blob are carried into the report rows (the blob id IS the evidence)", () => {
    const r = evaluateLineage({
      assets: [
        {
          name: "sw.js",
          found: false,
          reachable: false,
          bytes: 17097,
          sha256: "182ed32f155e",
          blob: "abc123def456",
        },
      ],
      control: OK_CONTROL,
    });
    expect(r.rows[0].bytes).toBe(17097);
    expect(r.rows[0].sha256).toBe("182ed32f155e");
    expect(r.rows[0].blob).toBe("abc123def456");
  });

  it("T24: an UNSCORED sibling that is OUT_OF_BAND cannot fail the gate (mission invariant)", () => {
    const r = evaluateLineage({
      assets: [
        { name: "sw.js", found: true, reachable: true, scored: true },
        { name: "chat.js", found: true, reachable: true, scored: true },
        { name: "strings.js", found: true, reachable: true, scored: true },
        { name: "shell.html", found: false, reachable: false, scored: false },
      ],
      control: OK_CONTROL,
    });
    expect(r.rows.find((x) => x.name === "shell.html").status).toBe("OUT_OF_BAND");
    expect(r.verdict).toBe("LINEAGE_COMMITTED");
    expect(r.exitCode).toBe(0);
  });

  it("T25: a scored sibling still fails the gate even when everything else is fine", () => {
    const r = evaluateLineage({
      assets: [
        { name: "sw.js", found: true, reachable: true, scored: true },
        { name: "chat.js", found: false, reachable: false, scored: true },
        { name: "shell.html", found: true, reachable: true, scored: false },
      ],
      control: OK_CONTROL,
    });
    expect(r.verdict).toBe("OUT_OF_BAND");
  });
});

describe("W199 exit mapping", () => {
  it("T20: unknown verdict never maps to 0", () => {
    expect(exitFor("NOT_A_VERDICT")).toBe(2);
    expect(exitFor(undefined)).toBe(2);
  });

  it("T21: --allow-uncommitted changes exit only, never the verdict (W194 discipline)", () => {
    expect(exitFor("UNCOMMITTED_UPLOAD")).toBe(1);
    expect(exitFor("UNCOMMITTED_UPLOAD", { allowUncommitted: true })).toBe(0);
    expect(exitFor("OUT_OF_BAND", { allowUncommitted: true })).toBe(1); // cannot be waived
    expect(exitFor("UNMEASURABLE", { allowUncommitted: true })).toBe(2); // cannot be waived
  });

  it("T22: verdictForWorst maps every status, and an unknown status is UNMEASURABLE", () => {
    expect(verdictForWorst("COMMITTED")).toBe("LINEAGE_COMMITTED");
    expect(verdictForWorst("UNCOMMITTED_UPLOAD")).toBe("UNCOMMITTED_UPLOAD");
    expect(verdictForWorst("OUT_OF_BAND")).toBe("OUT_OF_BAND");
    expect(verdictForWorst("WHATEVER")).toBe("UNMEASURABLE");
  });
});
