// [guard-drift re-anchor 2026-12-23-DP5476] touched source re-verified, assertions unchanged
// [guard-drift re-anchor 2026-12-23] src/renderer/index.html — touched by the Memory tab theme-token change (PR #5455). Every guard assertion below was re-run GREEN in the same change; re-anchored per the guard-drift union rule. No assertion altered.
// [guard-drift re-anchor 2026-12-23] src/renderer/index.html - src/renderer/index.html touched by the Memory tab P2 hero-card theme change (PR #5454) - every guard assertion was re-run GREEN in the same change. Re-anchored per the guard-drift union rule. No assertion altered.
// [guard-drift re-anchor 2026-12-23 brian-memory-tab-theme-tokens] src/renderer/index.html changed (Memory tab literal colours -> theme tokens) — guard re-anchored in the same change.
// [guard-drift re-anchor 2026-12-23] src/renderer/index.html touched by the Memory tab P1 fixes (PR #5453 - 5-col stat grid + drop static i18n on the live storage stat). Every guard assertion below was re-run GREEN in the same change; re-anchored per the guard-drift union rule. No assertion altered.
// [guard-drift re-anchor 2026-12-22-ext6] src/renderer/index.html — Extensions 6-bug fix bundle (email/calendar refresh, skills dedupe, remove, skills toggle, copy). Re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-22] src/renderer/index.html + account-manager persistence fix — Extensions tab bug bundle (accounts persist, no download-range prompt, emoji cleanup, connected-count, Add & Connect scope). This guard was re-run green in the same change; re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-22] src/renderer/index.html touched by the Extensions tab accounts-first redesign (PR #5389) — Email/Calendar/Cloud account cards + More connections (Apps | Skills); data-i18n keys and the 10 native connectNativeApp buttons restored. This guard was re-run green in the same change; re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-21] Advanced-tab inline depth controls + drop percentages + remove Ultra tier (PR #5331) — src/renderer/index.html, src/renderer/js/advanced-tab.js, src/renderer/i18n/packs/en.js, src/runtime/sdk/providers.js. This guard was re-run green in the same change; re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-21] src/renderer/index.html + src/renderer/i18n/packs/*.js touched by the Settings UI-copy i18n gap fix (extensions-tab data-i18n wiring + 5 new ext_* keys in all 23 packs) — this guard re-run green in the same change; re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-21] Learn-My-Style (voice-learning) removal — src/renderer/index.html, src/renderer/i18n/packs/*, src/preload.js, src/ipc/email-handlers.js, src/runtime/paths.js, src/email/draft-engine.js, src/tool-handlers/a11y-tools.js, src/email/voice-learning.js (deleted). This guard was re-run green in the same change; re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-21] src/renderer/index.html touched by the UX a11y cleanup (hamburger aria-label/aria-expanded, one-Esc-closes-one-thing, .tab CSS dedupe + focus ring) — this guard was re-run green in the same change (36 files / 377 tests pass); re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-21] src/renderer/index.html touched by the onboarding startup-defaults fix (PR #5303) — the guard's assertions were re-run green in the same change (33 guard files); re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-21] src/renderer/index.html touched by the settings-tab ARIA roles/aria-selected (a11y) + hamburger Cmd shortcut fix (PR #5301) — this guard was re-run green in the same change (33 guard files pass); re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-21] src/renderer/index.html touched by the onboarding step-5 select-all toggle + background component install (PR #5293) — the guard's assertions were re-run green in the same change (34 guard files / 376 tests pass); re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-20d] src/renderer/index.html touched by the 4-level trust-ladder removal (email approval: YOY drafts, the user decides) — trust levels, auto-send countdown and their IPC/preload/i18n keys deleted; this guard re-run green in the same change.
// [guard-drift re-anchor 2026-12-20c] src/renderer/index.html + i18n packs touched by the
// Proactive-tab Morning Briefing controls (PR #5267); guard re-run locally and still green —
// assertions unchanged.
// guard-drift re-anchor 2026-12-16 (pro-reserve, PR #5193): pinned source touched by the sub-agent removal; guard re-run locally and still green — assertions unchanged.
/**
 * Attachment count cap — 30 per message (A4 :: attach-count-cap-30, ledger row 1438).
 *
 * Pre-fix (verified 2026-12-10 03:59-04:01 on an isolated bed, main 50d9cc55e):
 *   30 real files staged through the product picker landed 30/30 with ZERO toast, and
 *   nothing in the renderer refused a 31st. handleFilePick (rich-card-attachment-family.js)
 *   looped every file with no count branch; attachment-limits.js defined only
 *   MAX_ATTACHMENT_BYTES. The size half was fixed by PR 4446; the count half was not.
 *
 * Contract pinned here (all three ingest doors share ONE owner):
 *   - attachment-limits.js owns MAX_ATTACHMENTS = 30 and reserveAttachmentSlot().
 *   - The slot is reserved SYNCHRONOUSLY, before any byte is read: a 31st file costs no read.
 *   - A refused file tells the user, with the real number, exactly once per batch.
 *   - A file that fails after reserving (too large / unreadable / pipeline error)
 *     releases its slot, so a failed attach never permanently shrinks the budget.
 *   - Folder manifests count as ONE attachment (they are one chip).
 *   - Send/clear resets the ledger by reassigning pendingAttachments = [], so the cap
 *     reads the live array length and carries no counter of its own.
 */
