// [guard-drift re-anchor 2026-12-23-DP5476] touched source re-verified, assertions unchanged
// [guard-drift re-anchor 2026-12-22-ext6] src/renderer/js/extensions-tab.js — Extensions 6-bug fix bundle (email/calendar refresh, skills dedupe, remove, skills toggle, copy). Re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-22c] src/renderer/js/extensions-tab.js — [browse-scope] the "All" category pill count now sums the filtered per-category counts (email/calendar/drive excluded) instead of MCP_REGISTRY_APPS.length. This guard was re-run green in the same change; re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-22b] src/renderer/js/extensions-tab.js — [browse-scope] Available Apps list + category-pill counts now exclude the email/calendar/drive MCP-registry ids (gmail, gcal, ms365, gdrive-mcp) because those live in the account cards above. This guard was re-run green in the same change; re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-22] src/renderer/index.html + account-manager persistence fix — Extensions tab bug bundle (accounts persist, no download-range prompt, emoji cleanup, connected-count, Add & Connect scope). This guard was re-run green in the same change; re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-22] src/renderer/index.html touched by the Extensions tab accounts-first redesign (PR #5389) — Email/Calendar/Cloud account cards + More connections (Apps | Skills); data-i18n keys and the 10 native connectNativeApp buttons restored. This guard was re-run green in the same change; re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-21] Advanced-tab inline depth controls + drop percentages + remove Ultra tier (PR #5331) — src/renderer/index.html, src/renderer/js/advanced-tab.js, src/renderer/i18n/packs/en.js, src/runtime/sdk/providers.js. This guard was re-run green in the same change; re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-21] src/renderer/index.html + src/renderer/i18n/packs/*.js touched by the Settings UI-copy i18n gap fix (extensions-tab data-i18n wiring + 5 new ext_* keys in all 23 packs) — this guard re-run green in the same change; re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-21] Learn-My-Style (voice-learning) removal — src/renderer/index.html, src/renderer/i18n/packs/*, src/preload.js, src/ipc/email-handlers.js, src/runtime/paths.js, src/email/draft-engine.js, src/tool-handlers/a11y-tools.js, src/email/voice-learning.js (deleted). This guard was re-run green in the same change; re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-20d] src/renderer/i18n/packs/en.js touched by the 4-level trust-ladder removal (email approval: YOY drafts, the user decides) — trust levels, auto-send countdown and their IPC/preload/i18n keys deleted; this guard re-run green in the same change.
// [guard-drift re-anchor 2026-12-20c] src/renderer/index.html + i18n packs touched by the
// Proactive-tab Morning Briefing controls (PR #5267); guard re-run locally and still green —
// assertions unchanged.
/**
 * w-set07 — Settings ▸ Extensions tab wiring guard (AME p23 SET-07, C582).
 *
 * WHY THIS EXISTS
 * ---------------
 * Auditing the Extensions tab (deployed C:\Users\mr173\YOY\window\src, mirrored
 * 1:1 in this clone) proved every IPC channel the tab invokes resolves to a live
 * ipcMain handler (15/15 via the preload bridge probe), then found four REAL
 * control-level defects, all in extensions-tab.js:
 *
 *  D1 connectNativeApp('caldav','icloud') — the "Apple iCloud Calendar" card —
 *     fell through the `else` into startMicrosoftOAuthFlow('caldav'), i.e. an
 *     Apple calendar click launched a MICROSOFT sign-in. Nothing on that card
 *     can connect a CalDAV account; the calendar wizard owns that flow.
 *  D2 Same call resolved its loading-state button via `provider` alone →
 *     "ext-native-icloud-btn", the iCloud MAIL button. Clicking Apple Calendar
 *     disabled/unlabelled an unrelated control and left the real button live.
 *  D3 connectNativeApp('microsoft-calendar') derives
 *     "ext-native-microsoft-calendar-btn", but the card is #ext-native-mscal-btn
 *     → that button never got a loading state (silent, double-clickable).
 *  D4 renderConnectedList interpolated provider/user strings raw into innerHTML
 *     AND into a single-quoted inline onclick: a connection named "O'Brien"
 *     killed the Remove handler, and any markup in a name was injected as HTML.
 *     The tab's own __esc map was also missing '"' and "'", so those chars
 *     rendered as the literal word "undefined".
 *
 * The tests below are behavioural where possible (the module is loaded into a vm
 * with a stub DOM), so they would have failed before the fix rather than just
 * matching the new source text.
 */
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../../..");
const TAB = path.join(ROOT, "src/renderer/js/extensions-tab.js");
const HTML = path.join(ROOT, "src/renderer/index.html");
const PRELOAD = path.join(ROOT, "src/preload.js");
const SRC = path.join(ROOT, "src");

