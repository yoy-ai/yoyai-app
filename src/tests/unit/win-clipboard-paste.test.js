/**
 * win-clipboard-paste.test.js — unit tests for the P0 paste-typing builder.
 * Pure module: no PowerShell, no display, no keyboard — runs anywhere.
 *
 * Critical invariants (why this module exists):
 *  1. Scripts must contain NO double quotes — tool-executor._execPS embeds
 *     the script inside "..." on the powershell.exe command line; an embedded
 *     " breaks out of the string (command-channel injection class, DEEP-245).
 *  2. Payload is base64 — user text can never alter script structure.
 *  3. Trailing-\n = "type then submit" (paste + separate {ENTER}).
 */

const { buildPasteScript, parsePasteOutcome, MAX_B64_LENGTH } = require("../../tools/win-clipboard-paste");

function _decodeB64Of(script) {
  const m = script.match(/FromBase64String\('([A-Za-z0-9+/=]+)'\)/);
  if (!m) return null;
  return Buffer.from(m[1], "base64").toString("utf8");
}

describe("win-clipboard-paste (P0 CJK-safe paste typing)", () => {
  it("builds a script for plain ASCII", () => {
    const s = buildPasteScript("hello world");
    expect(s).toBeTruthy();
    expect(_decodeB64Of(s)).toBe("hello world");
  });

  it("round-trips CJK / emoji / mixed text through the base64 payload", () => {
    const cases = ["你好世界", "訂單號碼 ABC-123", "emoji 🫡🎉 test", "mixed 中English混排\nsecond line"];
    for (const c of cases) {
      const s = buildPasteScript(c);
      expect(s).toBeTruthy();
      expect(_decodeB64Of(s)).toBe(c.endsWith("\n") ? c.slice(0, -1) : c);
    }
  });

  it("contains ZERO double quotes (survives _execPS command-line embedding)", () => {
    for (const c of ["plain", 'quote " inside', "backtick ` $dollar ${x}", '你好 " 引號']) {
      const s = buildPasteScript(c);
      expect(s).toBeTruthy();
      expect(s.indexOf('"')).toBe(-1);
    }
  });

  it("strips exactly one trailing newline and sends a separate {ENTER}", () => {
    const s = buildPasteScript("search term\n");
    expect(s).toBeTruthy();
    expect(_decodeB64Of(s)).toBe("search term");
    expect(s).toContain("SendWait('{ENTER}')");
    const s2 = buildPasteScript("no newline");
    expect(s2.indexOf("{ENTER}")).toBe(-1);
  });

  it("returns null for empty / oversized payloads (caller falls back)", () => {
    expect(buildPasteScript("")).toBe(null);
    expect(buildPasteScript(null)).toBe(null);
    expect(buildPasteScript("x".repeat(MAX_B64_LENGTH))).toBe(null);
  });

  it("keeps injection payloads inert inside base64", () => {
    const evil = "'; Remove-Item C:\\ -Recurse; $(calc); '; Write-Output 'PWNED";
    const s = buildPasteScript(evil);
    expect(s).toBeTruthy();
    expect(_decodeB64Of(s)).toBe(evil);
    expect(s.indexOf("Remove-Item")).toBe(-1);
    expect(s.indexOf("calc")).toBe(-1);
  });

  it("parsePasteOutcome only accepts the explicit marker", () => {
    expect(parsePasteOutcome("YOY_PASTED")).toBe(true);
    expect(parsePasteOutcome("noise\nYOY_PASTED\n")).toBe(true);
    expect(parsePasteOutcome("TYPED")).toBe(false);
    expect(parsePasteOutcome("")).toBe(false);
    expect(parsePasteOutcome(null)).toBe(false);
  });

  it("restores the original clipboard only when it was non-empty", () => {
    const s = buildPasteScript("restore check");
    expect(s).toContain("$null -ne $__yoyOrig -and $__yoyOrig -ne ''");
    expect(s.indexOf("Set-Clipboard -Value $__yoyOrig")).toBeGreaterThan(-1);
  });
});