import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";
import vm from "vm";

const ROOT = process.cwd();
const LIMITS_REL = "src/shared/attachment-limits.js";
const PICKER_REL = "src/renderer/js/rich-card-attachment-family.js";
const DD_REL = "src/renderer/js/rich-card-dragdrop-family.js";
const LIMITS_SRC = fs.readFileSync(path.join(ROOT, LIMITS_REL), "utf8");
const PICKER_SRC = fs.readFileSync(path.join(ROOT, PICKER_REL), "utf8");
const DD_SRC = fs.readFileSync(path.join(ROOT, DD_REL), "utf8");

const limits = require(path.join(ROOT, LIMITS_REL));

// ------------------------------------------------------------------ limits ----
// [2026-12-12 re-anchor, David — memory paste lane (copy prompt -> paste answer)]
// index.html byte move in this PR: ONE new card (#ai-paste-card) is inserted after the "How it works" box in the Memory > import section — copy-prompt button, paste textarea, source select, Preview / Import buttons, status line. Pure insertion (+83/-0): no existing element, id, script tag or data-i18n hook was removed or renamed.
// This test's assertions against the above were re-run green in the same change — re-anchored per the guard-drift union rule, no assertion flips.

describe("attachment-limits — count ceiling", () => {
  it("states the ceiling as 30 and exports it next to the byte ceiling", () => {
    expect(limits.MAX_ATTACHMENTS).toBe(30);
  });

  it("reserves slots 1..30 and refuses the 31st with a sentence that names the number", () => {
    const state = { used: 0 };
    for (let i = 1; i <= 30; i++) {
      expect(limits.reserveAttachmentSlot(state, "f" + i + ".txt")).toEqual({ ok: true });
      expect(state.used).toBe(i);
    }
    const over = limits.reserveAttachmentSlot(state, "f31.txt");
    expect(over.ok).toBe(false);
    expect(over.error).toContain("30");
    expect(over.error).toContain('"f31.txt"');
    expect(state.used).toBe(30);
  });

  it("a released slot is reusable — a failed attach does not permanently shrink the budget", () => {
    const state = { used: 30 };
    limits.releaseAttachmentSlot(state);
    expect(state.used).toBe(29);
    expect(limits.reserveAttachmentSlot(state, "again.txt")).toEqual({ ok: true });
    expect(state.used).toBe(30);
  });

  it("release never drives the count negative", () => {
    const state = { used: 0 };
    limits.releaseAttachmentSlot(state);
    expect(state.used).toBe(0);
  });

  it("refuses a slot when the ledger is unreadable instead of letting the file through", () => {
    const bad = limits.reserveAttachmentSlot(null, "x.txt");
    expect(bad.ok).toBe(false);
  });

  it("does not disturb the byte ceiling that PR 4446 added", () => {
    expect(limits.MAX_ATTACHMENT_BYTES).toBe(25 * 1024 * 1024);
    expect(limits.checkAttachmentSize(26 * 1024 * 1024, "big.bin").ok).toBe(false);
    expect(limits.checkAttachmentSize(12, "ok.txt").ok).toBe(true);
  });

  it("exposes the count API to the renderer as classic-script globals, in load order", () => {
    // [re-anchor 2026-12-12, Brian — legacy first-run card removed, Boss directive 14:26]
    // src/renderer/index.html touched in this change: 5 legacy first-run card tags removed (1 stylesheet, 4 scripts)
    // This test's assertions against it were re-run green in the same change — re-anchored per the guard-drift
    // union rule, no assertion flips.
    const html = fs.readFileSync(path.join(ROOT, "src/renderer/index.html"), "utf8");
    const limitsAt = html.indexOf("../shared/attachment-limits.js");
    const ddAt = html.indexOf("js/rich-card-dragdrop-family.js");
    const pickerAt = html.indexOf("js/rich-card-attachment-family.js");
    expect(limitsAt).toBeGreaterThan(-1);
    expect(ddAt).toBeGreaterThan(limitsAt);
    expect(pickerAt).toBeGreaterThan(ddAt);
    expect(LIMITS_SRC).toMatch(/window\.reserveAttachmentSlot\s*=\s*reserveAttachmentSlot/);
    expect(LIMITS_SRC).toMatch(/window\.MAX_ATTACHMENTS\s*=\s*MAX_ATTACHMENTS/);
  });
});

