import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { describe, test, expect } from "vitest";
import { expectPinSnapshot, snapshotOf } from "./helpers/pin-snapshot.js"; // [Charles 11:05 pin-hardening]

/**
 * r39 - AME C33: relay-slash-commands.js topic+memory+selftest family split
 *        to relay-slash-topic-methods.js (dispatcher-delegate variant)
 *
 * WHAT HAPPENED
 * -------------
 * relay-slash-commands.js (54,620B / 1,199 lines) was a single
 * applySlashCommands(proto) mixin whose _handleSlashCommands dispatcher method
 * alone ran 1,024 lines as a flat if-chain of slash-command branches.
 * The tail family — /topics /newtopic /switch /home /deltopic /renametopic
 * /memory /history /selftest (lines 875-1192 @ pin 0559053f) — moved out as
 * a sibling prototype method `proto._handleTopicCommands` in
 * src/chatroom/relay-slash-topic-methods.js (C31/C32 chatroom playbook,
 * third variant: the zone lived INSIDE a giant method, so the head now
 * delegates and treats `undefined` as fall-through to its { handled:false }
 * footer — this preserves the CHATRO-03 /selftest semantics where the branch
 * mutates messageData.text and returns nothing).
 *
 * Family body: sha256 content snapshot (__pins__/r39-relay-slash-topic-split.json,
 * Charles 11:05 2026-11-13 pin-hardening). Sanctioned refactors re-pin in the same PR.
 * The two dispatcher locals the family closes over (msgText, _isDesktop) are
 * re-materialized in the part wrapper byte-exact from dispatcher head lines.
 * _CONFIRM_WINDOW is head-owned (shared with /safe) and injected via deps
 * (G4 proves fail-loud).
 */

const nodeRequire = createRequire(import.meta.url);
const CHAT = path.resolve(__dirname, "../../chatroom");
const HEAD_F = path.join(CHAT, "relay-slash-commands.js");
const PART_F = path.join(CHAT, "relay-slash-topic-methods.js");
const RED_LINE = 40960;

const headSrc = () => fs.readFileSync(HEAD_F, "utf8");
const partSrc = () => fs.readFileSync(PART_F, "utf8");

const ZONE_DISPATCH_FORMS = [
  'msgText === "/topics"',
  'msgText === "/newtopic"',
  'msgText === "/switch"',
  'msgText === "/home"',
  'msgText === "/deltopic"',
  'msgText === "/renametopic"',
  'msgText === "/memory"',
  'msgText === "/history"',
  'msgText === "/selftest"',
];

function freshProto() {
  const proto = {
    _sendCommandResponse: async () => {},
    _formatTopicsList: () => ["T1", "T2"],
    _confirmGates: {},
    _activeTopicId: null,
    memorySystem: { resetActiveWorkingMemory: async () => ({ ok: true }) },
  };
  const { applySlashCommands } = nodeRequire("../../chatroom/relay-slash-commands.js");
  applySlashCommands(proto);
  return proto;
}

describe("r39 G1 — head wiring is exact and singular", () => {
  test("one require + one apply + one delegate call + fall-through guard", () => {
    const src = headSrc();
    expect(
      (
        src.match(
          /const \{ applySlashTopicMethods \} = require\("\.\/relay-slash-topic-methods\.js"\); \/\/ AME C33 topic\+memory\+selftest split/g,
        ) || []
      ).length,
    ).toBe(1);
    expect((src.match(/applySlashTopicMethods\(proto, \{ _CONFIRM_WINDOW \}\);/g) || []).length).toBe(1);
    expect(
      (src.match(/const topicRes = await this\._handleTopicCommands\(channelName, messageData\);/g) || []).length,
    ).toBe(1);
    expect((src.match(/if \(topicRes !== undefined\) return topicRes;/g) || []).length).toBe(1);
  });

  test("footer stays in head (fall-through semantics owner)", () => {
    expect(headSrc()).toContain("return { handled: false };");
  });
});