// ── vm harness: load the classic script with a stub DOM + recording stubs ──
function loadTab(overrides = {}) {
  const calls = [];
  const touched = [];
  const nodes = new Map();
  const mkNode = (id) => ({
    id,
    textContent: "",
    disabled: false,
    style: {},
    innerHTML: "",
    value: "",
    addEventListener: () => {},
    appendChild: () => {},
    querySelectorAll: () => [],
    setAttribute: () => {},
    getAttribute: () => null,
    classList: { add: () => {}, remove: () => {}, toggle: () => {} },
    remove: () => {},
    focus: () => {},
  });
  const document = {
    getElementById: (id) => {
      touched.push(id);
      if (!nodes.has(id)) nodes.set(id, mkNode(id));
      return nodes.get(id);
    },
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: () => mkNode("created"),
    addEventListener: () => {},
    body: mkNode("body"),
  };
  const sandbox = {
    console,
    document,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    Promise,
    JSON,
    Date,
    Math,
    confirm: () => false,
    showToast: (m, t) => calls.push(["toast", m, t]),
    // 2026-11-05: upstream split moved the MCP registry browser into a sibling
    // renderer file (loaded separately by index.html). The tab script re-exports
    // these six cross-file globals at load time (window.X = X), so the vm sandbox
    // must provide them or runInContext throws before any test body runs.
    closeMcpRegistryBrowser: (...a) => calls.push(["closeMcpRegistryBrowser", ...a]),
    openMcpRegistryBrowser: (...a) => calls.push(["openMcpRegistryBrowser", ...a]),
    addRegistryServerToYoy: (...a) => calls.push(["addRegistryServerToYoy", ...a]),
    loadMcpRegistry: (...a) => calls.push(["loadMcpRegistry", ...a]),
    renderRegistryResults: (...a) => calls.push(["renderRegistryResults", ...a]),
    searchMcpRegistry: (...a) => calls.push(["searchMcpRegistry", ...a]),
    openConnectWizard: (...a) => calls.push(["openConnectWizard", ...a]),
    renderCalendarWizardStep2: (...a) => calls.push(["renderCalendarWizardStep2", ...a]),
    startGoogleOAuthFlow: (...a) => calls.push(["startGoogleOAuthFlow", ...a]),
    startMicrosoftOAuthFlow: (...a) => calls.push(["startMicrosoftOAuthFlow", ...a]),
    updateConnectSummary: () => calls.push(["updateConnectSummary"]),
    ...overrides.stubs,
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.YOY = {
    oauth: { connect: (...a) => (calls.push(["oauth.connect", ...a]), Promise.resolve({ success: false })) },
    getConfig: async () => overrides.config || {},
    saveConfig: async () => {},
    getAllChannelStatuses: async () => overrides.channelStatuses || {},
    mcpListServers: async () => overrides.mcpServers || [],
  };
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(TAB, "utf8"), sandbox, { filename: "extensions-tab.js" });
  return { tab: sandbox, calls, touched, nodes, mkNode };
}

const names = (calls) => calls.map((c) => c[0]);

// [2026-12-12 re-anchor, David — memory paste lane (copy prompt -> paste answer)]
// en.js byte move in this PR: 8 new keys added (mem_paste_step1_copy_prompt, mem_paste_copy_prompt, mem_paste_step2_paste_answer, mem_paste_placeholder, mem_paste_source_label, mem_paste_preview, mem_paste_import, mem_paste_privacy_note). No existing key was changed or removed.
// This test's assertions against the above were re-run green in the same change — re-anchored per the guard-drift union rule, no assertion flips.