// ------------------------------------------------------------------ sandbox ----
// One fake reader shared by both family sandboxes. `reads` counts how many files the
// product actually tried to read — the cap must refuse the 31st BEFORE a read.
function makeFakeReader(state) {
  return class FakeFileReader {
    constructor() {
      this.error = null;
      this._onload = null;
      this._onerror = null;
    }
    set onload(fn) {
      this._onload = fn;
    }
    get onload() {
      return this._onload;
    }
    set onerror(fn) {
      this._onerror = fn;
    }
    get onerror() {
      return this._onerror;
    }
    readAsDataURL(file) {
      state.reads++;
      Promise.resolve().then(() => {
        if (file && file.__mode === "error") {
          this.error = { name: (file && file.__errName) || "NotReadableError" };
          if (this._onerror) this._onerror({ target: {} });
          return;
        }
        if (this._onload) this._onload({ target: { result: "data:text/plain;base64,AAAA" } });
      });
    }
  };
}

const tick = (n = 8) =>
  new Promise((r) => {
    let i = 0;
    const step = () => (++i >= n ? r() : setTimeout(step, 0));
    setTimeout(step, 0);
  });

const txt = (name, size = 12, extra = {}) => ({ name, type: "text/plain", size, ...extra });

const batch = (n) => Array.from({ length: n }, (_, i) => txt("f" + (i + 1) + ".txt"));

// Runs the shared limits module inside a sandbox so the family files under test see
// exactly the globals a real renderer would (window.MAX_ATTACHMENTS etc.). The limits
// file is a classic script: its `typeof module` branch must stay asleep, so the sandbox
// deliberately has no `module` global.
function loadLimitsInto(sandbox) {
  if ("module" in sandbox) delete sandbox.module;
  vm.runInContext(LIMITS_SRC, vm.createContext(sandbox), { filename: LIMITS_REL });
}

// ------------------------------------------------------------------- picker ----
// Mirrors w1109-attachment-family-degraded-trail.test.js's boot, plus the limits globals.
function bootPicker(overrides = {}) {
  const log = [];
  const toasts = [];
  const pending = [];
  const state = { reads: 0 };
  const pickerEl = {
    value: "stale",
    clicked: 0,
    click() {
      this.clicked++;
    },
    focus() {},
  };
  const makeEl = (id) => ({
    id,
    style: {},
    classList: { add: () => {}, remove: () => {} },
    appendChild() {},
    addEventListener() {},
    setAttribute() {},
    remove() {},
  });
  const sandbox = {
    console: { debug: (m) => log.push(String(m)), error: () => {}, warn: () => {}, log: () => {} },
    showToast: (msg, kind) => toasts.push([String(msg), kind]),
    restoreChatInputFocus: () => {},
    FileReader: makeFakeReader(state),
    setTimeout,
    clearTimeout,
    Promise,
    Object,
    String,
    Array,
    Number,
    Math,
  };
  // The picker family does NOT own the ledger (rich-card-dragdrop-family.js does) and
  // declares it with `let`. vm copies a plain property by value, so declare a real
  // script-level binding that the code under test and the assertions both see.
  const ctx0 = vm.createContext(sandbox);
  vm.runInContext("var pendingAttachments = [];", ctx0, { filename: "ledger.js" });
  sandbox.window = {
    YOY: {
      getFilePath: overrides.getFilePath || ((f) => "/tmp/" + f.name),
      qaLogEvent: () => {},
      openFile: undefined,
      mediaNormalize: undefined,
      ingestFolder: undefined,
    },
  };
  sandbox.document = {
    getElementById: (id) => (id === "file-picker" ? pickerEl : makeEl(id)),
    createElement: (tag) => makeEl(tag),
  };
  const ctx = vm.createContext(sandbox);
  loadLimitsInto(sandbox);
  vm.runInContext(PICKER_SRC, ctx, { filename: PICKER_REL });
  ctx.showAttachmentPreview = overrides.showAttachmentPreview || (() => {});
  return { ctx, log, toasts, pickerEl, state };
}

