/**
 * w1119 — dialog / obstruction guard for the Playwright web_agent_* stack.
 *
 * INCIDENT THIS LOCKS DOWN
 * ------------------------
 * Google Ads opened a Material dialog ("Save filter as new custom view",
 * `mat-dialog-container`) on top of the page. The Playwright agent stack had
 * ZERO modal awareness (unlike cdp-interact.js, which had it in 6 places), so:
 *   - the click neither succeeded nor failed informatively,
 *   - `_clickWithHeal` fell through to `_healSelector`,
 *   - that scored the dialog's own look-alike buttons and the run stalled.
 *
 * These tests pin the four contract points that make that impossible again:
 *   1. an open modal is DESCRIBED to the caller (never invisible-but-blocking)
 *   2. a blocked click returns `blockedBy: "dialog"` instead of a blind retry
 *   3. auto-resolution is SAFE-ONLY (dismiss/cancel) — never Save/Confirm/Pay
 *   4. both call sites (session pre-flight + tools post-click) stay wired
 */

import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

import D from "../../tools/web-dialog-intercept.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// ── fake page / frame helpers (no Playwright, no browser) ───────────────────

function frameReturning({ before = [], after = [] } = {}) {
  // A dialog disappears only AFTER a dismiss click. resolveDialog is often handed
  // the dialog list explicitly, so no pre-click detect runs. A call counter then
  // returned "before" for the post-click verification and reported a live dialog.
  let dismissed = false;
  return {
    evaluate: async (_fn, arg) => {
      // Detector passes the selector ARRAY → return current dialog state.
      if (Array.isArray(arg)) return dismissed ? after : before;
      // resolveDialog passes the dismiss LABEL (string) → "click" it.
      if (typeof arg === "string") {
        dismissed = true;
        return arg;
      }
      return null;
    },
  };
}

function fakePage(opts = {}) {
  const { before = [], after = [], targetInsideDialog = false } = opts;
  const frame = frameReturning({ before, after });
  return {
    frames: () => [frame],
    waitForTimeout: async () => {},
    evaluate: async () => targetInsideDialog,
  };
}

const SAMPLE_DIALOG = {
  role: "dialog",
  kind: "filter",
  title: "Save filter as new custom view",
  text: "Save filter as new custom view Name Cancel Save",
  fields: [{ tag: "input", type: "text", name: "Name", value: "" }],
  buttons: [
    { text: "Cancel", disabled: false },
    { text: "Save", disabled: false },
  ],
  selectorHint: "mat-dialog-container",
  frameIndex: 0,
};

// ── 1. visibility: an open modal is always described ────────────────────────

describe("detectDialogs / describeDialogs", () => {
  it("returns an empty array and empty notice on a clear page", async () => {
    const page = fakePage({ before: [] });
    const dialogs = await D.detectDialogs(page);
    expect(dialogs).toEqual([]);
    expect(D.describeDialogs(dialogs)).toBe("");
  });

  it("finds the dialog across frames and tags its frame index", async () => {
    const page = fakePage({ before: [SAMPLE_DIALOG] });
    const dialogs = await D.detectDialogs(page);
    expect(dialogs).toHaveLength(1);
    expect(dialogs[0].frameIndex).toBe(0);
    expect(dialogs[0].title).toContain("Save filter");
  });

  it("describes title, fields and exits so the agent can SEE it", async () => {
    const page = fakePage({ before: [SAMPLE_DIALOG] });
    const dialogs = await D.detectDialogs(page);
    const notice = D.describeDialogs(dialogs);
    expect(notice).toContain("obstruction layer");
    expect(notice).toContain("Save filter as new custom view");
    expect(notice).toContain("Name"); // field surfaced
    expect(notice).toContain("Cancel"); // exit surfaced
    expect(notice).toContain("Save");
  });

  it("never throws when a frame is cross-origin / detached", async () => {
    const page = {
      frames: () => [
        {
          evaluate: async () => {
            throw new Error("Execution context destroyed");
          },
        },
      ],
    };
    await expect(D.detectDialogs(page)).resolves.toEqual([]);
  });

  it("returns [] for a null page instead of throwing", async () => {
    await expect(D.detectDialogs(null)).resolves.toEqual([]);
  });
});

// ── 2. SAFE-ONLY resolution ─────────────────────────────────────────────────

