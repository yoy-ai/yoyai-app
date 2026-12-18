/**
 * Filename sanitiser guards.
 *
 * The bug these pin down: every generator used
 *   name.replace(/[^a-z0-9_ -]/gi, "_")
 * so a Chinese title became a row of underscores. A report called
 * 「網站基建報告 — GSC 驗證」 landed on Desktop as 「_______ _ GSC ___」,
 * which is unusable — the filename is the one place the user always sees.
 */

import { describe, it, expect } from "vitest";
import { safeStem } from "../../runtime/filename-safe";

describe("safeStem", () => {
  it("keeps CJK titles intact", () => {
    expect(safeStem("網站基建報告")).toBe("網站基建報告");
    expect(safeStem("Wave 4 追蹤重播與 Token 預算驗證")).toBe("Wave 4 追蹤重播與 Token 預算驗證");
  });

  it("keeps full-width punctuation and dashes", () => {
    expect(safeStem("網站基建報告 — GSC 驗證 + DNS 審計")).toBe("網站基建報告 — GSC 驗證 + DNS 審計");
  });

  it("never emits the underscore collapse the old rule produced", () => {
    const out = safeStem("網站基建報告 — GSC 驗證");
    expect(out).not.toMatch(/_{3,}/);
  });

  it("leaves plain ASCII names untouched", () => {
    expect(safeStem("Quarterly Business Review")).toBe("Quarterly Business Review");
  });

  it("strips path separators so names cannot escape their directory", () => {
    expect(safeStem("../../etc/passwd")).toBe("etcpasswd");
    expect(safeStem("a/b\\c")).toBe("abc");
  });

  it("strips NUL and control characters", () => {
    expect(safeStem("a\u0000b\u0001c")).toBe("abc");
  });

  it("strips the Windows-reserved set", () => {
    expect(safeStem('a<b>c:d"e|f?g*h')).toBe("abcdefgh");
  });

  it("collapses whitespace and trims leading dots/spaces", () => {
    expect(safeStem("  ..  hello   world  ")).toBe("hello world");
  });

  it("falls back when nothing readable survives", () => {
    expect(safeStem("///", "chart")).toBe("chart");
    expect(safeStem("", "presentation")).toBe("presentation");
    expect(safeStem(null, "qrcode")).toBe("qrcode");
    expect(safeStem(undefined, "model")).toBe("model");
  });

  it("caps runaway names so the filesystem limit is never hit", () => {
    expect(safeStem("字".repeat(500)).length).toBe(180);
  });

  // ── D44-F002: Windows parity ────────────────────────────────────────────
  // Windows silently strips trailing dots/spaces from a filename, so
  // "report." and "report" collide; and the reserved device names (CON, PRN,
  // AUX, NUL, COM1-9, LPT1-9) can NEVER be created as a file on Windows.
  it("strips trailing dots/spaces (Windows strips them → collisions)", () => {
    expect(safeStem("report.")).toBe("report");
    expect(safeStem("  name.  ")).toBe("name");
    expect(safeStem("季度報告.")).toBe("季度報告");
    expect(safeStem("a.b...")).toBe("a.b");
  });

  it("guards Windows-reserved device names so the file can be created", () => {
    expect(safeStem("CON")).toBe("_CON");
    expect(safeStem("con")).toBe("_con");
    expect(safeStem("PRN")).toBe("_PRN");
    expect(safeStem("NUL")).toBe("_NUL");
    expect(safeStem("COM1")).toBe("_COM1");
    expect(safeStem("LPT9")).toBe("_LPT9");
    // reserved head before an extension is also illegal ("CON.docx")
    expect(safeStem("CON.docx")).toBe("_CON.docx");
    // a normal name that merely CONTAINS "con" is untouched
    expect(safeStem("console")).toBe("console");
  });
});
