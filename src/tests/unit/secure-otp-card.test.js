"use strict";
/**
 * secure-otp-card — behaviour lock (2026-12-24)
 *
 * Same promise as the login card, for ONE-TIME codes (SMS / email 2FA):
 * the user types the code into a localhost one-time form and it lands in the
 * encrypted vault — it never appears in the chat or the LLM context.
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
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-secure-otp-"));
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

describe("secure-otp-card: session + card", () => {
  it("creates a kind=otp session and the card says verification code", async () => {
    const mod = freshMod();
    const s = await mod.createSession({ site: "example.com", account: "a@b.c", kind: "otp" });
    expect(s.ok).toBe(true);

    const view = mod.getSession(s.id);
    expect(view.kind).toBe("otp");

    const card = mod.buildCard(view);
    expect(card.text).toContain("verification code");
    expect(card.text).toContain("example.com");
    expect(card.keyboard.inline_keyboard[0][0].text).toContain("Enter code");
    expect(card.text).not.toContain("Secure login entry");
  });

  it("keeps the login card unchanged when kind is absent", async () => {
    const mod = freshMod();
    const s = await mod.createSession({ site: "example.com" });
    const card = mod.buildCard(mod.getSession(s.id));
    expect(card.text).toContain("Secure login entry");
    expect(card.keyboard.inline_keyboard[0][0].text).toContain("Open secure form");
  });

  it("the card never contains a secret field", async () => {
    const mod = freshMod();
    const s = await mod.createSession({ site: "example.com", kind: "otp" });
    expect(Object.keys(s)).not.toContain("secret");
    expect(Object.keys(s)).not.toContain("code");
  });

  it("cancel works for an otp session", async () => {
    const mod = freshMod();
    const s = await mod.createSession({ site: "example.com", kind: "otp" });
    const res = mod.handleCallback({ data: `yoyv:c:${s.id}` });
    expect(res.ok).toBe(true);
    expect(mod.getSession(s.id)).toBeFalsy();
  });
});

describe("secure-otp-card: form page + vault write", () => {
  async function httpGet(url) {
    const res = await fetch(url);
    return { status: res.status, body: await res.text() };
  }

  async function httpPost(url, payload) {
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(payload).toString(),
    });
    return { status: res.status, body: await res.text() };
  }

  it("renders a single one-time-code input, not a password field", async () => {
    const mod = freshMod();
    const s = await mod.createSession({ site: "example.com", kind: "otp" });
    const page = await httpGet(s.url);
    expect(page.status).toBe(200);
    expect(page.body).toContain('name="code"');
    expect(page.body).toContain("one-time-code");
    expect(page.body).not.toContain('name="secret"');
  });

  it("saves the submitted code to the vault as a token and burns the link", async () => {
    const mod = freshMod();
    const vault = require(path.join(__dirname, "../../runtime/credential-vault.js"));
    const s = await mod.createSession({ site: "shop.example.com", account: "andy", kind: "otp" });
    const token = s.url.split("/f/")[1];
    const port = new URL(s.url).port;

    const res = await httpPost(`http://127.0.0.1:${port}/s/${token}`, { code: "123456" });
    expect(res.status).toBe(200);

    const rec = vault.lookupCredential("shop.example.com");
    expect(rec.ok).toBe(true);
    expect(rec.secret).toBe("123456");
    expect(rec.secretType).toBe("token");

    // one-time: replay is refused
    const replay = await httpPost(`http://127.0.0.1:${port}/s/${token}`, { code: "999999" }).catch(() => ({
      status: 0,
    }));
    expect(replay.status === 404 || replay.status === 0).toBe(true);
  });

  it("rejects an empty code submission", async () => {
    const mod = freshMod();
    const s = await mod.createSession({ site: "example.com", kind: "otp" });
    const token = s.url.split("/f/")[1];
    const post = await httpPost(`http://127.0.0.1:${new URL(s.url).port}/s/${token}`, { code: "" });
    expect(post.status).toBe(400);
    expect(post.body).toContain("Code is required.");
  });
});
