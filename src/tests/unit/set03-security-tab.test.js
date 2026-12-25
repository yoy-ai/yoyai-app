/**
 * SET-03 guard — Settings → Security tab (p23-settings-audit)
 *
 * Locks the defect found in this audit and the wiring proof around it:
 *
 *  1. LOAD IS NOT AN EDIT. loadSecuritySettings() restores persisted state into
 *     the DOM; it called selectBrowserTier() → autoSaveSecurity() → save-security
 *     + desktop-safety:update-config and popped "✓ Security saved" every time the
 *     user merely OPENED Settings → Security while AI Agent Mode was on. (AME C582)
 *  2. The auto-save path still writes when the user actually edits (anti-neuter —
 *     the fix must not be "delete auto-save").
 *  3. Every inline handler in the tab resolves to a function defined/exported by
 *     the renderer (no dead controls).
 *  4. Every data-i18n key used by the tab exists in the en pack (no raw keys).
 *  5. The three automation-safety push events are subscribed by this file.
 */
import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";
import vm from "vm";
import { createRequire } from "node:module";

const SRC = path.join(process.cwd(), "src");
const RENDERER = path.join(SRC, "renderer");
const TAB_FILE = path.join(RENDERER, "js", "security-safety.js");

// Mirrors production load order: index.html loads js/ipc-result.js BEFORE js/security-safety.js,
// so the bare assertIpcOk(...) calls in the tab file resolve against the page global. The sandbox
// must provide the same identifier or every save path dies in a ReferenceError before it saves
// (the exact 3-red regression Eric gated this PR on).
const require = createRequire(import.meta.url);
const { assertIpcOk } = require(path.join(RENDERER, "js", "ipc-result.js"));

const UNLOCKED = {
  lockedMode: false,
  browserControl: true,
  browserMode: "isolated",
  fileAccess: true,
  desktopAutomation: false,
  softwareControlApps: false,
  shell: false,
  mcpPlugins: false,
  microphone: true,
  camera: false,
  requirePcConfirmation: true,
  minActionDelayMs: 500,
  mouseFightDetection: true,
  voiceLanguage: "en-AU",
};

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** Minimal DOM element stub — enough for the security tab's restore path. */
function makeEl(id) {
  return {
    id,
    checked: false,
    value: "",
    textContent: "",
    dataset: {},
    style: {},
    files: [],
    classList: { add() {}, remove() {}, toggle() {} },
    addEventListener() {},
    scrollIntoView() {},
    focus() {},
    closest() {
      return null;
    },
  };
}

/**
 * Execute the real renderer file in a VM with a fake DOM + recording bridge.
 * Returns the element map and every write the file attempted.
 */
function boot(security) {
  const els = new Map();
  const saves = [];
  const safetyCfg = [];
  const toasts = [];
  const subscribed = [];

  const document = {
    readyState: "complete",
    getElementById(id) {
      if (!els.has(id)) els.set(id, makeEl(id));
      return els.get(id);
    },
    querySelector() {
      return null;
    },
    querySelectorAll() {
      return [];
    },
    addEventListener() {},
    createElement() {
      return makeEl("created");
    },
    body: { appendChild() {}, classList: { add() {}, remove() {} } },
  };

  const win = {
    document,
    console: { log() {}, warn() {}, error() {} },
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    addEventListener() {},
    removeEventListener() {},
    localStorage: { getItem: () => null, setItem() {} },
    navigator: { language: "en-AU" },
    YOY: {
      loadSecurity: async () => ({ ...security }),
      saveSecurity: async (payload) => {
        saves.push(payload);
        return { ok: true };
      },
      desktopSafetyUpdateConfig: async (cfg) => {
        safetyCfg.push(cfg);
        return { ok: true };
      },
      resetApprovedTools: async () => ({ clearedPermanent: 2, clearedSession: 1 }),
      qaLogEvent: async () => ({}),
      onAutomationSafetyPaused: (cb) => {
        subscribed.push("paused");
        cb({ reason: "test" });
      },
      onAutomationSafetyResumed: (cb) => {
        subscribed.push("resumed");
        cb({ reason: "test" });
      },
      onAutomationSafetyAborted: (cb) => {
        subscribed.push("aborted");
        cb({ reason: "test" });
      },
    },
  };
  win.window = win;

  const sandbox = {
    window: win,
    document,
    console: win.console,
    assertIpcOk, // production global from ipc-result.js (index.html loads it before this tab file)
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    navigator: win.navigator,
    localStorage: win.localStorage,
    showToast: (msg) => toasts.push(msg),
    flashSaveButton() {},
    addMessage() {},
    _invalidateTTSCache() {},
    syncAVChatroomState() {},
  };

  new vm.Script(fs.readFileSync(TAB_FILE, "utf8"), { filename: TAB_FILE }).runInNewContext(sandbox, { timeout: 5000 });

  return { els, saves, safetyCfg, toasts, subscribed, win };
}