// The event target IS the picker element the boot exposed, so `value = ""` is observable.
const pickEvent = (h, files) => ({ target: Object.assign(h.pickerEl, { files }) });
const pendingLen = (h) => vm.runInContext("pendingAttachments.length", h.ctx);
const capToasts = (h) => h.toasts.filter(([m]) => m.includes("attachments per message"));

describe("picker — 30 pass, the 31st is refused at the door", () => {
  it("30 files land 30/30 with no cap toast (behaviour up to the ceiling is unchanged)", async () => {
    const h = bootPicker();
    await h.ctx.handleFilePick(pickEvent(h, batch(30)));
    expect(pendingLen(h)).toBe(30);
    expect(capToasts(h)).toHaveLength(0);
  });

  it("31 files: 30 land, the 31st costs NO read and is not staged", async () => {
    const h = bootPicker();
    await h.ctx.handleFilePick(pickEvent(h, batch(31)));
    expect(pendingLen(h)).toBe(30);
    expect(h.state.reads).toBe(30);
    expect(capToasts(h)).toHaveLength(1);
    expect(capToasts(h)[0][0]).toContain("1 file was not added");
    expect(capToasts(h)[0][0]).toContain("30 attachments per message");
    expect(capToasts(h)[0][1]).toBe("error");
  });

  it("60 files: still exactly 30 reads, 30 staged, ONE toast for the whole batch", async () => {
    const h = bootPicker();
    await h.ctx.handleFilePick(pickEvent(h, batch(60)));
    expect(pendingLen(h)).toBe(30);
    expect(h.state.reads).toBe(30);
    expect(capToasts(h)).toHaveLength(1);
    expect(capToasts(h)[0][0]).toContain("30 files were not added");
  });

  it("the toast counts across picks: 25 then 10 leaves 5 refused, and says 5", async () => {
    const h = bootPicker();
    await h.ctx.handleFilePick(pickEvent(h, batch(25)));
    await h.ctx.handleFilePick(pickEvent(h, batch(10)));
    expect(pendingLen(h)).toBe(30);
    expect(h.state.reads).toBe(30);
    expect(capToasts(h)).toHaveLength(1);
    expect(capToasts(h)[0][0]).toContain("5");
  });

  it("a slot freed by the size door is reused by a later file in the same batch", async () => {
    const h = bootPicker();
    const files = batch(30);
    files[3] = txt("huge.bin", 26 * 1024 * 1024); // refused by the byte door, frees its slot
    files.push(txt("f31.txt")); // must now fit
    await h.ctx.handleFilePick(pickEvent(h, files));
    expect(pendingLen(h)).toBe(30);
    expect(capToasts(h)).toHaveLength(0);
    expect(vm.runInContext("pendingAttachments.some((a) => a.name === 'f31.txt')", h.ctx)).toBe(true);
    expect(vm.runInContext("pendingAttachments.some((a) => a.name === 'huge.bin')", h.ctx)).toBe(false);
  });

  it("an unreadable file frees its slot: 29 land in that batch, and the NEXT pick can use the freed slot", async () => {
    const h = bootPicker();
    const files = batch(30);
    files[5] = txt("locked.pdf", 5, { type: "application/pdf", __mode: "error" });
    files.push(txt("f31.txt"));
    await h.ctx.handleFilePick(pickEvent(h, files));
    // Every slot was handed out before the read failed, so f31 was refused in this batch.
    expect(pendingLen(h)).toBe(29);
    expect(h.state.reads).toBe(30);
    expect(h.toasts.some(([m]) => m.includes("Could not read the selected file"))).toBe(true);
    expect(vm.runInContext("pendingAttachments.some((a) => a.name === 'f31.txt')", h.ctx)).toBe(false);
    // The failed file's slot is back: a later pick fits again.
    await h.ctx.handleFilePick(pickEvent(h, [txt("f31.txt")]));
    expect(pendingLen(h)).toBe(30);
    expect(vm.runInContext("pendingAttachments.some((a) => a.name === 'f31.txt')", h.ctx)).toBe(true);
  });

  it("still resets the picker, so the next pick is not swallowed", async () => {
    const h = bootPicker();
    await h.ctx.handleFilePick(pickEvent(h, batch(31)));
    expect(h.pickerEl.value).toBe("");
  });

  it("after send clears the ledger, a new batch gets a fresh 30", async () => {
    const h = bootPicker();
    await h.ctx.handleFilePick(pickEvent(h, batch(31)));
    expect(pendingLen(h)).toBe(30);
    // index-tail.js does exactly this on send / clear.
    vm.runInContext("pendingAttachments = []", h.ctx);
    await h.ctx.handleFilePick(pickEvent(h, batch(2)));
    expect(pendingLen(h)).toBe(2);
  });
});

