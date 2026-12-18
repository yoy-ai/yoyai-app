/**
 * bu-u6-captcha-solver-tier.test.js — [BU-gap U6] G1 captcha solver tier.
 * BU mirror: repl/captcha.py — event-pump solver, solve window bounded 95s.
 * YOY today: browser-privacy-filter.js detectCaptcha + pause-modal handoff
 * (tier "human") works but has NO automated tier. Additive tier file ONLY —
 * privacy-filter.js and web-browser-agent-tools.js must remain byte-identical.
 *
 * Contract (env read at CALL time; all fail-open, never throws):
 *   getCaptchaSolverConfig()  — default OFF (tier "human")
 *   solveCaptcha(detection)   — OFF → {tier:"human",action:"pause-for-user"};
 *                               2captcha/capsolver + key → bounded submit/poll;
 *                               key NEVER appears in any return or log line
 */
import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);

const MOD = "../../tools/captcha-solver-tier.js";
const PF = "../../tools/browser-privacy-filter.js";
const WBT = "../../tools/web-browser-agent-tools.js";
const { statSync, readFileSync } = require("node:fs");

function envClone() {
  const snap = { ...process.env };
  return () => {
    for (const k of Object.keys(process.env)) delete process.env[k];
    Object.assign(process.env, snap);
  };
}

// byte-identity of the two hot files across the whole test run
const PF_BYTES = readFileSync(new URL(PF, import.meta.url)).toString();
const WBT_BYTES = readFileSync(new URL(WBT, import.meta.url)).toString();
const PF_SIZE = statSync(new URL(PF, import.meta.url)).size;
const WBT_SIZE = statSync(new URL(WBT, import.meta.url)).size;

describe("BU-U6 captcha solver tier (G1, additive)", () => {
  it("U6a — module exists, default OFF (no env): tier human, no service call", async () => {
    const restore = envClone();
    try {
      delete process.env.YOY_CAPTCHA_SOLVER;
      delete process.env.YOY_CAPTCHA_SOLVER_KEY;
      const { getCaptchaSolverConfig, solveCaptcha } = require(MOD);
      const cfg = getCaptchaSolverConfig();
      expect(cfg.enabled).toBe(false);
      expect(cfg.tier).toBe("human");
      const r = await solveCaptcha({ detected: true, type: "recaptcha_v2" });
      expect(r.tier).toBe("human");
      expect(r.action).toBe("pause-for-user");
      expect(r.solved).toBeUndefined();
    } finally {
      restore();
    }
  });

  it("U6b — enabled without key, or unknown provider: fail-open to human tier", async () => {
    const restore = envClone();
    try {
      process.env.YOY_CAPTCHA_SOLVER = "2captcha";
      delete process.env.YOY_CAPTCHA_SOLVER_KEY;
      const { getCaptchaSolverConfig, solveCaptcha } = require(MOD);
      expect(getCaptchaSolverConfig().enabled).toBe(false);
      expect(getCaptchaSolverConfig().keyConfigured).toBe(false);
      const r = await solveCaptcha({ detected: true, type: "recaptcha_v2" });
      expect(r.tier).toBe("human");
      process.env.YOY_CAPTCHA_SOLVER = "bogus-solver";
      process.env.YOY_CAPTCHA_SOLVER_KEY = "k";
      const r2 = await solveCaptcha({ detected: true });
      expect(r2.tier).toBe("human");
      expect(r2.reason).toBe("provider-not-supported");
    } finally {
      restore();
    }
  });

  it("U6c — key redaction: never present in any config surface", () => {
    const restore = envClone();
    try {
      process.env.YOY_CAPTCHA_SOLVER = "2captcha";
      process.env.YOY_CAPTCHA_SOLVER_KEY = "SUPERSECRET123";
      const { getCaptchaSolverConfig } = require(MOD);
      const cfg = getCaptchaSolverConfig();
      expect(JSON.stringify(cfg)).not.toContain("SUPERSECRET123");
      expect(cfg.keyConfigured).toBe(true);
    } finally {
      restore();
    }
  });

  it("U6d — 2captcha path: bounded submit+poll, token returned, key redacted everywhere", async () => {
    const restore = envClone();
    try {
      process.env.YOY_CAPTCHA_SOLVER = "2captcha";
      process.env.YOY_CAPTCHA_SOLVER_KEY = "SUPERSECRET123";
      const { solveCaptcha, __testHooks } = require(MOD);
      const calls = [];
      __testHooks.setFetcher(async (url) => {
        calls.push(String(url));
        return calls.length === 1
          ? { ok: true, json: async () => ({ status: 1 }) }
          : { ok: true, json: async () => ({ status: 1, request: "TOKEN_OK" }) };
      });
      __testHooks.setPollDelayMs(0);
      const r = await solveCaptcha({
        detected: true,
        type: "recaptcha_v2",
        sitekey: "abc",
        pageurl: "https://x.example",
      });
      expect(r.tier).toBe("solver");
      expect(r.solved).toBe(true);
      expect(r.token).toBe("TOKEN_OK");
      expect(JSON.stringify(r)).not.toContain("SUPERSECRET123");
      expect(calls.join(",")).not.toContain("SUPERSECRET123");
      process.env.YOY_CAPTCHA_SOLVER = "bogus";
      const r2 = await solveCaptcha({ detected: true, sitekey: "abc", pageurl: "https://x" });
      expect(r2.tier).toBe("human");
      expect(r2.reason).toBe("provider-not-supported");
    } finally {
      restore();
    }
  });

  it("U6e — solver failure fails OPEN to human tier, error text redacted", async () => {
    const restore = envClone();
    try {
      process.env.YOY_CAPTCHA_SOLVER = "capsolver";
      process.env.YOY_CAPTCHA_SOLVER_KEY = "SUPERSECRET123";
      const { solveCaptcha, __testHooks } = require(MOD);
      __testHooks.setFetcher(async () => {
        throw new Error("network down LEAKTEST");
      });
      __testHooks.setPollDelayMs(0);
      const r = await solveCaptcha({ detected: true, type: "hcaptcha", sitekey: "k", pageurl: "https://y" });
      expect(r.tier).toBe("human");
      expect(r.reason).toBe("solver-failed");
      expect(JSON.stringify(r)).not.toContain("LEAKTEST");
      expect(JSON.stringify(r)).not.toContain("SUPERSECRET123");
    } finally {
      restore();
    }
  });

  it("U6f — zero-touch: privacy-filter.js and web-browser-agent-tools.js byte-identical", () => {
    expect(readFileSync(new URL(PF, import.meta.url)).toString()).toBe(PF_BYTES);
    expect(statSync(new URL(PF, import.meta.url)).size).toBe(PF_SIZE);
    expect(readFileSync(new URL(WBT, import.meta.url)).toString()).toBe(WBT_BYTES);
    expect(statSync(new URL(WBT, import.meta.url)).size).toBe(WBT_SIZE);
  });
});