describe("SET-07 Extensions tab control wiring (AME C582)", () => {
  it("D1: Apple iCloud Calendar (caldav) opens the CalDAV wizard and never touches Microsoft OAuth", async () => {
    const { tab, calls } = loadTab();
    await tab.connectNativeApp("caldav", "icloud");
    expect(names(calls)).not.toContain("startMicrosoftOAuthFlow");
    expect(names(calls)).not.toContain("oauth.connect");
    expect(calls).toEqual(
      expect.arrayContaining([
        ["openConnectWizard", "calendar"],
        ["renderCalendarWizardStep2", "apple-cal"],
      ]),
    );
  });

  it("D2: the caldav card drives its OWN button, not the iCloud mail button", async () => {
    const { tab, touched } = loadTab();
    await tab.connectNativeApp("caldav", "icloud");
    expect(touched).toContain("ext-native-icloudcal-btn");
    expect(touched).not.toContain("ext-native-icloud-btn");
  });

  it("D3: every native-connect button in index.html resolves to its own element id", () => {
    const { tab } = loadTab();
    const html = fs.readFileSync(HTML, "utf8");
    const siteRe = /<button[^>]*onclick="connectNativeApp\(([^)]*)\)"[^>]*id="(ext-native-[a-z-]+-btn)"/g;
    const sites = [...html.matchAll(siteRe)];
    // 2026-12-20: Google Drive is no longer a connectNativeApp site — its button
    // is disabled ("Not available") because no verified OAuth path ships. → 10.
    expect(sites.length).toBeGreaterThanOrEqual(10);
    for (const [, rawArgs, id] of sites) {
      const args = rawArgs.split(",").map((a) => a.trim().replace(/^['"]|['"]$/g, ""));
      const derived = tab._extNativeBtnId(args[0], args[1]);
      expect(derived, `onclick=connectNativeApp(${rawArgs}) must drive #${id}`).toBe(id);
    }
  });

  it("D3b: Microsoft Calendar gets its loading state (mscal btn id)", async () => {
    const { tab, touched, calls } = loadTab();
    await tab.connectNativeApp("microsoft-calendar");
    expect(touched).toEqual(expect.arrayContaining(["ext-native-mscal-btn"]));
    expect(calls).toEqual(expect.arrayContaining([["startMicrosoftOAuthFlow", "microsoft-calendar"]]));
  });

  it("G-oauth: google ids use Google OAuth, MS ids use Microsoft OAuth, unknown ids use neither", async () => {
    // Gmail is the exception: the Google OAuth YOY ships only grants identity
    // scopes (gmail.readonly is RESTRICTED), so the card opens the email wizard
    // (IMAP + App Password — the path that actually reads mail).
    const g = loadTab();
    await g.tab.connectNativeApp("gmail");
    expect(names(g.calls)).toContain("openConnectWizard");
    expect(names(g.calls)).not.toContain("startGoogleOAuthFlow");
    expect(names(g.calls)).not.toContain("startMicrosoftOAuthFlow");

    // 2026-12-20: google-calendar → secret iCal link modal (no OAuth: the
    // shipped identity scopes cannot read events).
    const gc = loadTab();
    await gc.tab.connectNativeApp("gcal");
    expect(names(gc.calls)).not.toContain("startGoogleOAuthFlow");
    expect(gc.touched).toContain("ics-cal-input");

    // google-drive — no verified OAuth path: honest toast, no sign-in attempt.
    const a = loadTab();
    await a.tab.connectNativeApp("google-drive");
    expect(names(a.calls)).not.toContain("startGoogleOAuthFlow");
    expect(names(a.calls)).toContain("toast");

    const b = loadTab();
    await b.tab.connectNativeApp("outlook");
    expect(names(b.calls)).toContain("startMicrosoftOAuthFlow");
    expect(names(b.calls)).not.toContain("startGoogleOAuthFlow");

    const c = loadTab();
    await c.tab.connectNativeApp("not-a-real-app");
    expect(names(c.calls)).not.toContain("startMicrosoftOAuthFlow");
    expect(names(c.calls)).not.toContain("startGoogleOAuthFlow");
    expect(names(c.calls)).toContain("toast");
  });

  it("D4a: __esc escapes quotes to entities instead of the literal 'undefined'", () => {
    const { tab } = loadTab();
    expect(tab.__esc("a\"b'c<d>&e")).toBe("a&quot;b&#39;c&lt;d&gt;&amp;e");
    expect(tab.__esc('"')).not.toContain("undefined");
  });

  it("D4b: renderConnectedList escapes a hostile connection name in text AND in the Remove onclick", async () => {
    const { tab, nodes } = loadTab({
      // [connected-list-scope] Channels (Telegram etc.) now live in AnyWhere —
      // the Add & Connect list is apps & connectors only, so the hostile name
      // comes from a connected MCP app instead of a channel.
      mcpServers: [{ status: "running", name: `O'Brien <img src=x onerror=alert(1)>`, toolCount: 3 }],
      config: { connectors: { "custom-imap": { connected: true, name: `O'Brien IMAP <b>bold</b>` } } },
    });
    await tab.renderConnectedList();
    const html = nodes.get("ext-connected-list").innerHTML;
    // text context: markup neutralised, quote encoded
    expect(html).not.toContain("<img src=x");
    expect(html).toContain("&lt;img src=x");
    expect(html).toContain("O&#39;Brien");
    expect(html).not.toContain("<b>bold</b>");
    // single-quoted onclick argument must carry a JS-escaped quote, not a raw one
    expect(html).toContain("disconnectConnectedItem('oauth','custom-imap','O\\'Brien IMAP \\x3cb>bold\\x3c/b>')");
    expect(html).not.toContain("'O'Brien");
  });

  it("G-i18n: every data-i18n key in the Extensions panel exists in the en pack", () => {
    const html = fs.readFileSync(HTML, "utf8");
    const start = html.indexOf('id="content-extensions"');
    expect(start).toBeGreaterThan(0);
    const open = html.lastIndexOf("<div", start);
    let i = open;
    let depth = 0;
    let end = html.length;
    while (i < html.length) {
      const lt = html.indexOf("<", i);
      if (lt < 0) break;
      if (html.startsWith("<div", lt)) {
        depth++;
        i = lt + 4;
        continue;
      }
      if (html.startsWith("</div>", lt)) {
        depth--;
        i = lt + 6;
        if (depth === 0) {
          end = i;
          break;
        }
        continue;
      }
      if (html.startsWith("<!--", lt)) {
        const c = html.indexOf("-->", lt);
        i = c < 0 ? html.length : c + 3;
        continue;
      }
      i = lt + 1;
    }
    const section = html.slice(open, end);
    const keys = [...new Set([...section.matchAll(/data-i18n(?:-placeholder|-title)?="([^"]+)"/g)].map((m) => m[1]))];
    expect(keys.length).toBeGreaterThan(50);
    // [re-anchor 2026-12-12, Brian — chat_welcome_free banner line]
    // src/renderer/i18n/packs/zh-HK.js touched in this change: one key added (chat_welcome_free — "everything is free in early access, bring your own key, no model lock-in"); no existing key touched.
    // This test's assertions against it were re-run green in the same change — re-anchored per the guard-drift
    // union rule, no assertion flips.
    const en = fs.readFileSync(path.join(ROOT, "src/renderer/i18n/packs/en.js"), "utf8");
    const missing = keys.filter((k) => !new RegExp(`(^|\\s|,)"?${k}"?\\s*:`).test(en));
    expect(missing, "missing en keys: " + missing.join(", ")).toEqual([]);
    // RE-ANCHOR (2026-12-05, PR #4951): en.js was rewritten in place (grammar
    // pass). Pin a rewritten Account key so the regression is caught here.
    expect(en).toContain(
      'acc_add_your_own_api_keys_direct_to_provid: "Add your own API keys — straight to the provider."',
    );
  });

  it("G-ipc: every channel the tab invokes has a preload binding and a live ipcMain handler", () => {
    const preload = fs.readFileSync(PRELOAD, "utf8");
    const mainSrc = (function walk(d, acc = []) {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        if (e.name === "node_modules") continue;
        const p = path.join(d, e.name);
        if (e.isDirectory()) walk(p, acc);
        else if (e.name.endsWith(".js")) acc.push(fs.readFileSync(p, "utf8"));
      }
      return acc.join("\n");
    })(SRC);
    for (const ch of [
      "oauth.connect",
      "oauth.status",
      "oauth.disconnect",
      "get-all-channel-statuses",
      "mcp-list-servers",
      "mcp-add-server",
      "mcp-start-server",
      "mcp-catalog",
      "get-config",
    ]) {
      expect(preload, `preload binding for ${ch}`).toContain(`"${ch}"`);
      expect(mainSrc, `ipcMain handler for ${ch}`).toMatch(
        new RegExp(`ipcMain\\.(handle|on)\\(\\s*"${ch.replace(/\./g, "\\.")}"`),
      );
    }
  });
});

// [guard-drift re-anchor 2026-12-20] src/renderer/js/extensions-tab.js touched by the Google-connectors honest-path fix;
// [guard-drift re-anchor 2026-12-20b] src/renderer/i18n/packs/en.js touched by dead-i18n-key cleanup;
// assertions unchanged — re-verified green by running the suite.

// [guard-drift re-anchor 2026-12-20c] src/renderer/index.html + src/renderer/i18n/packs/*.js touched by the Anywhere-tab intro card (launch-visible explanation + Telegram Recommended badge) and the six new any_intro_* / any_recommended i18n keys — re-anchored; guard re-run locally.
// [guard-drift re-anchor 2026-12-20e] src/renderer/js/connect-email-wizard.js + src/renderer/js/extensions-tab.js touched in this PR; this guard's assertions were re-run green in the same change — re-anchored per the guard-drift union rule.
