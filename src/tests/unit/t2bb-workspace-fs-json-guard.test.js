"use strict";

/**
 * T2-BB — readJson keeps its documented "throws" contract, but the parse is now guarded.
 *
 * The json-parse-guard ratchet flagged `src/ipc/workspace-fs.js:93` for weeks. That site is
 * deliberate: its docblock says it THROWS on corrupt input because callers wrap it and report to a
 * degraded trail, and returning null would turn corruption into "genuinely zero data". A ratchet
 * cannot read intent, so the fix keeps the behaviour and satisfies the guard — and improves the
 * error, which previously surfaced as a bare `Unexpected token`.
 */

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const wfs = require(path.join(__dirname, "../../ipc/workspace-fs.js"));

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "t2bb-json-"));

describe("t2bb workspace-fs readJson guard", () => {
  it("parses valid JSON", () => {
    const p = path.join(DIR, "ok.json");
    fs.writeFileSync(p, JSON.stringify({ a: 1 }));
    const fn = wfs.readJson || wfs._readJson;
    assert.ok(typeof fn === "function", "readJson must be exported");
    assert.deepStrictEqual(fn(p), { a: 1 });
  });

  it("still throws on corrupt JSON (the documented contract)", () => {
    const p = path.join(DIR, "bad.json");
    fs.writeFileSync(p, "{not json");
    const fn = wfs.readJson || wfs._readJson;
    assert.throws(() => fn(p));
  });

  it("the error names the file — a bare `Unexpected token` told the reader nothing", () => {
    const p = path.join(DIR, "bad2.json");
    fs.writeFileSync(p, "{oops");
    const fn = wfs.readJson || wfs._readJson;
    let msg = "";
    try {
      fn(p);
    } catch (e) {
      msg = String(e && e.message);
    }
    assert.ok(msg.includes("bad2.json"), `error must name the file, got: ${msg}`);
    assert.ok(/not valid JSON/.test(msg), `error must say what is wrong, got: ${msg}`);
  });

  it("still throws when the file is missing (callers rely on that)", () => {
    const fn = wfs.readJson || wfs._readJson;
    assert.throws(() => fn(path.join(DIR, "nope.json")));
  });

  it("the parse is inside a try/catch (what the ratchet actually checks)", () => {
    const src = fs.readFileSync(path.join(__dirname, "../../ipc/workspace-fs.js"), "utf8");
    const idx = src.indexOf("JSON.parse(raw)");
    assert.ok(idx > -1, "expected JSON.parse(raw) in readJson");
    const before = src.slice(Math.max(0, idx - 400), idx);
    assert.ok(/try\s*\{/.test(before), "the parse must be inside a try block");
  });
});
