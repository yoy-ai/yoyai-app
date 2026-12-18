/**
 * W1111 — topic-sidebar CSS/DOM parts: empty catches → bounded degraded trail.
 *
 * Failure class: 4 `catch (_) {}` sites in the two split parts destroyed the
 * error entirely (audit-silent-catch EMPTY). Two are in the boot-skeleton
 * helpers (show/hide — a broken skeleton path silently leaves the "empty
 * chatroom for a few seconds" UX), two are in the topic render path
 * (rich-card session-cache extraction + non-string topic-name coercion).
 *
 * Contract pinned here:
 *   1. zero empty catches remain in either part;
 *   2. the trail is bounded — one line per code, hard cap of 10 codes;
 *   3. only err.code || err.name is reported — NEVER err.message (may carry
 *      room tokens / absolute paths / user content);
 *   4. the trail never throws — observability must not break rendering;
 *   5. every call site is wired (no silent skip).
 */
"use strict";

const fs = require("fs");
const path = require("path");
const vm = require("vm");

const REPO = path.join(__dirname, "..", "..");
const CSS_FILE = path.join(REPO, "renderer/js/topic-sidebar-css.js");
const DOM_FILE = path.join(REPO, "renderer/js/topic-sidebar-dom.js");
const HEAD_FILE = path.join(REPO, "renderer/js/topic-sidebar.js");
const cssSrc = fs.readFileSync(CSS_FILE, "utf8");
const domSrc = fs.readFileSync(DOM_FILE, "utf8");
const headSrc = fs.readFileSync(HEAD_FILE, "utf8");

const CSS_CODES = ["boot_skeleton_show", "boot_skeleton_hide"];
const DOM_CODES = ["session_cache_rich_card", "topic_name_coerce", "draft_stash", "draft_restore"]; // draft_*: W-tsd CC50 decomposition, 2 comment-only catches -> bounded trail
// W1111 head (2026-11-10): 6 empty catches in the head part (boot skeleton hide,
// header-label restore, i18n re-render, stream flush, rich-card restore,
// attachment-chip restore) — all per-render fail-open guards that destroyed errors.
const HEAD_CODES = [
  "boot_skeleton_hide_head",
  "header_label_restore",
  "language_rerender",
  "stream_flush",
  "rich_card_restore",
  "attachment_chip_restore",
];

function makeDocument() {
  const el = () => ({
    style: {},
    dataset: {},
    classList: { contains: () => false },
    appendChild() {},
    remove() {},
    querySelector: () => null,
    querySelectorAll: () => [],
    getAttribute: () => null,
  });
  return {
    head: { appendChild() {} },
    getElementById: () => null,
    querySelector: () => null,
    createElement: el,
  };
}

// Single owner of the vm sandbox: every part is loaded the same way, the only
// difference being which globals the file expects (head needs the two part
// factories stubbed; a part needs a document).
function load(file, warnImpl, extra) {
  const warns = [];
  const sandbox = Object.assign(
    {
      window: {},
      console: { warn: warnImpl ? warnImpl : (...a) => warns.push(a.join(" ")), log() {}, error() {} },
    },
    extra,
  );
  sandbox.window.console = sandbox.console;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(file, "utf8"), sandbox, { filename: file });
  return { sandbox, warns };
}

// Head part is an object literal that spreads the two part factories at load
// time (...topicSidebarDomPart()) — stub them so the head loads standalone.
const loadHead = (warnImpl) =>
  load(HEAD_FILE, warnImpl, { topicSidebarDomPart: () => ({}), topicSidebarCssPart: () => ({}) });
const loadPart = (file, warnImpl) => load(file, warnImpl, { document: makeDocument() });

