import { describe, it, expect } from "vitest";
import { sanitizeChildEnv } from "../../../src/mcp/mcp-child-env.js";

describe("mcp-child-env sanitizer (deny-by-default for secret-shaped keys)", () => {
  it("strips YOY_*_KEY / YOY_*_TOKEN / YOY_*_SECRET / PASS patterns", () => {
    const env = {
      PATH: "/usr/bin:/bin",
      HOME: "/Users/test",
      YOY_OPENAI_API_KEY: "sk-secret",
      YOY_TELEGRAM_BOT_TOKEN: "bot-secret",
      YOY_STRIPE_SECRET_KEY: "rk-secret",
      YOY_SMTP_PASS: "smtp-pass",
      SOME_OTHER_SECRET: "generic-secret",
      YOY_BUILD_CONFIG: "/tmp/config.json",
      YOY_MCP_EXTRA: "keep-me",
    };
    const out = sanitizeChildEnv(env);
    expect(out.PATH).toBe("/usr/bin:/bin");
    expect(out.HOME).toBe("/Users/test");
    expect("YOY_OPENAI_API_KEY" in out).toBe(false);
    expect("YOY_TELEGRAM_BOT_TOKEN" in out).toBe(false);
    expect("YOY_STRIPE_SECRET_KEY" in out).toBe(false);
    expect("YOY_SMTP_PASS" in out).toBe(false);
    expect("SOME_OTHER_SECRET" in out).toBe(false);
    // non-secret YOY_* keys survive
    expect(out.YOY_MCP_EXTRA).toBe("keep-me");
  });

  it("strips well-known provider tokens regardless of prefix", () => {
    const env = {
      PATH: "/usr/bin",
      ANTHROPIC_API_KEY: "ak",
      OPENAI_API_KEY: "ok",
      GITHUB_TOKEN: "gh",
      API_SECRET: "ap",
    };
    const out = sanitizeChildEnv(env);
    expect("ANTHROPIC_API_KEY" in out).toBe(false);
    expect("OPENAI_API_KEY" in out).toBe(false);
    expect("GITHUB_TOKEN" in out).toBe(false);
    expect("API_SECRET" in out).toBe(false);
    expect(out.PATH).toBe("/usr/bin");
  });

  it("keeps process-critical vars (PATH/HOME/LANG/TEMP/TZ)", () => {
    const env = { PATH: "/x", HOME: "/y", LANG: "en", TEMP: "/tmp", TZ: "UTC", USERPROFILE: "z" };
    const out = sanitizeChildEnv(env);
    expect(out).toEqual(env);
  });

  it("returns a copy — never mutates the input env object", () => {
    const env = { PATH: "/x", YOY_SECRET_KEY: "s" };
    const snapshot = { ...env };
    sanitizeChildEnv(env);
    expect(env).toEqual(snapshot);
  });

  it("config.env (server-declared) always wins, even over sanitizer", () => {
    // The merge order in mcp-manager: sanitize(parent) → config.env layered last
    // This test pins the sanitizer contract only: explicit allowlist passthrough
    const env = { PATH: "/x", MCP_SERVER_TOKEN: "declared" };
    const out = sanitizeChildEnv(env, { passthrough: ["MCP_SERVER_TOKEN"] });
    expect(out.MCP_SERVER_TOKEN).toBe("declared");
  });
});
