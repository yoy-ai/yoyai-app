/**
 * W346 — credentials-env-bridge: config store -> process.env.
 *
 * WHY: src/account/* reads ops credentials from process.env, but a desktop
 * install only ever stores them in the encrypted config store. Without this
 * bridge a fully configured machine still reports "creds MISSING" and every
 * referral / checkout / notification path stays degraded to TODO_NO_*.
 *
 * Contract under test:
 *   G1  env always wins (explicit env value never overwritten)
 *   G2  stripeKey -> YOY_STRIPE_SECRET_KEY + STRIPE_SECRET_KEY
 *   G3  integrations.email.* -> YOY_SMTP_* / YOY_EMAIL_FROM
 *   G4  channels.telegram.* -> YOY_TELEGRAM_*
 *   G5  opsCredentials passthrough (YOY_/SUPABASE_/STRIPE_ only)
 *   G6  missing report is alias-aware
 *   G7  never throws on a broken / absent config
 *   G8  never leaks a secret value into the report
 */
import { describe, expect, it } from "vitest";
import bridgeModule from "../../main/credentials-env-bridge.js";

const { bridgeCredentials, bridgeAtBoot, REQUIRED_KEYS } = bridgeModule;

function freshEnv() {
  return {};
}

describe("credentials-env-bridge (W346)", () => {
  it("G1: an explicit env value always wins over config", () => {
    const env = { YOY_STRIPE_SECRET_KEY: "sk_from_env" };
    const report = bridgeCredentials({
      env,
      loadConfig: () => ({ stripeKey: "sk_from_config" }),
    });
    expect(env.YOY_STRIPE_SECRET_KEY).toBe("sk_from_env");
    expect(report.bridged).not.toContain("YOY_STRIPE_SECRET_KEY");
    expect(report.alreadySet).toContain("YOY_STRIPE_SECRET_KEY");
  });

  it("G2: stripeKey bridges to both canonical names", () => {
    const env = freshEnv();
    bridgeCredentials({ env, loadConfig: () => ({ stripeKey: "sk_live_x" }) });
    expect(env.YOY_STRIPE_SECRET_KEY).toBe("sk_live_x");
    expect(env.STRIPE_SECRET_KEY).toBe("sk_live_x");
  });

  it("G3: email integration bridges host/port/from/pass", () => {
    const env = freshEnv();
    bridgeCredentials({
      env,
      loadConfig: () => ({
        integrations: {
          email: {
            email: "ops@yoyai.io",
            smtpHost: "smtp.example.com",
            smtpPort: 465,
            appPassword: "app-pass-123",
          },
        },
      }),
    });
    expect(env.YOY_SMTP_HOST).toBe("smtp.example.com");
    expect(env.YOY_SMTP_PORT).toBe("465");
    expect(env.YOY_EMAIL_FROM).toBe("ops@yoyai.io");
    expect(env.YOY_SMTP_USER).toBe("ops@yoyai.io");
    expect(env.YOY_SMTP_PASS).toBe("app-pass-123");
  });

  it("G4: telegram channel bridges token + chat id", () => {
    const env = freshEnv();
    bridgeCredentials({
      env,
      loadConfig: () => ({ channels: { telegram: { botToken: "123:abc", chatId: "999" } } }),
    });
    expect(env.YOY_TELEGRAM_BOT_TOKEN).toBe("123:abc");
    expect(env.YOY_TELEGRAM_CHAT_ID).toBe("999");
    expect(env.YOY_CHAT_ID).toBe("999");
  });

  it("G5: opsCredentials passthrough accepts only ops-shaped keys", () => {
    const env = freshEnv();
    const report = bridgeCredentials({
      env,
      loadConfig: () => ({
        opsCredentials: {
          YOY_SUPABASE_URL: "https://proj.supabase.co",
          SUPABASE_SERVICE_ROLE_KEY: "svc-key",
          evilKey: "nope",
        },
      }),
    });
    expect(env.YOY_SUPABASE_URL).toBe("https://proj.supabase.co");
    expect(env.SUPABASE_SERVICE_ROLE_KEY).toBe("svc-key");
    expect(env.evilKey).toBeUndefined();
    expect(report.errors.join(" ")).toContain("evilKey");
  });

  it("G6: missing report is alias-aware (either name satisfies the requirement)", () => {
    const env = freshEnv();
    const report = bridgeCredentials({
      env,
      loadConfig: () => ({ opsCredentials: { SUPABASE_URL: "https://x.supabase.co" } }),
    });
    expect(report.missing).not.toContain("YOY_SUPABASE_URL");
    expect(report.missing).toContain("YOY_STRIPE_SECRET_KEY");
  });

  it("G7: never throws on broken / absent config", () => {
    const thrower = () =>
      bridgeCredentials({
        env: freshEnv(),
        loadConfig: () => {
          throw new Error("corrupt config");
        },
      });
    expect(thrower).not.toThrow();
    expect(thrower().errors.join(" ")).toContain("corrupt config");

    const none = () => bridgeCredentials({ env: freshEnv() });
    expect(none).not.toThrow();
    expect(none().missing.length).toBe(REQUIRED_KEYS.length);
  });

  it("G8: the report never contains a secret value", () => {
    const secret = "sk_live_SUPERSECRET_42";
    const report = bridgeCredentials({
      env: freshEnv(),
      loadConfig: () => ({ stripeKey: secret }),
    });
    expect(JSON.stringify(report)).not.toContain(secret);
  });

  it("G9: bridgeAtBoot is fail-soft and logs names only", () => {
    const lines = [];
    const logger = {
      log: (m) => lines.push(String(m)),
      warn: (m) => lines.push(String(m)),
    };
    const report = bridgeAtBoot({
      logger,
      env: freshEnv(),
      loadConfig: () => ({ stripeKey: "sk_live_hidden" }),
    });
    expect(report.bridged).toContain("YOY_STRIPE_SECRET_KEY");
    const joined = lines.join("\n");
    expect(joined).toContain("still missing");
    expect(joined).not.toContain("sk_live_hidden");
  });
});
