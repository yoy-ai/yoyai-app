/**
 * D34 — Sender auth 全渠道一致性 (fail-first)
 *
 * Contract (D34 acceptance): every inbound entry must verify the sender and be
 * FAIL-CLOSED — an unconfigured allowlist must DENY, never silently accept.
 *
 * Companion facts verified across the codebase (Observed):
 *   - relay.js   : generic gate for 10 channels → `_allow.length===0 || !_who || !includes ⇒ return` (fail-closed)
 *   - discord.js : `if (!_gateAllowedUsers.includes(authorId)) return;`            (fail-closed, empty ⇒ deny)
 *   - whatsapp.js: `if (_gateAllowed.length===0 || !includes(from)) return …`       (fail-closed)
 *   - telegram.js: `if (this.chatId && chatId !== this.chatId) return;`             (FAIL-OPEN when chatId unset)
 *
 * DEFECT D34-F001 (P2): the Telegram handler's sender gate is skipped entirely
 * when `this.chatId` is falsy. Telegram init() requires only `botToken`
 * (telegram.js:111-118) — `chatId` is optional. A bot running with no chatId
 * configured therefore accepts a message from ANY chat that can reach it,
 * breaking the fail-closed guarantee every other channel honours.
 */
const fs = require("fs");
const path = require("path");

const REPO_ROOT = path.resolve(__dirname, "../../..");
const TELEGRAM = path.join(REPO_ROOT, "src/chatroom/telegram.js");

const { TelegramHandler } = require("../../chatroom/telegram.js");

describe("D34 — Sender auth 全渠道一致性", () => {
  describe("D34-F001: Telegram gate must be fail-closed when chatId is unset", () => {
    test("BEHAVIOURAL: stranger message dropped when this.chatId is null", async () => {
      const h = new TelegramHandler();
      h.botToken = "123456:TESTTOKEN"; // bot runs (init only requires botToken)
      h.chatId = null; // ...but NO owner chat configured
      h._startTyping = () => {}; // stub UI side-effect
      let relayed = null;
      h.relay = {
        receiveMessage: async (channel, payload) => {
          relayed = { channel, payload };
        },
      };

      await h.handleUpdate({
        message: {
          message_id: 1,
          chat: { id: "999999" }, // a stranger's chat
          from: { id: "999999", username: "stranger" },
          text: "hello from a stranger",
        },
      });

      // Fail-closed contract: with no owner configured, nothing may reach the AI.
      expect(relayed).toBeNull();
    });

    test("BEHAVIOURAL: stranger message dropped when this.chatId is undefined", async () => {
      const h = new TelegramHandler();
      h.botToken = "123456:TESTTOKEN";
      h.chatId = undefined;
      h._startTyping = () => {};
      let relayed = null;
      h.relay = {
        receiveMessage: async () => {
          relayed = true;
        },
      };

      await h.handleUpdate({
        message: { message_id: 2, chat: { id: "555" }, from: { id: "555", username: "x" }, text: "hi" },
      });
      expect(relayed).toBeNull();
    });

    test("BEHAVIOURAL REGRESSION: a configured owner chat still passes the gate", async () => {
      const h = new TelegramHandler();
      h.botToken = "123456:TESTTOKEN";
      h.chatId = "777"; // owner's chat configured
      h._startTyping = () => {};
      let relayed = null;
      h.relay = {
        receiveMessage: async (channel, payload) => {
          relayed = payload;
        },
      };

      await h.handleUpdate({
        message: { message_id: 3, chat: { id: "777" }, from: { id: "42", username: "owner" }, text: "hi" },
      });
      expect(relayed).toBeTruthy();
      expect(relayed.chatId).toBe("777");
    });

    test("SOURCE: telegram gate does not short-circuit on `this.chatId &&`", () => {
      const src = fs.readFileSync(TELEGRAM, "utf8");
      // The buggy guard: `if (this.chatId && String(message.chat?.id …) !== …)`
      expect(src).not.toMatch(/if\s*\(\s*this\.chatId\s*&&\s*String\(message\.chat\?\.id/);
      // The fix must deny when chatId is missing (fail-closed).
      expect(src).toMatch(/!\s*this\.chatId\s*\|\|/);
    });
  });

  describe("D34 — cross-channel fail-closed invariants (no silent trust-by-default)", () => {
    test("discord gate denies on empty allowlist", () => {
      const src = fs.readFileSync(path.join(REPO_ROOT, "src/chatroom/discord.js"), "utf8");
      expect(src).toMatch(/if\s*\(\s*!\s*_gateAllowedUsers\.includes\(_gateAuthorId\)\)/);
    });

    test("whatsapp gate denies on empty allowlist", () => {
      const src = fs.readFileSync(path.join(REPO_ROOT, "src/chatroom/whatsapp.js"), "utf8");
      expect(src).toMatch(/_gateAllowed\.length\s*===\s*0/);
    });

    test("relay generic gate denies on empty allowlist", () => {
      // C85 re-base: the D17 gate moved with receiveMessage into
      // relay-receivemessage-methods.js — guard reads the family.
      const src =
        // [A4 re-anchor be1c5e474] src/chatroom/relay.js 36810B/697L -> 37334B/703L (+524B/+6L): YAR lanes now read the attachment pre-processor's text via relay-lane-text.js (require + const->let + re-derive; 3 non-comment lines). Sanctioned contract change, stacked on PR #5079. This guard measured 0 failures on be1c5e474; no assertion changed.
        fs.readFileSync(path.join(REPO_ROOT, "src/chatroom/relay.js"), "utf8") +
        "\n" +
        fs.readFileSync(path.join(REPO_ROOT, "src/chatroom/relay-receivemessage-methods.js"), "utf8");
      expect(src).toMatch(/_allow\.length\s*===\s*0/);
    });
  });
});
