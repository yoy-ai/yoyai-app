// r146 - AME C601: relay.js _processMessage user-intake band cut (L414-485 -> family)
// YOY Link user-history tracking + desktop-user phone mirror + session record +
// telemetry message_submitted + tool-executor source wiring. Verbatim cut,
// delegate contract: in (channelName, messageData) / out none / deps(this):
// yoyLinkRef, sessionManager, telemetry, toolExecutor; deps(module): logger.
import { describe, test, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { assertRelayHostGeometry } from "./helpers/relay-host-geometry.js"; // single owner (relay geometry)

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const CHATROOM_DIR = path.join(REPO, "src/chatroom");
const relaySrc = fs.readFileSync(path.join(CHATROOM_DIR, "relay.js"), "utf8");
// [2026-11-07 retarget] C634 moved the mixin wiring block to relay-apply-mixins.js —
// wiring asserts (G4) read the concat; geometry asserts keep relay.js-only.
const relayWiringSrc = relaySrc + fs.readFileSync(path.join(CHATROOM_DIR, "relay-apply-mixins.js"), "utf8");
const famSrc = fs.readFileSync(path.join(CHATROOM_DIR, "relay-pm-userintake-family.js"), "utf8");
const rLines = relaySrc.split("\n");
const fLines = famSrc.split("\n");

describe("r146: relay user-intake family split (C601)", () => {
  test("G1: host geometry via single owner + delegate sits inside _processMessage", () => {
    assertRelayHostGeometry(path.join(CHATROOM_DIR, "relay.js"), rLines); // single owner: helpers/relay-host-geometry.js — do NOT re-pin per-suite
    const defIdx = rLines.findIndex((l) => /^  async _processMessage\(channelName, messageData\) \{/.test(l));
    const nextIdx = rLines.findIndex((l) => /^  _buildUnifiedSystemPrompt\(/.test(l));
    expect(defIdx).toBeGreaterThanOrEqual(0);
    expect(nextIdx).toBeGreaterThan(defIdx);
    const body = rLines.slice(defIdx, nextIdx);
    expect(body.filter((l) => l.includes("await this._pmUserIntake(channelName, messageData);")).length).toBe(1);
  });

  test("G2: family owns the verbatim band — 72-line census markers", () => {
    expect(
      fLines.filter((l) => l.includes('this.yoyLinkRef?.trackMessage("user", _userHistoryText, _histMedia);')).length,
    ).toBe(1);
    expect(
      fLines.filter((l) => l.includes('this.sessionManager.recordMessage("user", (messageData.text || "").length);'))
        .length,
    ).toBe(1);
    expect(fLines.filter((l) => l.includes("const _mirrorPayload = JSON.stringify({")).length).toBe(1);
    expect(fLines.filter((l) => l.includes("this.toolExecutor.setRequestSource(source);")).length).toBe(1);
    expect(fLines.filter((l) => l.includes('"message_submitted",')).length).toBe(1);
    expect(
      fLines.filter((l) => l.includes('logger.debug("[Relay] Desktop-user mirror push failed:", _me.message);')).length,
    ).toBe(1);
  });

  test("G3: host no longer carries the band (definition-form markers gone)", () => {
    expect(relaySrc.includes('trackMessage("user", _userHistoryText')).toBe(false);
    expect(relaySrc.includes("const _mirrorPayload = JSON.stringify({")).toBe(false);
    expect(relaySrc.includes("const sessionInfo = this.sessionManager.recordMessage(")).toBe(false);
    expect(relaySrc.includes("// v1.5.202: Track user messages in YOY Link history buffer")).toBe(false);
  });

  test("G4: wiring — require once, apply once, family require sits after C599 sibling", () => {
    expect(
      (
        relayWiringSrc.match(
          /const \{ applyPmUserIntakeMethods \} = require\("\.\/relay-pm-userintake-family"\);( \/\/ AME C601 mixin)?/g, // [2026-11-07] trailing comment optional (C634 mixin-block move dropped it)
        ) || []
      ).length,
    ).toBe(1);
    expect(
      (relayWiringSrc.match(/applyPmUserIntakeMethods\(ChatroomRelay\.prototype\); \/\/ AME C601/g) || []).length,
    ).toBe(1);
    const reqT = relayWiringSrc.indexOf('require("./relay-pm-transparency-family")');
    const reqU = relayWiringSrc.indexOf('require("./relay-pm-userintake-family")');
    const appT = relayWiringSrc.indexOf("applyPmTransparencyMethods(ChatroomRelay.prototype);");
    const appU = relayWiringSrc.indexOf("applyPmUserIntakeMethods(ChatroomRelay.prototype);");
    expect(reqU).toBeGreaterThan(reqT);
    expect(appU).toBeGreaterThan(appT);
  });

  test("G5: family requires logger only (no host imports leaked into family)", () => {
    expect(famSrc.includes('const logger = require("../runtime/logger");')).toBe(true);
    const reqs = (famSrc.match(/require\(/g) || []).length;
    expect(reqs).toBe(1);
  });

  test("G6: live delegation — chatroomRelay instance routes intake through the mixin", async () => {
    const { chatroomRelay } = await import(path.join(CHATROOM_DIR, "relay.js"));
    const inst = Object.create(chatroomRelay);
    expect(typeof inst._pmUserIntake).toBe("function");
    const calls = [];
    inst.yoyLinkRef = { trackMessage: (...a) => calls.push(["track", ...a]), registeredDevices: [] };
    inst.sessionManager = {
      recordMessage: (...a) => {
        calls.push(["session", ...a]);
        return {};
      },
    };
    inst.telemetry = null;
    inst.toolExecutor = {
      setRequestSource: (s) => calls.push(["src", s]),
      setRequestChannel: (c) => calls.push(["chan", c]),
    };
    await inst._pmUserIntake("desktop", { text: "hello intake", displayText: "hello intake" });
    expect(calls.some((c) => c[0] === "track" && c[2] === "hello intake")).toBe(true);
    expect(calls.some((c) => c[0] === "session")).toBe(true);
    expect(calls.some((c) => c[0] === "src" && c[1] === "__desktop_ui__")).toBe(true);
  });
});
