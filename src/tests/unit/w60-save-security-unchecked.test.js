// OPS/code-review:unchecked-ipc-residual — W60 case, failing-first.
// saveSecurity handler returns {success:false} on disk-write failure (config-store.js:483 returns,
// never throws). But security-safety.js:542 wraps the call in try/catch which only catches THROWN
// errors — so {success:false} resolves, the W60 catch never fires, and the UI shows "✓ Security saved".
// The user toggles Safe Mode, sees a green toast, restarts, and the toggle is gone. Worst-case
// silent data loss in the app (comment says so itself).
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import vm from "node:vm";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..", "..", "..");

// ── Static source contract (the exact defect, stated in code) ──────────────
const src = readFileSync(path.join(root, "src/renderer/js/security-safety.js"), "utf8");

describe("W60: saveSecurity must treat {success:false} as failure", () => {
  it("DEFECT STATED IN CODE: every saveSecurity call site is wrapped in assertIpcOk(await ...)", () => {
    expect(src).toContain('assertIpcOk(await window.YOY.saveSecurity(security), "security settings")');
  });

  it("order-agnostic: every `window.YOY.saveSecurity(` occurrence is assertIpcOk-wrapped", () => {
    const total = (src.match(/window\.YOY\.saveSecurity\s*\(/g) || []).length;
    const wrapped = (src.match(/assertIpcOk\(await window\.YOY\.saveSecurity\s*\(/g) || []).length;
    expect(total, "call sites exist").toBeGreaterThan(0);
    expect(wrapped, "all call sites wrapped").toBe(total);
  });

  // ── Behavioral: the EXACT failure contract, executed ──────────────────────
  it("behavioral: {success:false} triggers the error toast + early return; success proceeds", async () => {
    const require = createRequire(import.meta.url);
    const { assertIpcOk } = require(path.join(root, "src/renderer/js/ipc-result.js"));

    const calls = [];
    const listeners = {};
    const sandbox = {
      assertIpcOk, // mirrors production: ipc-result.js sets a top-level global, not just window.X
      console: { warn: () => {}, log: () => {}, error: () => {} },
      document: {
        getElementById: (id) => {
          const el = {
            "security-locked-mode": { checked: true },
            "agent-mode-consent": { checked: true },
          }[id];
          // _securityConfigFromDOM walks DOM — give it a stub returning toggles
          if (el) return el;
          return {
            checked: false,
            value: "",
            classList: { toggle() {}, add() {}, remove() {} },
            addEventListener() {},
            style: {},
            focus() {},
            scrollIntoView() {},
          };
        },
        addEventListener(type, fn) {
          listeners[type] = fn;
        },
      },
      window: {
        YOY: {
          saveSecurity: async (sec) => {
            calls.push(["saveSecurity", sec]);
            return { success: false, error: "EACCES: config.json unwritable" };
          },
          loadSecurity: async () => ({ voiceLanguage: "en-AU" }),
          qaLogEvent: async (name) => {
            calls.push(["qaLogEvent", name]);
            return { success: true };
          },
        },
        assertIpcOk,
      },
      showToast: (msg, kind) => calls.push(["toast", kind, msg]),
      _securityConfigFromDOM: (locked, lang) => ({
        lockedMode: locked,
        camera: true,
        voiceLanguage: lang,
      }),
      _invalidateTTSCache: () => calls.push(["tts-cache"]),
      syncAVChatroomState: () => calls.push(["syncAV"]),
      updateSecurityBanner: () => calls.push(["banner"]),
      setTimeout: (fn) => fn(),
      clearTimeout: () => {},
    };
    sandbox.window.document = sandbox.document;
    sandbox.globalThis = sandbox;

    vm.createContext(sandbox);
    vm.runInContext(src, sandbox, { filename: "security-safety.js" });

    const save = sandbox.window.saveSecurity || sandbox.saveSecurity;
    expect(typeof save).toBe("function");

    // 1. Failure path: save returns {success:false} → must toast ERROR and NOT proceed
    calls.length = 0;
    await save(undefined, { silent: true });
    const kinds = calls.map((c) => c[0]);
    expect(calls.find((c) => c[0] === "saveSecurity")).toBeTruthy(); // call happened
    const errToast = calls.find((c) => c[0] === "toast" && c[1] === "error");
    expect(errToast, "must show error toast on {success:false}").toBeTruthy();
    expect(errToast[2]).toContain("NOT saved");
    expect(kinds, "must NOT log settings_saved nor show success banner").not.toContain("qaLogEvent");
    expect(kinds).not.toContain("syncAV"); // success-side effects must not run
    expect(kinds).not.toContain("banner"); // banner refresh implies success path

    // 2. Success path: {success:true} → proceeds to success-side effects, no error toast
    sandbox.window.YOY.saveSecurity = async (sec) => {
      calls.push(["saveSecurity", sec]);
      return { success: true };
    };
    calls.length = 0;
    await save(undefined, { silent: true });
    const kinds2 = calls.map((c) => c[0]);
    expect(calls.find((c) => c[0] === "toast" && c[1] === "error")).toBeUndefined();
    expect(kinds2).toContain("syncAV"); // success side-effects still fire
  });
});

// [2026-12-13 re-anchor, Grace — app-control single-permission gate] App control now follows ONE
// permission: security.desktopAutomation (appControl: daOn). The old rule required BOTH desktop
// automation AND softwareControlApps, which left a fresh install — configs carry no appControl key —
// permanently dormant with zero log output. Pinned so it cannot regress.
it("app control derives from desktopAutomation alone (no third switch)", () => {
  const fsx = require("fs");
  const pth = require("path");
  const src = fsx.readFileSync(pth.join(__dirname, "..", "..", "renderer", "js", "security-safety.js"), "utf8");
  expect(src).toContain("appControl: daOn,");
  expect(src).not.toContain("appControl: daOn && scOn,");
});

// [guard-drift re-anchor 2026-12-19] src/renderer/js/security-safety.js touched by the Security-tab MCP switch removal;
// assertions unchanged — re-verified green by running the suite.

// [guard-drift re-anchor 2026-12-20] src/renderer/js/security-safety.js touched by the F1 window-export fix (onSoftwareControlToggle);
// assertions unchanged — re-verified green by running the suite.
// [guard-drift re-anchor 2026-12-20g] src/renderer/index.html + src/renderer/js/security-safety.js touched by the security-banner copy fix (PR #5269); this guard's assertions were re-run green in the same change — re-anchored per the guard-drift union rule.