describe("resolveDialog — safe-only policy", () => {
  it("dismisses via Cancel and reports the dialog gone", async () => {
    const page = fakePage({ before: [SAMPLE_DIALOG], after: [] });
    const r = await D.resolveDialog(page, [SAMPLE_DIALOG]);
    expect(r.resolved).toBe(true);
    expect(r.action).toBe("dismiss");
    expect(r.clicked).toBe("Cancel");
  });

  it("REFUSES a dialog whose only exits commit state (Save/Confirm)", async () => {
    const destructiveOnly = {
      ...SAMPLE_DIALOG,
      buttons: [
        { text: "Save", disabled: false },
        { text: "Confirm", disabled: false },
      ],
    };
    const page = fakePage({ before: [destructiveOnly] });
    const r = await D.resolveDialog(page, [destructiveOnly]);
    expect(r.resolved).toBe(false);
    expect(r.action).toBe("report");
    expect(r.clicked).toBeNull();
    expect(r.reason).toMatch(/committing exits/i);
  });

  it("reports when no dismiss exit exists at all", async () => {
    const noButtons = { ...SAMPLE_DIALOG, buttons: [] };
    const page = fakePage({ before: [noButtons] });
    const r = await D.resolveDialog(page, [noButtons]);
    expect(r.resolved).toBe(false);
    expect(r.reason).toMatch(/no dismiss/i);
  });

  it("skips disabled dismiss buttons", async () => {
    const disabledCancel = {
      ...SAMPLE_DIALOG,
      buttons: [{ text: "Cancel", disabled: true }],
    };
    const page = fakePage({ before: [disabledCancel] });
    const r = await D.resolveDialog(page, [disabledCancel]);
    expect(r.resolved).toBe(false);
  });
});

// ── 3. guardClick: blocked instead of blind heal ────────────────────────────

describe("guardClick", () => {
  it("passes through untouched when the page has no dialog", async () => {
    const page = fakePage({ before: [] });
    const g = await D.guardClick(page, "#submit");
    expect(g.blocked).toBe(false);
  });

  it("BLOCKS the click when a dialog covers an outside target", async () => {
    // Only destructive exits → cannot auto-clear → must report.
    const stubborn = {
      ...SAMPLE_DIALOG,
      buttons: [{ text: "Save", disabled: false }],
    };
    const page = fakePage({ before: [stubborn], targetInsideDialog: false });
    const g = await D.guardClick(page, "#outside-button");
    expect(g.blocked).toBe(true);
    expect(g.notice).toContain("Save filter");
    expect(g.resolution.action).toBe("report");
  });

  it("does NOT block when the target lives INSIDE the dialog", async () => {
    const page = fakePage({ before: [SAMPLE_DIALOG], targetInsideDialog: true });
    const g = await D.guardClick(page, "mat-dialog-container button.save");
    expect(g.blocked).toBe(false);
    expect(g.targetInsideDialog).toBe(true);
  });

  it("auto-dismisses a safely-closable dialog, then allows the click", async () => {
    const page = fakePage({ before: [SAMPLE_DIALOG], after: [] });
    const g = await D.guardClick(page, "#outside-button");
    expect(g.blocked).toBe(false);
    expect(g.autoDismissed).toBe("Cancel");
  });
});

// ── 4. wiring pins: the guard must stay connected at both call sites ────────

describe("wiring pins", () => {
  const toolsDir = path.resolve(__dirname, "../../tools");
  const sessionSrc = fs.readFileSync(path.join(toolsDir, "web-browser-agent-session.js"), "utf8");
  const toolsSrc = fs.readFileSync(path.join(toolsDir, "web-browser-agent-tools.js"), "utf8");

  it("session module requires the dialog module", () => {
    expect(sessionSrc).toMatch(/require\("\.\/web-dialog-intercept"\)/);
  });

  it("_clickWithHeal runs the obstruction pre-flight BEFORE the heal cache", () => {
    const fnStart = sessionSrc.indexOf("async function _clickWithHeal");
    expect(fnStart).toBeGreaterThan(-1);
    const body = sessionSrc.slice(fnStart, fnStart + 2000);
    expect(body).toMatch(/guardClick\(page, selector\)/);
    expect(body).toMatch(/blockedBy: "dialog"/);
    // pre-flight must precede the heal-cache fast path
    expect(body.indexOf("guardClick")).toBeLessThan(body.indexOf("Heal cache fast-path"));
  });

  it("tools module surfaces dialogNotice on click success", () => {
    expect(toolsSrc).toMatch(/require\("\.\/web-dialog-intercept"\)/);
    expect(toolsSrc).toMatch(/dialogNotice: _dialogNotice \|\| undefined/);
  });

  it("informed failure carries blockedBy / dialogs through to the caller", () => {
    expect(toolsSrc).toMatch(/blockedBy: clickResult\.blockedBy/);
    expect(toolsSrc).toMatch(/dialogNotice: clickResult\.dialogNotice/);
  });
});
