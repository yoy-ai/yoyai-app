"use strict";
/**
 * CDP browser action arms — one function per action.
 *
 * [COMPLEXITY BATCH 3 SPLIT, 2026-11-17] These 15 arms lived inline in
 * harness-generator.js `_cdpBrowserAction` (sonarjs cognitive-complexity 110
 * @ L113). Each arm is moved VERBATIM from that function; only the dispatch
 * `if (action === "...")` wrappers became table keys. The launch/availability
 * policy (isAvailable → ensureChromeWithDebug) and the silent-fallback null
 * semantics stay in the PARENT, which remains their single owner
 * (repeat-guard.test.js pins those lines there).
 *
 * Byte-identity contract: every user-visible string, slice bound, and
 * optional-method guard is unchanged. `action` is passed through so the
 * execute_js/js and get_page_representation/get_page aliases keep printing
 * the alias the caller actually used.
 *
 * Single owner `_okOr`: eight arms shared the exact ternary
 * `r && r.ok !== false ? ok : [CDP <label> error] ${(r && r.error) || fb}`.
 * `ok` is a THUNK (lazy) because some ok-strings dereference `r` — e.g.
 * tab_switch reads `r.title`, which must not evaluate when r is null
 * (original ternary was lazy; an eager helper would turn a null result into
 * a throw → null → AppleScript fallback instead of the error string).
 */

const _okOr = (r, ok, label, fallback = "failed") =>
  r && r.ok !== false ? ok(r) : `[CDP ${label} error] ${(r && r.error) || fallback}`;

