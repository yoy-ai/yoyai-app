"use strict";
/**
 * secure-input-card — behaviour lock (2026-12-23)
 *
 * The promise this module makes: what the user types in the secure form
 * reaches the encrypted vault and NEVER appears in the chat / LLM context.
 * These tests prove the wiring: one-time token, localhost-only, vault write,
 * cancel path, and card shape.
 */

const fs = require("fs");
const os = require("os");
const path = require("path");

const MOD = path.join(__dirname, "../../runtime/secure-input-card.js");

function freshMod() {
  delete require.cache[require.resolve(MOD)];
  return require(MOD);
}

let tmpDir;
let prevDir;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-secure-input-"));
  prevDir = process.env.YOY_CREDENTIAL_DIR;
  process.env.YOY_CREDENTIAL_DIR = tmpDir;
});

afterEach(() => {
  try {
    freshMod().closeAll();
  } catch (e) {
    /* ignore */
  }
  if (prevDir === undefined) delete process.env.YOY_CREDENTIAL_DIR;
  else process.env.YOY_CREDENTIAL_DIR = prevDir;
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  } catch (e) {
    /* ignore */
  }
});

describe("secure-input-card: session", () => {
  it("creates a localhost-only one-time session and never exposes the secret", async () => {
    const mod = freshMod();
    const s = await mod.createSession({ site: "example.com", account: "a@b.c" });
    expect(s.ok).toBe(true);
    expect(s.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/f\/[0-9a-f]{32}$/);
    expect(Object.keys(s)).not.toContain("secret");
  });

  it("refuses a session without a site", async () => {
    const mod = freshMod();
    const s = await mod.createSession({});
    expect(s.ok).toBe(false);
    expect(s.error).toBe("site required");
  });
});

describe("secure-input-card: form flow", () => {
  it("serves the form, saves the secret to the vault, and burns the token", async () => {
    const mod = freshMod();
    const vault = require(path.join(__dirname, "../../runtime/credential-vault.js"));
    const s = await mod.createSession({ site: "shop.example.com", account: "andy" });
    const page = await fetch(s.url);
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain("shop.example.com");
    expect(html).toContain('type="password"');

    const token = s.url.split("/f/")[1];
    const port = new URL(s.url).port;
    const res = await fetch(`http://127.0.0.1:${port}/s/${token}`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "account=andy&secret=sup3r-s3cret",
    });
    expect(res.status).toBe(200);

    const rec = vault.lookupCredential("shop.example.com");
    expect(rec.ok).toBe(true);
    expect(rec.secret).toBe("sup3r-s3cret");

    // one-time: replay is refused
    const replay = await fetch(`http://127.0.0.1:${port}/s/${token}`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "account=andy&secret=again",
    }).catch(() => ({ status: 0 }));
    expect(replay.status === 404 || replay.status === 0).toBe(true);
  });

  it("404s on a wrong token", async () => {
    const mod = freshMod();
    const s = await mod.createSession({ site: "example.com" });
    const port = new URL(s.url).port;
    const res = await fetch(`http://127.0.0.1:${port}/f/${"0".repeat(32)}`);
    expect(res.status).toBe(404);
  });

  it("rejects an empty password and keeps the session usable", async () => {
    const mod = freshMod();
    const vault = require(path.join(__dirname, "../../runtime/credential-vault.js"));
    const s = await mod.createSession({ site: "example.com" });
    const token = s.url.split("/f/")[1];
    const res = await fetch(`http://127.0.0.1:${new URL(s.url).port}/s/${token}`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "account=andy&secret=",
    });
    expect(res.status).toBe(400);
    expect(vault.lookupCredential("example.com").ok).toBe(false);
  });
});

describe("secure-input-card: card + callback plumbing", () => {
  it("builds a keyboard with a url button and a yoyv cancel callback", async () => {
    const mod = freshMod();
    const s = await mod.createSession({ site: "example.com" });
    const card = mod.buildCard(mod.getSession(s.id));
    expect(card.keyboard.inline_keyboard[0][0].url).toContain("/f/");
    expect(card.keyboard.inline_keyboard[1][0].callback_data).toBe(`yoyv:c:${s.id}`);
    expect(card.text).toContain("example.com");
  });

  it("parses only its own callback family", () => {
    const mod = freshMod();
    expect(mod.isOurs("yoyv:c:abcd1234")).toBe(true);
    expect(mod.isOurs("yoye:a:abcd1234")).toBe(false);
    expect(mod.parseCallbackData("yoyv:c:abcd1234")).toEqual({ action: "cancel", id: "abcd1234" });
    expect(mod.parseCallbackData("yoyv:x:abcd1234")).toBe(null);
    expect(mod.parseCallbackData("yoyv:c")).toBe(null);
  });

  it("cancel closes the session and getSession returns null afterwards", async () => {
    const mod = freshMod();
    const s = await mod.createSession({ site: "example.com" });
    const out = mod.handleCallback({ data: `yoyv:c:${s.id}` });
    expect(out.ok).toBe(true);
    expect(mod.getSession(s.id)).toBe(null);
  });
});
