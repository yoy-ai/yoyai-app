// regenerate-history-text.test.js — the regression test that was MISSING when #4371 shipped the fix.
//
// WHY THIS FILE EXISTS (Charles, 2026-11-22 21:30). /regenerate re-ran "nothing" in the real app because the history scan
// read `m.content`, but topic-history rows store the bubble text as `m.text` (topic-history-family.js:406 already writes
// `m.text || m.content`). #4371 fixed the scan, and the audit correctly refused to accept it: a root cause without a named
// test that fails BEFORE the fix is a story, not a guarantee. So this test pins the exact contract:
//
//   a user row that carries only .text MUST be found  (this is what broke)
//   a user row that carries only .content still works (the old shape must not regress)
//   no user row at all -> the user is told, not silently ignored
//
// On parent e6214e689 the first case returns "Nothing to regenerate" and this file fails. That is the point.

import { describe, it, expect, vi } from "vitest";

// The slash table is a mixin over a Relay prototype; import the module and pull the proto it decorates so we do not have
// to boot Electron. Same pattern the other relay-* tests use.
async function loadRegenerate(history) {
  // The table decorates a Relay prototype: applySlashCommandTable(proto). Build a bare proto instead of booting Electron.
  const mod = await import("../../chatroom/relay-slash-command-table.js");
  const apply = mod.default?.applySlashCommandTable || mod.applySlashCommandTable;
  if (typeof apply !== "function") throw new Error("applySlashCommandTable not exported");
  const proto = {};
  apply(proto);
  if (typeof proto._slashRegenerate !== "function") {
    throw new Error("could not locate _slashRegenerate on the relay prototype");
  }
  const ctx = Object.create(proto);
  ctx.history = history;
  ctx.logger = { debug() {}, info() {} };
  // _respond goes through relay._sendCommandResponse; the "nothing to regenerate" branch is the only one that needs it.
  ctx._sendCommandResponse = async () => ({ success: true });
  return ctx;
}

describe("/regenerate history scan", () => {
  it("finds a user turn stored as .text — the shape topic-history actually produces", async () => {
    const ctx = await loadRegenerate([
      { role: "user", text: "what is a paperclip used for?" },
      { role: "assistant", text: "It clips paper." },
    ]);
    const messageData = { text: "/regenerate" };
    const res = await ctx._slashRegenerate("topic-1", messageData);

    // It must fall through to the normal pipeline with the PREVIOUS question restored, not answer "nothing".
    expect(res).toEqual({ handled: false });
    expect(messageData.text).toBe("what is a paperclip used for?");
    expect(messageData._isRegenerate).toBe(true);
  });

  it("still accepts the legacy .content shape", async () => {
    const ctx = await loadRegenerate([
      { role: "user", content: "legacy row" },
      { role: "assistant", content: "ok" },
    ]);
    const messageData = { text: "/regenerate" };
    const res = await ctx._slashRegenerate("topic-1", messageData);
    expect(res).toEqual({ handled: false });
    expect(messageData.text).toBe("legacy row");
  });

  it("takes the most recent user turn, skipping assistant rows and empty ones", async () => {
    const ctx = await loadRegenerate([
      { role: "user", text: "first question" },
      { role: "assistant", text: "first answer" },
      { role: "user", text: "   " },
      { role: "user", text: "second question" },
      { role: "assistant", text: "second answer" },
    ]);
    const messageData = { text: "/regenerate" };
    await ctx._slashRegenerate("topic-1", messageData);
    expect(messageData.text).toBe("second question");
  });

  it("tells the user when there is genuinely no earlier question", async () => {
    const ctx = await loadRegenerate([{ role: "assistant", text: "hello" }]);
    const messageData = { text: "/regenerate" };
    const res = await ctx._slashRegenerate("topic-1", messageData);
    expect(res).not.toEqual({ handled: false });
    expect(messageData._isRegenerate).toBeUndefined();
  });
});
