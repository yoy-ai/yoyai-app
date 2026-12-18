// AME C598 pin — relay.js _buildUnifiedSystemPrompt band verbatim cut to
// relay-pm-unifiedprompt-family.js (50,918B→49,498B / 1,022L→993L).
// Pins: family existence+geometry, host delegate marker survival (r58/r61/r62/
// r64/r65 boundary), verbatim band census, wiring (require once / apply once),
// and live delegation behavior through the exported chatroomRelay instance.
import { describe, test, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(__dirname, "../../..");
const RELAY_F = path.join(REPO, "src/chatroom/relay.js");
const FAM_F = path.join(REPO, "src/chatroom/relay-pm-unifiedprompt-family.js");

const relay = fs.readFileSync(RELAY_F, "utf8");
const relayWiring = relay + fs.readFileSync(path.join(path.dirname(RELAY_F), "relay-apply-mixins.js"), "utf8");
const fam = fs.readFileSync(FAM_F, "utf8");
const rLines = relay.split("\n");
const fLines = fam.split("\n");

describe("r144: relay unified-prompt band split (C598)", () => {
  test("G1: family file exists with pinned geometry", () => {
    expect(fs.statSync(FAM_F).size).toBe(2207); // C598 exact
    expect(fLines.length - 1).toBe(46); // C598 exact
  });

  test("G2: host delegate keeps boundary marker def line in-file (r58/r61/r62/r64/r65 markers survive)", () => {
    const marker = rLines.filter((l) => /^ {2}_buildUnifiedSystemPrompt\(/.test(l));
    expect(marker.length).toBe(1); // delegate def line — NOT cut
    const del = rLines.filter((l) =>
      l.includes(
        "this._pmUnifiedPrompt(personality, activeModel, messageData, liveConfig, memoryContext, topicContext);",
      ),
    );
    expect(del.length).toBe(1); // one-line delegate body
  });

  test("G3: verbatim band census — family carries the context.js call + fallback join", () => {
    // try-branch: context.js buildSystemPrompt with full tier + topic isolation arg
    expect(
      fLines.filter((l) => l.includes('"full", // always full tier — system prompt never compressed')).length,
    ).toBe(1);
    expect(
      fLines.filter((l) => l.includes("topicContext, // TOPIC ISOLATION: request-bound topic overrides global AWM"))
        .length,
    ).toBe(1);
    // short-prompt + error fallbacks (logger.debug strings, verbatim)
    expect(
      fLines.filter((l) =>
        l.includes('logger.debug("[Relay] buildSystemPrompt returned short prompt, falling back to inline")'),
      ).length,
    ).toBe(1);
    expect(
      fLines.filter((l) =>
        l.includes('logger.debug("[Relay] buildSystemPrompt error, using inline fallback:", e.message)'),
      ).length,
    ).toBe(1);
    // fallback: personality prompt via host proto + memory join
    expect(
      fLines.filter((l) =>
        l.includes("const personalityPrompt = this._buildPersonalityPrompt(personality, activeModel);"),
      ).length,
    ).toBe(1);
    expect(fLines.filter((l) => l.includes('return parts.join("\\n\\n");')).length).toBe(1);
    // band body is GONE from host (only the delegate remains)
    expect(relay.includes("always full tier")).toBe(false);
    expect(relay.includes("TOPIC ISOLATION: request-bound topic overrides global AWM")).toBe(false);
  });

  test("G4: wiring — require once, apply once, family require sits after ACO sibling", () => {
    expect(
      (
        relayWiring.match(
          /const \{ applyPmUnifiedPromptMethods \} = require\("\.\/relay-pm-unifiedprompt-family"\);/g,
        ) || []
      ).length,
    ).toBe(1);
    expect(
      (relayWiring.match(/applyPmUnifiedPromptMethods\(ChatroomRelay\.prototype\); \/\/ AME C598/g) || []).length,
    ).toBe(1);
    const reqAco = relayWiring.indexOf('require("./relay-pm-aco")');
    const reqFam = relayWiring.indexOf('require("./relay-pm-unifiedprompt-family")');
    expect(reqFam).toBeGreaterThan(reqAco);
    const appAco = relayWiring.indexOf("applyPmAcoMethods(ChatroomRelay.prototype); // AME C508");
    const appFam = relayWiring.indexOf("applyPmUnifiedPromptMethods(ChatroomRelay.prototype); // AME C598");
    expect(appFam).toBeGreaterThan(appAco);
  });

  test("G5: host no longer imports buildSystemPrompt directly (family owns it)", () => {
    expect(relay.includes('const { buildSystemPrompt } = require("../runtime/sdk/context");')).toBe(false);
    expect(fam.includes('const { buildSystemPrompt } = require("../runtime/sdk/context");')).toBe(true);
  });

  test("G6: live delegation — chatroomRelay instance routes through the family mixin", () => {
    // plain-node require (electron resolves to path string outside runtime)
    const mod = require(path.join(REPO, "src/chatroom/relay.js"));
    const inst = mod.chatroomRelay;
    expect(typeof inst._buildUnifiedSystemPrompt).toBe("function");
    expect(typeof inst._pmUnifiedPrompt).toBe("function");
    // fallback path: this.config undefined-ish -> context.js throws short/err -> inline join
    const out = inst._buildUnifiedSystemPrompt(
      { aiName: "Pin" },
      { provider: "x", model: "y" },
      { text: "hi" },
      {},
      null,
      null,
    );
    expect(typeof out).toBe("string");
    expect(out.length).toBeGreaterThan(0);
  });
});
