/**
 * win-modal-guard.test.js — unit tests for the P0 modal-dismiss guard.
 * Pure module: no PowerShell, no UIA, no display — runs anywhere.
 *
 * Critical invariants:
 *  1. Script has ZERO double quotes (the _execPS command-line channel).
 *  2. Script is pure ASCII (CJK skip-pattern travels as .NET \uXXXX escapes —
 *     immune to command-line code-page mojibake).
 *  3. Credential-looking titles are NEVER closed — safety list ships in the
 *     script itself, decision cannot be bypassed by a weird runner.
 *  4. tryDismissModal never throws, whatever the runner does.
 */

const {
  buildModalDismissScript,
  parseModalOutcome,
  tryDismissModal,
  SKIP_TITLE_RE,
} = require("../../tools/win-modal-guard");

describe("win-modal-guard (P0 modal escape)", () => {
  it("builds a single-quotes-only, pure-ASCII script", () => {
    const s = buildModalDismissScript();
    expect(s).toBeTruthy();
    expect(s.indexOf('"')).toBe(-1);
    // eslint-disable-next-line no-control-regex
    expect(/^[\x00-\x7F]*$/.test(s)).toBe(true);
  });

  it("uses UIA IsModalProperty + WindowPattern.Close (graceful close, no kill)", () => {
    const s = buildModalDismissScript();
    expect(s).toContain("IsModalProperty");
    expect(s).toContain("WindowPattern]::Pattern");
    expect(s).toContain("Close()");
    expect(s.toLowerCase().indexOf("stop-process")).toBe(-1);
    expect(s.toLowerCase().indexOf("taskkill")).toBe(-1);
  });

  it("ships the credential skip-list inside the script (ASCII \\u escapes)", () => {
    const s = buildModalDismissScript();
    expect(s).toContain("credential");
    expect(s).toContain("password");
    expect(s).toContain("vault");
    expect(s).toContain("\\u767B\\u5F55");
    expect(s).toContain("\\u5BC6\\u78BC");
  });

  it("SKIP_TITLE_RE matches credential-ish titles incl. CJK (JS-side parity)", () => {
    expect(SKIP_TITLE_RE.test("Windows Security — Credentials")).toBe(true);
    expect(SKIP_TITLE_RE.test("Sign in to your account")).toBe(true);
    expect(SKIP_TITLE_RE.test("登入")).toBe(true);
    expect(SKIP_TITLE_RE.test("密碼確認")).toBe(true);
    expect(SKIP_TITLE_RE.test("Save changes to document?")).toBe(false);
  });

  it("parseModalOutcome maps every outcome prefix", () => {
    expect(parseModalOutcome("YOY_MODAL_NONE")).toEqual({ action: "none", title: "" });
    expect(parseModalOutcome("YOY_MODAL_CLOSED:Save changes?")).toEqual({ action: "closed", title: "Save changes?" });
    expect(parseModalOutcome("YOY_MODAL_SKIP:Vault unlock")).toEqual({ action: "skip", title: "Vault unlock" });
    expect(parseModalOutcome("YOY_MODAL_FAIL:Weird dialog")).toEqual({ action: "fail", title: "Weird dialog" });
    expect(parseModalOutcome("garbage")).toEqual({ action: "unknown", title: "" });
    expect(parseModalOutcome(null)).toEqual({ action: "unknown", title: "" });
  });

  it("tryDismissModal NEVER throws — runner success, failure, and throw paths", async () => {
    expect(await tryDismissModal(async () => ({ success: true, message: "YOY_MODAL_CLOSED:Untitled" }))).toEqual({
      action: "closed",
      title: "Untitled",
    });
    expect(await tryDismissModal(async () => ({ success: false, error: "timeout" }))).toEqual({
      action: "unknown",
      title: "",
    });
    expect(
      await tryDismissModal(async () => {
        throw new Error("boom");
      }),
    ).toEqual({ action: "unknown", title: "" });
    expect(await tryDismissModal(null)).toEqual({ action: "unknown", title: "" });
  });
});
