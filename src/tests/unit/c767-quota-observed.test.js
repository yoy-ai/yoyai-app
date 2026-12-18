/**
 * c767 — observed quota exhaustion, zero tokens (Brian, 2026-11-08)
 *
 * Boss: "我知道 test 個 key 健唔健康，但係如果佢冇 quota 見唔見到？如果佢冇
 * quota 爆咗，可唔可以 detect 到？唔需要 send 啲 message 畀佢 test 呀。"
 *
 * The zero-token balance probe (c766) only covers providers that publish a free
 * ACCOUNT endpoint (DeepSeek / Moonshot / OpenRouter). OpenAI, Google, Qwen and
 * Z.AI publish none — no GET can tell us their credit.
 *
 * This suite proves the OTHER half of the answer: when a real turn fails on
 * money, that failure IS the reading. recordFailure must persist quotaExhausted
 * + quotaResetAt so the badge can say "Quota spent · reset Xm" for EVERY
 * provider, with no extra request and no token spend — and a real success must
 * clear it, so a recharged key is never permanently slandered.
 */
import { describe, it, expect } from "vitest";
import os from "os";
import path from "path";
import fs from "fs";
import monitorModule from "../../runtime/sdk/api-health-monitor.js";

const { APIHealthMonitor } = monitorModule;

function makeMonitor(extraOpts = {}) {
  const m = new APIHealthMonitor(
    { apiKeys: [{ id: "k1", provider: "openai", key: "sk-test-abcdef123456", label: "primary" }] },
    extraOpts,
  );
  const keyId = m._keyId(m.config.apiKeys[0]);
  return { m, keyId };
}

describe("c767 observed quota — the failure IS the reading (zero tokens)", () => {
  it("OpenAI 429 insufficient_quota persists quotaExhausted + a reset time", () => {
    const { m, keyId } = makeMonitor();
    const err = Object.assign(new Error("You exceeded your current quota: insufficient_quota"), {
      status: 429,
      headers: {},
    });
    m.reportFailure(keyId, err);
    const h = m._state.get(keyId);
    expect(h.quotaExhausted).toBe(true);
    expect(h.quotaSource).toBe("observed-error");
    expect(typeof h.quotaResetAt).toBe("number");
    expect(h.quotaResetAt).toBeGreaterThan(Date.now());
  });

  it("Google 429 RESOURCE_EXHAUSTED is recorded the same way", () => {
    const { m, keyId } = makeMonitor();
    const err = Object.assign(new Error("429 RESOURCE_EXHAUSTED: quota exceeded for model"), {
      status: 429,
      headers: {},
    });
    m.reportFailure(keyId, err);
    const h = m._state.get(keyId);
    expect(h.quotaExhausted).toBe(true);
    expect(h.quotaSource).toBe("observed-error");
  });

  it("a non-money failure must NOT claim the key is out of quota", () => {
    const { m, keyId } = makeMonitor();
    const err = Object.assign(new Error("Internal server error"), { status: 500, headers: {} });
    m.reportFailure(keyId, err);
    const h = m._state.get(keyId);
    expect(h.quotaExhausted).not.toBe(true);
    expect(h.quotaSource).toBeUndefined();
  });

  it("a real success clears the quota state (top-up is believed immediately)", () => {
    const { m, keyId } = makeMonitor();
    m.reportFailure(keyId, Object.assign(new Error("insufficient_quota"), { status: 429, headers: {} }));
    expect(m._state.get(keyId).quotaExhausted).toBe(true);
    m.reportSuccess(keyId, 123);
    const h = m._state.get(keyId);
    expect(h.quotaExhausted).toBe(false);
    expect(h.quotaResetAt).toBeNull();
    expect(h.quotaSource).toBeNull();
  });

  it("quota state survives a restart — the badge cannot forget a drained key", () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "c767-"));
    try {
      const first = new APIHealthMonitor(
        {
          dataDir,
          apiKeys: [{ id: "k1", provider: "openai", key: "sk-test-abcdef123456", label: "primary" }],
        },
        {},
      );
      const keyId = first._keyId(first.config.apiKeys[0]);
      first.reportFailure(keyId, Object.assign(new Error("insufficient_quota"), { status: 429, headers: {} }));
      const savedReset = first._state.get(keyId).quotaResetAt;
      expect(savedReset).toBeGreaterThan(Date.now());

      const second = new APIHealthMonitor(
        {
          dataDir,
          apiKeys: [{ id: "k1", provider: "openai", key: "sk-test-abcdef123456", label: "primary" }],
        },
        {},
      );
      const reloaded = second._state.get(keyId);
      expect(reloaded).toBeTruthy();
      expect(reloaded.quotaExhausted).toBe(true);
      expect(reloaded.quotaResetAt).toBe(savedReset);
      expect(reloaded.quotaSource).toBe("observed-error");
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });
});