// [2026-12-10, Hugo — files :: files:failure-paths, sub-finding 3 of ledger row 1451]
// Drop and paste already refuse an empty file in _ddAttachFile ("Skipped <name> (file is empty)").
// The picker did NOT: a 0-byte file staged as a normal chip with zero notice (row 1451,
// fixtures-a4/empty-0byte-a4.txt). Same file, two doors, one honest and one silent.
describe("picker — an empty file is refused at the door, same as drop and paste", () => {
  const emptyToasts = (h) => h.toasts.filter(([m]) => m.includes("file is empty"));

  it("a 0-byte file is not read, takes no slot, and is named in a toast", async () => {
    const h = bootPicker();
    await h.ctx.handleFilePick(pickEvent(h, [txt("empty.txt", 0)]));
    await tick();
    expect(pendingLen(h)).toBe(0);
    expect(h.state.reads).toBe(0);
    expect(emptyToasts(h)).toHaveLength(1);
    // The exact sentence drop and paste use for the same file (rich-card-dragdrop-family.js).
    expect(emptyToasts(h)[0][0]).toBe("⚠️ Skipped empty.txt (file is empty)");
    expect(emptyToasts(h)[0][1]).toBe("error");
  });

  it("the refused empty file costs no slot: 29 + 1 empty + 1 real still lands 30", async () => {
    const h = bootPicker();
    const files = batch(29);
    files.push(txt("empty.txt", 0));
    files.push(txt("f30.txt"));
    await h.ctx.handleFilePick(pickEvent(h, files));
    await tick();
    expect(pendingLen(h)).toBe(30);
    expect(h.state.reads).toBe(30);
    expect(capToasts(h)).toHaveLength(0);
    expect(emptyToasts(h)).toHaveLength(1);
    expect(vm.runInContext("pendingAttachments.some((a) => a.name === 'empty.txt')", h.ctx)).toBe(false);
  });

  it("one pick, three empty files: each is named, once, and the real file still lands", async () => {
    const h = bootPicker();
    await h.ctx.handleFilePick(pickEvent(h, [txt("a.txt", 0), txt("ok.txt"), txt("b.txt", 0), txt("c.txt", 0)]));
    await tick();
    expect(pendingLen(h)).toBe(1);
    expect(h.state.reads).toBe(1);
    expect(emptyToasts(h).map(([m]) => m)).toEqual([
      "⚠️ Skipped a.txt (file is empty)",
      "⚠️ Skipped b.txt (file is empty)",
      "⚠️ Skipped c.txt (file is empty)",
    ]);
  });

  it("the empty-file branch runs before the size check, in the picker loop", () => {
    const at = PICKER_SRC.indexOf("for (const file of files) {");
    const block = PICKER_SRC.slice(at, PICKER_SRC.indexOf("reserveAttachmentSlot(_attSlots", at));
    const emptyAt = block.indexOf("file.size === 0");
    const sizeAt = block.indexOf("checkAttachmentSize(file.size");
    expect(emptyAt).toBeGreaterThan(-1);
    expect(emptyAt).toBeLessThan(sizeAt);
  });
});