describe("W1111 topic-sidebar degraded trail", () => {
  test("S1: zero empty catch blocks remain in either part", () => {
    const emptyCatch = /catch\s*(?:\([^)]*\))?\s*\{\s*\}/g;
    expect((cssSrc.match(emptyCatch) || []).length).toBe(0);
    expect((domSrc.match(emptyCatch) || []).length).toBe(0);
    expect((headSrc.match(emptyCatch) || []).length).toBe(0);
  });

  test("S2: every call site is wired exactly once", () => {
    for (const code of CSS_CODES) {
      expect(cssSrc.split('_yoySidebarCssDegraded.log("' + code + '", err)').length - 1).toBe(1);
    }
    for (const code of DOM_CODES) {
      expect(domSrc.split('_yoySidebarDomDegraded.log("' + code + '", err)').length - 1).toBe(1);
    }
    for (const code of HEAD_CODES) {
      expect(headSrc.split('_yoySidebarHeadDegraded.log("' + code + '", err)').length - 1).toBe(1);
    }
  });

  test("S3: helpers are module-scope (outside the pinned zone) and bounded", () => {
    expect(cssSrc.indexOf("var _yoySidebarCssDegraded =")).toBeLessThan(
      cssSrc.indexOf("function topicSidebarCssPart()"),
    );
    expect(domSrc.indexOf("var _yoySidebarDomDegraded =")).toBeLessThan(
      domSrc.indexOf("function topicSidebarDomPart()"),
    );
    expect(cssSrc.includes("_YOY_SIDEBAR_CSS_DEGRADED_CAP = 10")).toBe(true);
    expect(domSrc.includes("_YOY_SIDEBAR_DOM_DEGRADED_CAP = 10")).toBe(true);
  });

  test("R1: one line per code (dedupe) and hard cap of 10 codes", () => {
    const { sandbox, warns } = loadPart(CSS_FILE);
    const trail = sandbox._yoySidebarCssDegraded;
    for (let i = 0; i < 25; i++) trail.log("boot_skeleton_show", { code: "EPIPE" });
    expect(warns.length).toBe(1);
    for (let i = 0; i < 40; i++) trail.log("extra_code_" + i, { name: "TypeError" });
    expect(warns.length).toBe(10); // 1 + 9 more, then capped
    expect(warns[0]).toContain("boot_skeleton_show");
    expect(warns[0]).toContain("EPIPE");
  });

  test("R2: never reports err.message (redaction contract)", () => {
    const { sandbox, warns } = loadPart(DOM_FILE);
    const trail = sandbox._yoySidebarDomDegraded;
    trail.log("topic_name_coerce", { code: "E_COERCE", message: "SECRET-ROOM-TOKEN-abc123" });
    expect(warns.length).toBe(1);
    expect(warns[0]).toContain("E_COERCE");
    expect(warns[0]).not.toContain("SECRET-ROOM-TOKEN-abc123");
  });

  test("R3: trail never throws — even when console.warn itself throws", () => {
    const { sandbox } = loadPart(CSS_FILE, () => {
      throw new Error("console exploded");
    });
    expect(() => sandbox._yoySidebarCssDegraded.log("boot_skeleton_hide", { code: "BOOM" })).not.toThrow();
  });

  test("S3h: head helper is module-scope (after the object literal) and bounded", () => {
    // helper sits at file tail — defined after the object literal but only called
    // at runtime (methods fire post-load), so no TDZ. Cap constant present.
    expect(headSrc.indexOf("var _yoySidebarHeadDegraded =")).toBeGreaterThan(
      headSrc.indexOf("...topicSidebarDomPart(),"),
    );
    expect(headSrc.includes("_YOY_SIDEBAR_HEAD_DEGRADED_CAP = 10")).toBe(true);
  });

  test("R1h: head trail — one line per code, hard cap 10, loads standalone", () => {
    const { sandbox, warns } = loadHead();
    expect(typeof sandbox.window.TopicSidebar).toBe("object"); // head really loaded
    const trail = sandbox._yoySidebarHeadDegraded;
    for (let i = 0; i < 25; i++) trail.log("stream_flush", { code: "EAGAIN" });
    expect(warns.length).toBe(1);
    for (let i = 0; i < 40; i++) trail.log("head_extra_" + i, { name: "TypeError" });
    expect(warns.length).toBe(10);
    expect(warns[0]).toContain("stream_flush");
    expect(warns[0]).toContain("EAGAIN");
  });

  test("R2h: head trail never reports err.message (redaction contract)", () => {
    const { sandbox, warns } = loadHead();
    sandbox._yoySidebarHeadDegraded.log("rich_card_restore", { code: "E_CARD", message: "SECRET-ROOM-TOKEN-xyz789" });
    expect(warns.length).toBe(1);
    expect(warns[0]).toContain("E_CARD");
    expect(warns[0]).not.toContain("SECRET-ROOM-TOKEN-xyz789");
  });

  test("R3h: head trail never throws — even when console.warn itself throws", () => {
    const { sandbox } = loadHead(() => {
      throw new Error("console exploded");
    });
    expect(() => sandbox._yoySidebarHeadDegraded.log("boot_skeleton_hide_head", { code: "BOOM" })).not.toThrow();
  });

  test("R4: call sites swallow a throwing DOM so render keeps going", () => {
    const { sandbox, warns } = loadPart(CSS_FILE);
    // _injectCSS declares the two global helpers — run it once on a stub composite `this`.
    sandbox.window.topicSidebarCssPart()._injectCSS.call({ _cssInjected: false });
    expect(typeof sandbox.window._yoyHideBootSkeleton).toBe("function");
    sandbox.document.getElementById = () => {
      throw new Error("DOM gone");
    };
    expect(() => sandbox.window._yoyHideBootSkeleton()).not.toThrow();
    expect(() => sandbox.window._yoyShowBootSkeleton()).not.toThrow();
    // and the failure is now visible instead of destroyed
    expect(warns.some((w) => w.includes("boot_skeleton_hide"))).toBe(true);
  });
});