const CDP_ACTIONS = {
  execute_js: async (cdp, appName, args, action) => {
    const r = await cdp.executeJS(String(args.js || "document.body.innerText"));
    return `✅ ${appName} [${action} via CDP]: ${String(r).slice(0, 4000)}`;
  },
  js: null, // alias of execute_js — wired below (keeps table order readable)
  get_text: async (cdp, appName, args, action) => {
    const r = await cdp.getText();
    return `✅ ${appName} [${action} via CDP]: ${String(r).slice(0, 8000)}`;
  },
  get_html: async (cdp, appName, args, action) => {
    const r = await cdp.getHTML();
    return `✅ ${appName} [${action} via CDP]: ${String(r).slice(0, 8000)}`;
  },
  navigate: async (cdp, appName, args) => {
    const r = await cdp.navigate(String(args.url || "https://google.com"));
    if (r && r.ok === false) return `[CDP navigate error] ${r.error}`;
    return `✅ ${appName} [navigate via CDP] (active tab): ${args.url}`;
  },
  new_tab: async (cdp, appName, args) => {
    if (typeof cdp.newTab !== "function") return null;
    const r = await cdp.newTab(String(args.url || "https://google.com"));
    return r && r.ok === false ? `[CDP new_tab error] ${r.error}` : `✅ ${appName} [new_tab via CDP]: ${args.url}`;
  },
  handle_modal: async (cdp, appName, args) => {
    if (typeof cdp.handleModal !== "function") return null;
    const r = await cdp.handleModal(String(args.action || "read"), String(args.match || ""));
    return r && r.ok === false ? `[CDP handle_modal error] ${r.error}` : String(r);
  },
  click: async (cdp, appName, args) => {
    if (typeof cdp.click !== "function") return null;
    const sel = String(args.selector || args.text || "");
    if (!sel)
      return '[CDP click] missing "selector" - pass a CSS selector, e.g. {action:"click", selector:"button.submit"}';
    const r = await cdp.click(sel);
    return _okOr(r, () => `✅ ${appName} [click via CDP]: ${sel}`, "click", "element not found");
  },
  click_at: async (cdp, appName, args) => {
    if (typeof cdp.clickAt !== "function") return null;
    const r = await cdp.clickAt(args.x, args.y);
    return _okOr(r, () => `✅ ${appName} [click_at via CDP]: (${args.x}, ${args.y})`, "click_at");
  },
  type: async (cdp, appName, args) => {
    if (typeof cdp.type !== "function") return null;
    const sel = String(args.selector || "");
    const txt = String(args.text == null ? "" : args.text);
    if (!sel)
      return '[CDP type] missing "selector" - pass a CSS selector, e.g. {action:"type", selector:"input[name=q]", text:"hello"}';
    const r = await cdp.type(sel, txt);
    return _okOr(r, () => `✅ ${appName} [type via CDP]: "${txt.slice(0, 80)}" -> ${sel}`, "type", "element not found");
  },
  screenshot: async (cdp, appName, args) => {
    if (typeof cdp.screenshot !== "function") return null;
    const r = await cdp.screenshot();
    return _okOr(
      r,
      () => `✅ ${appName} [screenshot via CDP]: captured (base64 PNG ${String((r && r.screenshot) || "").length} chars)`,
      "screenshot",
    );
  },
  get_page_representation: async (cdp, appName, args) => {
    if (typeof cdp.getPageRepresentation !== "function") return null;
    const r = await cdp.getPageRepresentation();
    return _okOr(
      r,
      () =>
        `✅ ${appName} [page representation via CDP]:\n${String(r && (r.text || (r.representation && r.representation.text) || "")).slice(0, 12000)}`,
      "page representation",
    );
  },
  get_page: null, // alias of get_page_representation — wired below
  click_by_ref: async (cdp, appName, args) => {
    if (typeof cdp.clickByRef !== "function") return null;
    const r = await cdp.clickByRef(String(args.ref || args.text || ""));
    return _okOr(r, () => `✅ ${appName} [click_by_ref via CDP]: ${args.ref || args.text}`, "click_by_ref");
  },
  tab_list: async (cdp, appName, args) => {
    // [W2-MULTIWINDOW] Prefer window-grouped view when available: the agent
    // sees which window holds which login instead of one flat list.
    if (typeof cdp.listWindows === "function") {
      const r = await cdp.listWindows();
      if (r && r.ok !== false) {
        const winLines = (r.windows || []).map((w) => {
          const tabLines = (w.tabs || []).map(
            (t) => `${t.active ? "▶" : " "} [w${w.window}:t${t.index}] ${t.title || "(untitled)"} — ${t.url || ""}`,
          );
          return `Window ${w.window} (${w.tabCount} tab${w.tabCount === 1 ? "" : "s"}):\n${tabLines.join("\n")}`;
        });
        return `✅ ${appName} [tab_list via CDP]: ${(r.windows || []).length} window(s)\n${winLines.join("\n")}`;
      }
    }
    if (typeof cdp.listTabs !== "function") return null;
    const r = await cdp.listTabs();
    if (!r || r.ok === false) return `[CDP tab_list error] ${(r && r.error) || "failed"}`;
    const lines = (r.tabs || []).map(
      (t) => `${t.active ? "▶" : " "} [${t.index}] ${t.title || "(untitled)"} — ${t.url || ""}`,
    );
    return `✅ ${appName} [tab_list via CDP]: ${(r.tabs || []).length} tab(s)\n${lines.join("\n")}`;
  },
  tab_switch: async (cdp, appName, args) => {
    if (typeof cdp.setActiveTab !== "function") return null;
    const which = args.tabId != null ? args.tabId : args.index != null ? args.index : args.tab;
    const r = await cdp.setActiveTab(which);
    return _okOr(r, () => `✅ ${appName} [tab_switch via CDP]: now on "${r.title || ""}" — ${r.url || ""}`, "tab_switch");
  },
  type_by_ref: async (cdp, appName, args) => {
    if (typeof cdp.typeByRef !== "function") return null;
    const r = await cdp.typeByRef(String(args.ref || ""), String(args.text == null ? "" : args.text));
    return _okOr(r, () => `✅ ${appName} [type_by_ref via CDP]: ${args.ref}`, "type_by_ref");
  },
};

// Alias wiring (kept explicit so the table reads in dispatch order):
CDP_ACTIONS.js = CDP_ACTIONS.execute_js;
CDP_ACTIONS.get_page = CDP_ACTIONS.get_page_representation;

module.exports = { CDP_ACTIONS };
