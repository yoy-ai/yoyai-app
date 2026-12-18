/**
 * Sender Gate Regression Test — 2026-10-08 v2
 * Security: unauthorized senders must NEVER reach the relay pipeline.
 * Guards the four channel entry points after the teammates' refactor.
 */
const fs = require("fs");
const path = require("path");

const REPO = path.resolve(__dirname, "..", "..", ".."); // src/tests/unit -> repo root
const read = (p) => fs.readFileSync(path.join(REPO, p), "utf8");

describe("SENDER-GATE v2 — channel entry points (security)", () => {
  // ── 1. chatroom/telegram.js — THE live path the Russian message took
  test("K1: chatroom/telegram.js handleUpdate has owner chatId gate before content processing", () => {
    const src = read("src/chatroom/telegram.js");
    expect(src).toMatch(/SENDER-GATE \(2026-10-08\): only the registered owner's chat may talk/);
    const gateIdx = src.indexOf("SENDER-GATE (2026-10-08): only the registered owner's chat may talk");
    const contentIdx = src.indexOf("const hasContent =");
    expect(gateIdx).toBeGreaterThan(-1);
    expect(contentIdx).toBeGreaterThan(-1);
    // Gate must come BEFORE the actual content check (const hasContent)
    expect(gateIdx).toBeLessThan(contentIdx);
    // Gate must drop unauthorized chats (return)
    // D9-F002 (2026-10-17): window widened 1200→2000 — the gate block gained
    // placeholder-aware logging (owner-unconfigured vs stranger), pushing `return;`
    // past the old boundary. Behavioral contracts unchanged (see d34-sender-auth-consistency).
    const gateBlock = src.slice(gateIdx, gateIdx + 2000);
    expect(gateBlock).toMatch(/!==\s*String\(this\.chatId\)/);
    // D34-F001 (2026-10-14): gate must be fail-CLOSED when no owner chatId is configured.
    expect(gateBlock).toMatch(/!\s*this\.chatId\s*\|\|/);
    expect(gateBlock).toMatch(/return;/);
  });

  // ── 2. communication/adapters/telegram.js
  test("K2: adapters/telegram.js poll() gates unauthorized chats", () => {
    const src = read("src/communication/adapters/telegram.js");
    expect(src).toMatch(/SENDER-GATE \(2026-10-08\): only the registered owner's chat is processed/);
    const gateBlock = src.slice(src.indexOf("SENDER-GATE"));
    expect(gateBlock).toMatch(/_gateChatId !== String\(this\.chatId\)/);
    expect(gateBlock).toMatch(/continue;/);
  });

  // ── 3. chatroom/discord.js — fail-closed allowlist
  test("K3: chatroom/discord.js handleMessageCreate fail-closed on user allowlist", () => {
    const src = read("src/chatroom/discord.js");
    const gateIdx = src.indexOf("SENDER-GATE (2026-10-08): only registered user IDs");
    expect(gateIdx).toBeGreaterThan(-1);
    const botIdx = src.indexOf("if (message.author.bot) return;");
    expect(gateIdx).toBeGreaterThan(botIdx); // gate after bot filter
    const gateBlock = src.slice(gateIdx, gateIdx + 500);
    // Fail-closed: !includes() on an empty allowlist rejects everyone
    expect(gateBlock).toMatch(/!_gateAllowedUsers\.includes\(_gateAuthorId\)/);
    expect(gateBlock).toMatch(/includes\(_gateAuthorId\)/);
    expect(gateBlock).toMatch(/return;/);
  });

  // ── 4. chatroom/whatsapp.js — fail-closed number allowlist
  test("K4a: whatsapp.js config wiring exposes allowedFromNumbers", () => {
    const src = read("src/chatroom/whatsapp.js");
    expect(src).toMatch(/this\.allowedFromNumbers = \(whatsappConfig\.allowedFromNumbers \|\| \[\]\)\.map\(String\)/);
  });

  test("K4b: whatsapp.js handleWebhook fail-closed: empty allowlist drops everyone", () => {
    const src = read("src/chatroom/whatsapp.js");
    const gateIdx = src.indexOf("SENDER-GATE (2026-10-08): only the registered number");
    expect(gateIdx).toBeGreaterThan(-1);
    const gateBlock = src.slice(gateIdx, gateIdx + 500);
    // Fail-closed: _gateAllowed.length === 0 → reject
    expect(gateBlock).toMatch(/_gateAllowed\.length === 0/);
    expect(gateBlock).toMatch(/return "<Response><\/Response>"/);
  });

  // ── 5. Behavioural: the gate condition itself (unit-test the logic pattern)
  test("K5: owner gate comparison logic — string-safe, rejects mismatched IDs", () => {
    const ownerChatId = 6805174532;
    const incoming = { "6805174532": true, "111222333": false, "6805174533": false };
    for (const [chat, expected] of Object.entries(incoming)) {
      const allowed = String(chat) === String(ownerChatId);
      expect(allowed).toBe(expected);
    }
  });
});