describe("r39 G2 — part is a prototype-wiring mixin, dispatcher stays in head", () => {
  test("exactly one prototype assignment, zero dispatcher clones", () => {
    const src = partSrc();
    expect((src.match(/proto\._handleTopicCommands = /g) || []).length).toBe(1);
    expect(src).not.toMatch(/_handleSlashCommands\s*=\s*(async\s+)?function/); // no dispatcher redefinition (name may appear in comments)
    expect(headSrc()).not.toContain("proto._handleTopicCommands =");
  });

  test("part owns all nine family dispatch forms; head owns none", () => {
    const p = partSrc();
    const h = headSrc();
    for (const form of ZONE_DISPATCH_FORMS) {
      expect(p).toContain(form);
      expect(h).not.toContain(form);
    }
  });
});

describe("r39 G3 — behavioral identity via delegate", () => {
  test("fresh proto carries both dispatchers", () => {
    const proto = freshProto();
    expect(typeof proto._handleSlashCommands).toBe("function");
    expect(typeof proto._handleTopicCommands).toBe("function");
  });

  test("/topics routes through the delegate and returns the family contract", async () => {
    const proto = freshProto();
    const res = await proto._handleSlashCommands("desktop", { text: "/topics" });
    expect(res).toMatchObject({ success: true });
    expect(typeof res.response).toBe("string");
  });

  test("/selftest keeps CHATRO-03 semantics: mutates messageData, falls through footer", async () => {
    const proto = freshProto();
    const md = { text: "/selftest" };
    const res = await proto._handleSlashCommands("desktop", md);
    expect(res).toEqual({ handled: false });
    expect(md.text.startsWith("You are now in SELF-DIAGNOSTIC MODE")).toBe(true);
  });

  test("non-family commands still resolve in the head (/model)", async () => {
    const proto = freshProto();
    const res = await proto._handleSlashCommands("desktop", { text: "/model" });
    expect(res).toMatchObject({ success: true });
  });

  test("unmatched text falls through to footer", async () => {
    const proto = freshProto();
    const res = await proto._handleSlashCommands("desktop", { text: "not a command" });
    expect(res).toEqual({ handled: false });
  });

  test("mixin is re-entrant on a second proto (per-apply closures)", () => {
    const { applySlashTopicMethods } = nodeRequire("../../chatroom/relay-slash-topic-methods.js");
    const Probe = function () {};
    applySlashTopicMethods(Probe.prototype, { _CONFIRM_WINDOW: 30000 });
    expect(typeof Probe.prototype._handleTopicCommands).toBe("function");
  });
});

describe("r39 G4 — deps are required (fail loud, not silent)", () => {
  test("apply without deps._CONFIRM_WINDOW throws immediately", () => {
    const { applySlashTopicMethods } = nodeRequire("../../chatroom/relay-slash-topic-methods.js");
    expect(() => applySlashTopicMethods({}, {})).toThrow(/_CONFIRM_WINDOW required/);
  });
});

describe("r39 G5 — red line: both files under 40,960B", () => {
  test("head and part sizes", () => {
    expect(fs.statSync(HEAD_F).size).toBeLessThan(RED_LINE);
    expect(fs.statSync(PART_F).size).toBeLessThan(RED_LINE);
  });
});

describe("r39 G6 — part content pin (sha256) + structural anchors", () => {
  // byte-verbatim git-show pin retired 2026-11-13 (Charles 11:05 directive):
  // a pin must catch unexpected drift, not forbid sanctioned refactors.
  test("dispatcher-local anchors stay byte-exact (unconditional)", () => {
    const src = partSrc();
    expect(src).toContain('  const msgText = (messageData.text || "").trim();');
    expect(src).toContain('  const _isDesktop = channelName === "desktop";');
  });

  test("part body snapshot matches the pin", () => {
    expectPinSnapshot("r39-relay-slash-topic-split", snapshotOf(partSrc()), {
      context: { note: "whole part file; git-show byte-verbatim pin retired same PR" },
    });
  });
});