describe("SET-03 — Settings → Security: loading the tab must not persist", () => {
  it("loadSecuritySettings() writes nothing and shows no toast (AME C582)", async () => {
    const b = boot(UNLOCKED);
    await b.win.loadSecuritySettings();
    await wait(900); // outlives the 600ms auto-save debounce

    expect(b.saves).toEqual([]);
    expect(b.toasts).toEqual([]);
    // The one main-process call on load is the intentional safety-engine resync.
    expect(b.safetyCfg.length).toBe(1);
  });

  it("still persists when the user actually edits a capability (anti-neuter)", async () => {
    const b = boot(UNLOCKED);
    await b.win.loadSecuritySettings();

    b.els.get("security-locked-mode").checked = false;
    b.els.get("agent-mode-consent").checked = true;
    b.els.get("file-access").checked = false; // the user turns PC file access OFF
    b.win.autoSaveSecurity();
    await wait(900);

    expect(b.saves.length).toBe(1);
    expect(b.saves[0].lockedMode).toBe(false);
    expect(b.saves[0].fileAccess).toBe(false);
  });

  it("debounces a burst of edits into a single write", async () => {
    const b = boot(UNLOCKED);
    await b.win.loadSecuritySettings();
    b.els.get("agent-mode-consent").checked = true;

    b.win.autoSaveSecurity();
    b.win.autoSaveSecurity();
    b.win.autoSaveSecurity();
    await wait(900);

    expect(b.saves.length).toBe(1);
  });

  it("quickLockAll() persists lockedMode:true even with consent cleared", async () => {
    const b = boot(UNLOCKED);
    b.win.quickLockAll();
    await wait(900);

    expect(b.saves.length).toBe(1);
    expect(b.saves[0].lockedMode).toBe(true);
    expect(b.saves[0].fileAccess).toBe(false);
    expect(b.saves[0].browserControl).toBe(false);
  });

  it("subscribes the three automation-safety push events", () => {
    const b = boot(UNLOCKED);
    expect(b.subscribed.sort()).toEqual(["aborted", "paused", "resumed"]);
  });
});

// ── static wiring: nothing on the tab is a dead control ──
const TAB_START = 'id="content-security"';
const JS_KEYWORDS = new Set([
  "if",
  "for",
  "while",
  "switch",
  "return",
  "typeof",
  "function",
  "catch",
  "new",
  "await",
  "parseInt",
  "String",
  "Number",
  "encodeURIComponent",
]);

function tabHtml() {
  const lines = fs.readFileSync(path.join(RENDERER, "index.html"), "utf8").split(/\r?\n/);
  const start = lines.findIndex((l) => l.includes(TAB_START));
  expect(start).toBeGreaterThan(-1);
  let depth = 0;
  for (let i = start; i < lines.length; i++) {
    depth += (lines[i].match(/<div\b/g) || []).length - (lines[i].match(/<\/div>/g) || []).length;
    if (i > start && depth === 0) return lines.slice(start, i + 1).join("\n");
  }
  throw new Error("unterminated content-security block");
}

describe("SET-03 — every control on the Security tab is wired", () => {
  const html = tabHtml();

  it("resolves every inline handler to a renderer definition", () => {
    const js = fs
      .readdirSync(path.join(RENDERER, "js"))
      .filter((f) => f.endsWith(".js"))
      .map((f) => fs.readFileSync(path.join(RENDERER, "js", f), "utf8"))
      .join("\n");

    const defined = new Set();
    for (const m of js.matchAll(/(?:^|\n)\s*(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(/g)) defined.add(m[1]);
    for (const m of js.matchAll(/window\.([A-Za-z_$][\w$]*)\s*=/g)) defined.add(m[1]);
    for (const m of js.matchAll(
      /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:function|\([^)]*\)\s*=>)/g,
    ))
      defined.add(m[1]);

    const called = new Set();
    for (const m of html.matchAll(/on(?:click|change|input|submit|keydown|keyup|blur|focus)\s*=\s*"([^"]+)"/g)) {
      for (const c of m[1].matchAll(/([A-Za-z_$][\w$]*)\s*\(/g)) {
        if (!JS_KEYWORDS.has(c[1])) called.add(c[1]);
      }
    }

    expect(called.size).toBeGreaterThan(10);
    const unresolved = [...called].filter((n) => !defined.has(n) && !html.includes(`function ${n}`));
    expect(unresolved).toEqual([]);
  });

  it("has an en-pack entry for every data-i18n key it uses", () => {
    const en = fs.readFileSync(path.join(RENDERER, "i18n", "packs", "en.js"), "utf8");
    const keys = new Map();
    en.split(/\r?\n/).forEach((line, i) => {
      const m = line.match(/^\s*([A-Za-z0-9_]+)\s*:(\s|$)/);
      if (m) keys.set(m[1], i + 1);
    });

    const used = [...new Set([...html.matchAll(/data-i18n="([^"]+)"/g)].map((m) => m[1]))];
    expect(used.length).toBeGreaterThan(50);
    expect(used.filter((k) => !keys.has(k))).toEqual([]);
  });
});

describe("SET-03b — the active banner reflects the RESTORED toggles (not a pre-restore snapshot)", () => {
  it("shows the real count instead of 'UNLOCKED — 0/5' after loadSecuritySettings()", async () => {
    // UNLOCKED fixture: fileAccess ✓ + browserControl ✓ = 2 of 5 capabilities on.
    // Before the fix the banner was only computed from onAgentModeConsentChange()
    // DURING the restore (capability checkboxes still false) and never again.
    const b = boot(UNLOCKED);
    await b.win.loadSecuritySettings();
    await wait(50);
    expect(b.els.get("security-active-status").textContent).toBe("ACTIVE — 2/5 tools on");
    expect(b.els.get("security-active-tools").textContent).toContain("Files");
    expect(b.els.get("security-active-tools").textContent).toContain("Browser");
  });

  it("with every capability ON reports 5/5 (the 'unlocked everything but it says 0/5' complaint)", async () => {
    const all = { ...UNLOCKED, desktopAutomation: true, softwareControlApps: true, shell: true };
    const b = boot(all);
    await b.win.loadSecuritySettings();
    await wait(50);
    expect(b.els.get("security-active-status").textContent).toBe("ACTIVE — 5/5 tools on");
  });
});
