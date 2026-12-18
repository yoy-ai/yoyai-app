/**
 * Generated-Python UTF-8 declaration guards.
 *
 * The bug these pin down: CPython's tokenizer reads a source file in 8192-byte
 * chunks when that file has no encoding declaration. If a multi-byte UTF-8
 * character straddles that boundary, CPython aborts with
 *   SyntaxError: Non-UTF-8 code starting with '\xe4' ... but no encoding declared
 * even though the file is perfectly valid UTF-8.
 *
 * In practice that killed create_document / create_diagram for any long CJK
 * content, because the generated script embeds the document text inline.
 */

import { describe, it, expect } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { spawnSync } from "child_process";
import { withUtf8Cookie, UTF8_COOKIE } from "../../runtime/python-encoding";

function pythonBin() {
  for (const bin of ["python3", "/usr/bin/python3", "/usr/local/bin/python3"]) {
    const r = spawnSync(bin, ["--version"], { timeout: 120000, encoding: "utf8" });
    if (!r.error && r.status === 0) return bin;
  }
  return null;
}

describe("withUtf8Cookie", () => {
  it("prepends a UTF-8 coding cookie to a plain script", () => {
    const out = withUtf8Cookie("x = 1\n");
    expect(out.startsWith(`${UTF8_COOKIE}\n`)).toBe(true);
    expect(out.endsWith("x = 1\n")).toBe(true);
  });

  it("never adds a second cookie when one already exists", () => {
    const src = `${UTF8_COOKIE}\nx = 1\n`;
    const out = withUtf8Cookie(src);
    expect(out).toBe(src);
    expect(out.match(/coding:/g)).toHaveLength(1);
  });

  it("respects an existing non-UTF-8 declaration", () => {
    const src = "# -*- coding: latin-1 -*-\nx = 1\n";
    expect(withUtf8Cookie(src)).toBe(src);
  });

  it("keeps a shebang on line 1 and puts the cookie on line 2", () => {
    const out = withUtf8Cookie("#!/usr/bin/env python3\nx = 1\n");
    const lines = out.split("\n");
    expect(lines[0]).toBe("#!/usr/bin/env python3");
    expect(lines[1]).toBe(UTF8_COOKIE);
  });

  it("passes empty / non-string input through untouched", () => {
    expect(withUtf8Cookie("")).toBe("");
    expect(withUtf8Cookie(null)).toBe(null);
    expect(withUtf8Cookie(undefined)).toBe(undefined);
  });
});

describe("CPython 8192-byte tokenizer boundary (real regression)", () => {
  it("runs a >8KB single CJK line once the cookie is applied", () => {
    const bin = pythonBin();
    if (!bin) return; // no interpreter on PATH — nothing to assert

    // ~18 KB on one line: guarantees a multi-byte char sits on the 8192 boundary
    const blob = "香港繁體中文測試內容，用嚟觸發邊界問題。".repeat(200);
    const src = `text = ${JSON.stringify(blob)}\nprint("OK", len(text))\n`;

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-utf8-"));
    const withCookie = path.join(dir, "with_cookie.py");
    const withoutCookie = path.join(dir, "without_cookie.py");

    try {
      fs.writeFileSync(withCookie, withUtf8Cookie(src), "utf8");
      fs.writeFileSync(withoutCookie, src, "utf8");

      const good = spawnSync(bin, [withCookie], { timeout: 120000, encoding: "utf8" });
      expect(good.status).toBe(0);
      expect(good.stdout).toMatch(new RegExp(`^OK\\s+${blob.length}\\b`, "m"));

      // Prove the guard is load-bearing: the same script without the cookie
      // must still reproduce the original crash on this interpreter. If CPython
      // ever stops chunking at 8192 the unguarded run will pass too — that just
      // means the cookie has become belt-and-braces, which is still correct.
      const bad = spawnSync(bin, [withoutCookie], { timeout: 120000, encoding: "utf8" });
      if (bad.status !== 0) {
        expect(bad.stderr).toMatch(/Non-UTF-8 code starting with/);
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
