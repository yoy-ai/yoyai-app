"use strict";
/**
 * secure-detail-card — behaviour lock (2026-12-24)
 *
 * Same promise as the login / OTP cards, for PERSONAL DETAILS (name, phone,
 * address, company/ABN…): the user fills a localhost one-time form and the
 * values land in the encrypted vault as ONE record (secretType detail, JSON).
 * They never appear in the chat or the LLM context, and can be reused later
 * with credential_lookup(site).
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
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-secure-detail-"));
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

describe("secure-detail-card: session + card", () => {
  it("creates a kind=detail session and the card says secure details", async () => {
    const mod = freshMod();
    const s = await mod.createSession({ site: "profile", kind: "detail" });
    expect(s.ok).toBe(true);

    const view = mod.getSession(s.id);
    expect(view.kind).toBe("detail");
    expect(Array.isArray(view.fields)).toBe(true);
    expect(view.fields.length).toBe(5); // default set

    const card = mod.buildCard(view);
    expect(card.text).toContain("Secure details");
    expect(card.text).toContain("profile");
    expect(card.text).toContain("Full name");
    expect(card.keyboard.inline_keyboard[0][0].text).toContain("Enter details");
    expect(card.text).not.toContain("Secure login entry");
  });

  it("accepts custom fields and derives safe keys", async () => {
    const mod = freshMod();
    const s = await mod.createSession({
      site: "delivery",
      kind: "detail",
      fields: ["Full name", "Phone Number", "Street address"],
    });
    const view = mod.getSession(s.id);
    expect(view.fields.map((f) => f.key)).toEqual(["full_name", "phone_number", "street_address"]);
    expect(view.fields.map((f) => f.label)).toEqual(["Full name", "Phone Number", "Street address"]);
  });

  it("caps the field list at 8 and ignores empty labels", async () => {
    const mod = freshMod();
    const fields = ["A", "B", "C", "D", "E", "F", "G", "H", "I", "J", "", "   "];
    const s = await mod.createSession({ site: "x", kind: "detail", fields });
    expect(mod.getSession(s.id).fields.length).toBe(8);
  });

  it("keeps the login card unchanged when kind is absent", async () => {
    const mod = freshMod();
    const s = await mod.createSession({ site: "example.com" });
    const card = mod.buildCard(mod.getSession(s.id));
    expect(card.text).toContain("Secure login entry");
    expect(card.keyboard.inline_keyboard[0][0].text).toContain("Open secure form");
  });

  it("the session object exposes no secret field", async () => {
    const mod = freshMod();
    const s = await mod.createSession({ site: "profile", kind: "detail" });
    expect(Object.keys(s)).not.toContain("secret");
    expect(Object.keys(s)).not.toContain("fields");
  });

  it("cancel works for a detail session", async () => {
    const mod = freshMod();
    const s = await mod.createSession({ site: "profile", kind: "detail" });
    const res = mod.handleCallback({ data: `yoyv:c:${s.id}` });
    expect(res.ok).toBe(true);
    expect(mod.getSession(s.id)).toBeFalsy();
  });
});

describe("secure-detail-card: form page + vault write", () => {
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

  it("renders one input per field and no password field", async () => {
    const mod = freshMod();
    const s = await mod.createSession({ site: "profile", kind: "detail", fields: ["Full name", "Phone"] });
    const page = await httpGet(s.url);
    expect(page.status).toBe(200);
    expect(page.body).toContain('name="full_name"');
    expect(page.body).toContain('name="phone"');
    expect(page.body).not.toContain('name="secret"');
  });

  it("saves the submitted details to the vault as ONE detail record and burns the link", async () => {
    const mod = freshMod();
    const vault = require(path.join(__dirname, "../../runtime/credential-vault.js"));
    const s = await mod.createSession({
      site: "profile",
      kind: "detail",
      fields: ["Full name", "Phone", "Address"],
    });
    const token = s.url.split("/f/")[1];
    const port = new URL(s.url).port;

    const res = await httpPost(`http://127.0.0.1:${port}/s/${token}`, {
      full_name: "Andy Tse",
      phone: "0400 000 000",
      address: "1 Test St, Sydney",
    });
    expect(res.status).toBe(200);

    const rec = vault.lookupCredential("profile");
    expect(rec.ok).toBe(true);
    expect(rec.secretType).toBe("detail");
    const parsed = JSON.parse(rec.secret);
    expect(parsed.full_name).toBe("Andy Tse");
    expect(parsed.phone).toBe("0400 000 000");
    expect(parsed.address).toBe("1 Test St, Sydney");

    // one-time: replay is refused
    const replay = await httpPost(`http://127.0.0.1:${port}/s/${token}`, { full_name: "X" }).catch(() => ({
      status: 0,
    }));
    expect(replay.status === 404 || replay.status === 0).toBe(true);
  });

  it("rejects an all-empty submission", async () => {
    const mod = freshMod();
    const s = await mod.createSession({ site: "profile", kind: "detail", fields: ["Full name"] });
    const token = s.url.split("/f/")[1];
    const post = await httpPost(`http://127.0.0.1:${new URL(s.url).port}/s/${token}`, { full_name: "  " });
    expect(post.status).toBe(400);
    expect(post.body).toContain("at least one field");
  });
});