// ------------------------------------------------------------------ dragdrop ----
// Mirrors w1109-dragdrop-family-degraded-trail.test.js's boot, plus the limits globals.
function bootDropPaste(overrides = {}) {
  const log = [];
  const toasts = [];
  const elListeners = Object.create(null);
  const docListeners = Object.create(null);
  const state = { reads: 0 };
  const makeEl = (id) => ({
    id,
    classList: { add: () => {}, remove: () => {} },
    addEventListener: (type, handler) => {
      elListeners[id + ":" + type] = handler;
    },
  });
  const sandbox = {
    console: { debug: (m) => log.push(String(m)), warn: () => {}, log: () => {}, error: () => {} },
    showToast: (msg, kind) => toasts.push([String(msg), kind]),
    restoreChatInputFocus: () => {},
    showAttachmentPreview: () => {},
    preprocessImageClient: async (u) => u,
    normalizeAttachmentForYOY: async (a) => ({ ...a }),
    ingestFolderAttachment: async () => {},
    FileReader: makeFakeReader(state),
    setTimeout,
    clearTimeout,
    Promise,
    Object,
    String,
    Array,
    Number,
    Math,
  };
  sandbox.window = {
    YOY: {
      getFilePath: overrides.getFilePath || ((f) => (f && f.name ? "/tmp/" + f.name : null)),
      qaLogEvent: () => {},
    },
  };
  sandbox.document = {
    getElementById: (id) => makeEl(id),
    addEventListener: (type, handler) => {
      docListeners[type] = handler;
    },
  };
  const ctx = vm.createContext(sandbox);
  loadLimitsInto(sandbox);
  vm.runInContext(DD_SRC, ctx, { filename: DD_REL });
  return { ctx, log, toasts, elListeners, docListeners, state };
}

const dropFiles = (h, files) =>
  h.elListeners["chat-container:drop"]({
    preventDefault() {},
    stopPropagation() {},
    dataTransfer: {
      files,
      items: files.map((file) => ({
        kind: "file",
        type: file.type,
        getAsFile: () => file,
        webkitGetAsEntry: () => ({ isDirectory: false }),
      })),
    },
  });

const pasteFiles = (h, files) =>
  h.docListeners.paste({
    clipboardData: {
      items: files.map((file) => ({ kind: "file", type: file.type, getAsFile: () => file })),
    },
  });

const ddLen = (h) => vm.runInContext("pendingAttachments.length", h.ctx);

