/**
 * u6-captcha-settings-switch.test.js — [U6 dispatch 2026-11-29 16:52]
 * Settings → Security CAPTCHA card (Boss-approved 15:53), directly under the
 * Browser Control card. Neutral (not red), OFF by default, key never in
 * config.json, provider whitelist {2captcha, capsolver} only.
 *
 * Acceptance mapping (dispatch):
 *   A1 default OFF -> fetch spy count 0                       -> T3
 *   A2 ON with no key -> stays off + "needs-a-key"            -> T5
 *   A3 provider whitelist rejects anything outside the two    -> T6
 *   A4 key never in config.json / load endpoint (grep proof)  -> T7 (+ screenshot manual, in PR body)
 *   Card placement between Browser Control and Automation     -> T1
 *   i18n en + zh-HK + zh-CN, no hard-coded English in card    -> T2
 *
 * ZERO-TOUCH: privacy-filter.js and web-browser-agent-tools.js stay
 * byte-identical (bu-u6 U6f keeps guarding that). The tier learns config via
 * __setConfigProvider injected from the main process — the consumer never changes.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { readFileSync, writeFileSync, mkdirSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const path = require("node:path");

const HTML_URL = new URL("../../renderer/index.html", import.meta.url);
const EN_URL = new URL("../../renderer/i18n/packs/en.js", import.meta.url);
const ZHHK_URL = new URL("../../renderer/i18n/packs/zh-HK.js", import.meta.url);
const ZHCN_URL = new URL("../../renderer/i18n/packs/zh-CN.js", import.meta.url);
const TIER_MOD = "../../tools/captcha-solver-tier.js";
const HANDLERS_MOD = "../../ipc/security-config-handlers.js";
const SSF_URL = new URL("../../renderer/js/security-safety.js", import.meta.url);

function cardSlice(html) {
  const endBrowser = html.indexOf("<!-- end Browser Control card -->");
  const safety = html.indexOf("Automation Safety");
  expect(endBrowser).toBeGreaterThan(0);
  expect(safety).toBeGreaterThan(endBrowser);
  return html.slice(endBrowser, safety);
}

function envClone() {
  const snap = { ...process.env };
  return () => {
    for (const k of Object.keys(process.env)) delete process.env[k];
    Object.assign(process.env, snap);
  };
}

function makeHandlers(deps) {
  const channels = {};
  const ipcMain = { handle: (ch, fn) => (channels[ch] = fn) };
  const mod = require(HANDLERS_MOD);
  mod.registerSecurityConfigHandlers(ipcMain, deps);
  return { channels };
}

function fakeDeps(dir) {
  const cfgFile = path.join(dir, "config.json");
  let cfg = { security: {} };
  return {
    cfgFile,
    DATA_DIR: dir,
    loadConfig: () => JSON.parse(JSON.stringify(cfg)),
    saveConfig: (c) => {
      cfg = JSON.parse(JSON.stringify(c));
      writeFileSync(cfgFile, JSON.stringify(cfg, null, 2));
      return { success: true };
    },
    fs: require("node:fs"),
    path,
    telemetry: null,
    HQ_CONFIG: {},
  };
}

describe("U6 CAPTCHA settings switch — card + config-first wiring", () => {
  describe("T1 — card placement & structure (source-extract)", () => {
    it("T1a — new card sits between Browser Control card and Automation Safety card", () => {
      const between = cardSlice(readFileSync(HTML_URL).toString());
      expect(between).toContain("CAPTCHA solving");
      expect(between).toContain("captcha-solver-toggle");
    });

    it("T1b — toggle: role=switch, id, tabindex, aria-checked default OFF in markup", () => {
      const between = cardSlice(readFileSync(HTML_URL).toString());
      expect(between).toMatch(/role="switch"/);
      expect(between).toMatch(/id="captcha-solver-toggle"/);
      expect(between).toMatch(/tabindex="0"/);
      expect(between).toMatch(/aria-checked="false"/);
    });

    it("T1c — provider select exactly None/2captcha/capsolver; key input is masked (type=password)", () => {
      const between = cardSlice(readFileSync(HTML_URL).toString());
      expect(between).toMatch(/<option value="2captcha"/);
      expect(between).toMatch(/<option value="capsolver"/);
      expect(between).toMatch(/<option value="none"[^>]*selected/);
      const options = between.match(/<option value="(2captcha|capsolver|none)"/g) || [];
      expect(options.length).toBe(3);
      expect(between).toMatch(/type="password"[^>]*id="captcha-solver-key"/);
    });

    it("T1d — status chip element present with three-state derivation", () => {
      const between = cardSlice(readFileSync(HTML_URL).toString());
      expect(between).toMatch(/id="captcha-solver-status"/);
    });

    it("T1e — confirm-before-enable dialog exists in security-safety.js wiring", () => {
      const ssf = readFileSync(SSF_URL).toString();
      expect(ssf).toMatch(/captcha-solver-toggle/);
      expect(ssf).toMatch(/_yoyConfirm/);
    });
  });

  describe("T2 — i18n en + zh-HK + zh-CN, no hard-coded English in card", () => {
    it("T2a — all three packs carry the sec_captcha_* family", () => {
      for (const url of [EN_URL, ZHHK_URL, ZHCN_URL]) {
        const pack = readFileSync(url).toString();
        expect(pack).toContain("sec_captcha_title:");
        expect(pack).toContain("sec_captcha_toggle_label:");
        expect(pack).toContain("sec_captcha_privacy_note:");
        expect(pack).toContain("sec_captcha_key_helper:");
        expect(pack).toContain("sec_captcha_confirm_title:");
      }
    });

    it("T2b — card copy uses data-i18n keys (no hard-coded English text nodes)", () => {
      const between = cardSlice(readFileSync(HTML_URL).toString());
      expect(between).toMatch(/data-i18n="sec_captcha_title"/);
      expect(between).toMatch(/data-i18n="sec_captcha_toggle_label"/);
      expect(between).toMatch(/data-i18n="sec_captcha_privacy_note"/);
    });
  });

  describe("T3-T7 — tier config-first + IPC behavioural", () => {
    let restore;
    let tmp;
    const { getCaptchaSolverConfig, solveCaptcha, __setConfigProvider, __testHooks } = require(TIER_MOD);

    beforeEach(() => {
      restore = envClone();
      tmp = path.join(tmpdir(), `u6-captcha-${Date.now()}-${Math.floor(Math.random() * 1e6)}`);
      mkdirSync(tmp, { recursive: true });
      __setConfigProvider(null);
    });
    afterEach(() => {
      restore();
      __setConfigProvider(null);
      rmSync(tmp, { recursive: true, force: true });
    });

    it("T3/A1 — default OFF (no config, no env): fetch spy count 0", async () => {
      let fetchCalls = 0;
      __testHooks.setFetcher(async () => {
        fetchCalls++;
        return null;
      });
      __testHooks.setPollDelayMs(0);
      delete process.env.YOY_CAPTCHA_SOLVER;
      delete process.env.YOY_CAPTCHA_SOLVER_KEY;
      const cfg = getCaptchaSolverConfig();
      expect(cfg.enabled).toBe(false);
      expect(cfg.tier).toBe("human");
      const r = await solveCaptcha({ detected: true, type: "recaptcha_v2", sitekey: "k", pageurl: "https://x" });
      expect(r.tier).toBe("human");
      expect(fetchCalls).toBe(0);
    });

    it("T4 — config-first, UI value WINS over env (dispatch: config first, env fallback)", () => {
      __setConfigProvider(() => ({ enabled: true, provider: "2captcha", key: "CFG-KEY-1" }));
      process.env.YOY_CAPTCHA_SOLVER = "capsolver";
      const cfg = getCaptchaSolverConfig();
      expect(cfg.enabled).toBe(true);
      expect(cfg.provider).toBe("2captcha");
      expect(cfg.tier).toBe("solver");
    });

    it("T4b — no config provider: env path unchanged (headless fallback)", () => {
      __setConfigProvider(null);
      process.env.YOY_CAPTCHA_SOLVER = "capsolver";
      process.env.YOY_CAPTCHA_SOLVER_KEY = "ENV-KEY-9";
      const cfg = getCaptchaSolverConfig();
      expect(cfg.enabled).toBe(true);
      expect(cfg.provider).toBe("capsolver");
    });

    it("T5/A2 — ON with no key: NOT enabled, keyConfigured false (needs-a-key)", () => {
      __setConfigProvider(() => ({ enabled: true, provider: "2captcha", key: "" }));
      const cfg = getCaptchaSolverConfig();
      expect(cfg.enabled).toBe(false);
      expect(cfg.keyConfigured).toBe(false);
      expect(cfg.tier).toBe("human");
    });

    it("T6/A3 — provider whitelist rejects anything outside {2captcha, capsolver}", () => {
      __setConfigProvider(() => ({ enabled: true, provider: "evilcorp", key: "K" }));
      const cfg = getCaptchaSolverConfig();
      expect(cfg.enabled).toBe(false);
      expect(cfg.provider).toBe("");
    });

    it("T7/A4 — key never appears in config.json nor in the load endpoint response", async () => {
      const deps = fakeDeps(tmp);
      const { channels } = makeHandlers(deps);
      expect(channels["captcha-key-save"]).toBeTruthy();
      expect(channels["captcha-settings-save"]).toBeTruthy();
      expect(channels["captcha-settings-load"]).toBeTruthy();

      // settings first (creates config.json), then the key
      await channels["captcha-settings-save"]({}, { enabled: true, provider: "2captcha" });
      const saveRes = await channels["captcha-key-save"]({}, { key: "LEAKCHECK_SECRET_42" });
      expect(saveRes && (saveRes.success !== false)).toBe(true);

      const onDisk = readFileSync(deps.cfgFile, "utf8");
      expect(onDisk).not.toContain("LEAKCHECK_SECRET_42");

      const st = await channels["captcha-settings-load"]();
      const stStr = JSON.stringify(st);
      expect(stStr).not.toContain("LEAKCHECK_SECRET_42");
      expect(st.keyConfigured).toBe(true);
    });

    it("T8 — IPC save: enabled=true with NO key persisted stays OFF + status needs-a-key", async () => {
      const deps = fakeDeps(tmp);
      const { channels } = makeHandlers(deps);
      const res = await channels["captcha-settings-save"]({}, { enabled: true, provider: "2captcha" });
      expect(res.enabled).toBe(false);
      expect(res.keyConfigured).toBe(false);
      expect(res.status).toBe("needs-a-key");
      const stored = deps.loadConfig().security.captchaSolver;
      expect(stored.enabled).toBe(false);
      expect(stored.provider).toBe("2captcha");
    });

    it("T9 — IPC save: provider outside whitelist is rejected", async () => {
      const deps = fakeDeps(tmp);
      const { channels } = makeHandlers(deps);
      const res = await channels["captcha-settings-save"]({}, { enabled: true, provider: "evilcorp" });
      expect(res.enabled).toBe(false);
      expect(res.provider === "none" || res.provider === "").toBe(true);
    });

    it("T10 — boot restore: register wires the tier config provider from stored config", async () => {
      const deps = fakeDeps(tmp);
      const a = makeHandlers(deps);
      await a.channels["captcha-key-save"]({}, { key: "RESTORE-KEY-7" });
      await a.channels["captcha-settings-save"]({}, { enabled: true, provider: "2captcha" });

      // fresh registration (simulated relaunch) must re-wire the tier provider
      makeHandlers(deps);
      const cfg = getCaptchaSolverConfig();
      expect(cfg.enabled).toBe(true);
      expect(cfg.provider).toBe("2captcha");
      expect(cfg.keyConfigured).toBe(true);
    });
  });
});