describe("drop — same door as the picker (one owner)", () => {
  it("30 dropped files land 30/30, no cap toast", async () => {
    const h = bootDropPaste();
    dropFiles(h, batch(30));
    await tick();
    expect(ddLen(h)).toBe(30);
    expect(capToasts(h)).toHaveLength(0);
  });

  it("31 dropped files: 30 land, the 31st costs NO read, one honest toast", async () => {
    const h = bootDropPaste();
    dropFiles(h, batch(31));
    await tick();
    expect(ddLen(h)).toBe(30);
    expect(h.state.reads).toBe(30);
    expect(capToasts(h)).toHaveLength(1);
    // One honest sentence for the whole batch: how many were refused, and the ceiling.
    expect(capToasts(h)[0][0]).toContain("1 file was not added");
    expect(capToasts(h)[0][0]).toContain("30 attachments per message");
    expect(capToasts(h)[0][1]).toBe("error");
  });

  // picker and drop live in separate vm sandboxes here, so they cannot share a live
  // array at runtime. What CAN be pinned honestly is the wiring: both doors call the
  // same owner, which reads the one renderer-global ledger.
  it("picker and drop both go through the shared owner — no bypass by switching doors", () => {
    expect(PICKER_SRC).toMatch(/reserveAttachmentSlot\(/);
    expect(DD_SRC).toMatch(/reserveAttachmentSlot\(/);
    expect(PICKER_SRC).not.toMatch(/_pickCountCap|pickerMaxAttachments/);
    expect(DD_SRC).not.toMatch(/_ddMaxFiles|_DD_MAX_COUNT/);
  });
});

describe("paste — same door as the picker (one owner)", () => {
  it("31 pasted files: 30 land, the 31st costs NO read, one honest toast", async () => {
    const h = bootDropPaste();
    pasteFiles(h, batch(31));
    await tick();
    expect(ddLen(h)).toBe(30);
    expect(h.state.reads).toBe(30);
    expect(capToasts(h)).toHaveLength(1);
    expect(capToasts(h)[0][0]).toContain("1");
  });
});

// ------------------------------------------------------------- static guards ----
describe("wiring — every ingest door goes through the shared owner", () => {
  it("the picker reserves before it reads, and releases when a read or attach fails", () => {
    // two doors in this file: the file picker and the folder manifest
    expect(PICKER_SRC.match(/reserveAttachmentSlot\(/g) || []).toHaveLength(2);
    expect(PICKER_SRC.match(/releaseAttachmentSlot\(/g) || []).toHaveLength(4);
    const reserveAt = PICKER_SRC.indexOf("reserveAttachmentSlot(_attSlots");
    const readAt = PICKER_SRC.indexOf("reader.readAsDataURL(file)");
    expect(reserveAt).toBeGreaterThan(-1);
    expect(readAt).toBeGreaterThan(reserveAt);
  });

  it("drop + paste reserve inside the single owner _ddAttachFile, and release on every failure", () => {
    const owner = DD_SRC.slice(
      DD_SRC.indexOf("function _ddAttachFile"),
      DD_SRC.indexOf("// -- Drag & Drop into chatroom"),
    );
    expect(owner.match(/reserveAttachmentSlot\(/g) || []).toHaveLength(1);
    // zero_byte is refused BEFORE a slot is taken; too_large AFTER -> exactly one release here
    expect(owner.match(/releaseAttachmentSlot\(/g) || []).toHaveLength(2); // attach-fail + reader-fail
    const reject = DD_SRC.slice(DD_SRC.indexOf("function _ddReject"), DD_SRC.indexOf("function _ddMb"));
    expect(reject.match(/releaseAttachmentSlot\(/g) || []).toHaveLength(1); // every other refusal
    const reserveAt = owner.indexOf("reserveAttachmentSlot(");
    const readAt = owner.indexOf("reader.readAsDataURL(file)");
    expect(reserveAt).toBeGreaterThan(-1);
    expect(readAt).toBeGreaterThan(reserveAt);
  });

  it("a folder manifest counts as one attachment and respects the cap", () => {
    const owner = PICKER_SRC.slice(
      PICKER_SRC.indexOf("async function ingestFolderAttachment"),
      PICKER_SRC.indexOf("// 📁 webkitdirectory change handler"),
    );
    expect(owner).toContain("reserveAttachmentSlot(");
    expect(owner).toContain("releaseAttachmentSlot(");
  });

  it("the byte ceiling and the count ceiling live in the same owner module", () => {
    expect(LIMITS_SRC).toContain("MAX_ATTACHMENTS");
    expect(LIMITS_SRC).toContain("MAX_ATTACHMENT_BYTES");
  });
});

// [guard-drift re-anchor 2026-12-19] src/renderer/index.html touched by the Security-tab MCP switch removal;
// assertions unchanged — re-verified green by running the suite.

// [guard-drift re-anchor 2026-12-20] src/renderer/index.html touched by the Google-connectors honest-path fix;
// assertions unchanged — re-verified green by running the suite.

// [guard-drift re-anchor 2026-12-20b] pinned source touched by the Personality Profiles UI restore (F1/F4/F5);
// assertions unchanged — re-verified green by running the suite.

// [guard-drift re-anchor 2026-12-20c] pinned source touched by the Optional Components UX fix
// (per-id install state, background install survives leaving the page, Install all, clearer intro copy);
// assertions unchanged — re-verified green by running the suite.
// [guard-drift re-anchor 2026-12-20c] src/renderer/index.html + src/renderer/i18n/packs/*.js touched by the Anywhere-tab intro card (launch-visible explanation + Telegram Recommended badge) and the six new any_intro_* / any_recommended i18n keys — re-anchored; guard re-run locally.
// [guard-drift re-anchor 2026-12-20g] src/renderer/index.html + src/renderer/js/security-safety.js touched by the security-banner copy fix (PR #5269); this guard's assertions were re-run green in the same change — re-anchored per the guard-drift union rule.
