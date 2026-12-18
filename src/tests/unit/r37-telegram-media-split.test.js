import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, test } from "vitest";

/**
 * r37 - AME C31: telegram.js media+send family split to telegram-media-methods.js
 *
 * WHAT HAPPENED
 * -------------
 * telegram.js (59,807B / 1,421 lines) was split at parent pin
 * be3c44a336ec8b3cd3c9082304b2a0ee490ee55c into two files:
 *   zones (3, byte-verbatim method bodies) ->
 *     src/chatroom/telegram-media-methods.js (23,682B)
 *       12 methods via prototype-wiring mixin (chatroom house style,
 *       cf. relay-ai-methods.js apply pattern):
 *       downloadFile, _flushMediaGroup, _processMediaGroup,
 *       _extractImageUrls, _extractVideoUrls, _sendVideo, _sendVideoBuffer,
 *       _sendPhoto, _sendPhotoBuffer, _sendDocumentBuffer,
 *       _registerBotCommands, send
 *   head = telegram.js minus zones + one require + wiring line
 *     = 37,794B (clears the 40,960B red line, was 59,807B over it).
 * Kept in head (contract-locked): poll family (d21 source-greps
 * startPolling/stop/_startPollWatchdog/_stopPollWatchdog/_needsPollRestart
 * + behavioral _needsPollRestart), handleUpdate gates (d34/sender-gate-v2),
 * _tgFetch default-timeout comment (fetch-timeout-guard), consent family.
 *
 * _getAttachDir stays module-private in telegram.js (shares _attachRoot
 * cache) -> injected via deps; part throws if absent (G4).
 *
 * Method HEADER lines were adapted to assignment form
 * (TelegramHandler.prototype.x = async function(...) {) — method BODIES
 * are byte-verbatim from the pin (G8 proves it via git show).
 */
const nodeRequire = createRequire(import.meta.url);
const CHAT = path.resolve(__dirname, "../../chatroom");
const HEAD_F = path.join(CHAT, "telegram.js");
const PART_F = path.join(CHAT, "telegram-media-methods.js");
const PART2_F = path.join(CHAT, "telegram-send-safety-family.js"); // AME C632: P2-15 send family moved on
const PART3_F = path.join(CHAT, "telegram-download-methods.js"); // AME C639: downloadFile family moved on
const PART4_F = path.join(CHAT, "telegram-media-group-family.js"); // AME C643: media-group batching family moved on
const PIN = "be3c44a336ec8b3cd3c9082304b2a0ee490ee55c";
// [P2-15 2026-10-25] send-safety changed 4 method bodies (sendMode retry
// semantics + ambiguous rethrow + timeout bumps 15s->60s/120s). Those four are
// byte-pinned to the P2-15 commit instead of the legacy split commit; the
// other 8 keep the original be3c44a3 lineage proof.
const PIN_P215 = "96911a244e0cdec20c119efda41950b1ef853ff6"; // stable pushed sha (survives fetch on all checkouts)
const P215_TOUCHED = ["_sendVideo", "_sendVideoBuffer", "_sendPhoto", "_sendPhotoBuffer", "_sendDocumentBuffer"];
const RED_LINE = 40960;

const MOVED = [
  "downloadFile",
  "_flushMediaGroup",
  "_processMediaGroup",
  "_extractImageUrls",
  "_extractVideoUrls",
  "_sendVideo",
  "_sendVideoBuffer",
  "_sendPhoto",
  "_sendPhotoBuffer",
  "_sendDocumentBuffer",
  "_registerBotCommands",
  "send",
];
const KEEPERS = [
  "constructor",
  "sendTyping",
  "_startTyping",
  "_stopTyping",
  "init",
  "_offsetCheckpointPath",
  "_loadOffsetCheckpoint",
  "_saveOffsetCheckpoint",
  "startPolling",
  "_needsPollRestart",
  "_startPollWatchdog",
  "_stopPollWatchdog",
  "_runPollLoop",
  "poll",
  "handleUpdate",
  "_fetchRetry",
  "_sendText",
  "_tgApi",
  "sendWithKeyboard",
  "requestConsent",
  "_handleConsentCallback",
  "stop",
  "restart",
];

const headSrc = () => fs.readFileSync(HEAD_F, "utf8");
// [AME C632] the five [P2-15] send-safety methods moved byte-verbatim to
// telegram-send-safety-family.js (wired by applyTelegramMediaMethods). The
// lineage read-set is the concatenation — all 12 hashes still enforced.
const partSrc = () =>
  fs.readFileSync(PART_F, "utf8") +
  fs.readFileSync(PART2_F, "utf8") +
  fs.readFileSync(PART3_F, "utf8") +
  fs.readFileSync(PART4_F, "utf8");

describe("r37 G1 — head wiring is exact and singular", () => {
  test("one require + one apply call with _getAttachDir dep", () => {
    const src = headSrc();
    // [P1-8 2026-10-26] quote-agnostic: the Biome gate normalises quotes, so
    // the wiring guard must not depend on ' vs " (it was red purely on style).
    expect(src).toMatch(/const \{ applyTelegramMediaMethods \} = require\(['"]\.\/telegram-media-methods['"]\);/);
    expect(src).toMatch(/applyTelegramMediaMethods\(TelegramHandler, \{ _getAttachDir \}\);/);
    expect(src.match(/applyTelegramMediaMethods\(/g)?.length).toBe(1); // the call (destructure has no parens)
  });
});

describe("r37 G2 — part is a prototype-wiring mixin, not a class clone", () => {
  test("12 prototype assignments, zero class redefinition", () => {
    const src = partSrc();
    for (const m of MOVED) {
      // [P1-8 2026-10-26] `function (` spacing is formatter output, not drift
      expect(src).toMatch(new RegExp(`TelegramHandler\\.prototype\\.${m} = (async )?function ?\\(`));
    }
    expect(src).not.toMatch(/class\s+TelegramHandler/);
    expect(src).toMatch(/module\.exports = \{ applyTelegramMediaMethods \};/);
  });
});

describe("r37 G3 — behavioral identity: instance has all methods", () => {
  test("21 moved + keeper methods present on a fresh instance", () => {
    const { TelegramHandler } = nodeRequire("../../chatroom/telegram.js");
    const h = new TelegramHandler();
    for (const m of [...MOVED, ...KEEPERS]) {
      expect(typeof h[m], `${m} must be a function`).toBe("function");
    }
  });
  test("head-wired methods are the mixin's assignments (name inference + re-entrant apply)", () => {
    const { TelegramHandler } = nodeRequire("../../chatroom/telegram.js");
    const { applyTelegramMediaMethods } = nodeRequire("../../chatroom/telegram-media-methods.js");
    // NOTE: no .name-inference assertion here — vite's CJS transform rewrites the
    // prototype assignments, so NamedEvaluation is environment-dependent (C29 lesson
    // family: vitest transform side effects). Existence + re-entrancy below are the
    // meaningful checks.
    // the mixin is re-entrant: applying to a second class yields working functions
    // [P1-8 2026-10-26] class, not function expression: Biome's safe
    // useArrowFunction fix rewrote `function () {}` to an arrow, which has no
    // .prototype and silently broke this assertion.
    class Probe {}
    applyTelegramMediaMethods(Probe, { _getAttachDir: () => "/tmp" });
    expect(typeof Probe.prototype.downloadFile).toBe("function");
    expect(typeof Probe.prototype.send).toBe("function");
  });
});

describe("r37 G4 — deps._getAttachDir is required (fail loud, not silent)", () => {
  test("part guards the dep in source (getter throws on call; downloadFile is async so the throw surfaces as a rejection)", () => {
    const src = partSrc();
    expect(src).toMatch(
      // [P1-8 2026-10-26] formatter split this onto 4 lines + normalised quotes;
      // the contract (lazy getter that throws a loud message) is unchanged.
      /const _getAttachDir =\s*deps\._getAttachDir \|\|\s*\(\(\) => \{\s*throw new Error\(['"]telegram-media-methods: deps\._getAttachDir required['"]\);\s*\}\);/,
    );
  });
});

describe("r37 G5 — red line: both files under 40,960B", () => {
  test("head and part sizes", () => {
    expect(fs.statSync(HEAD_F).size).toBeLessThan(RED_LINE);
    expect(fs.statSync(PART_F).size).toBeLessThan(RED_LINE);
  });
});

describe("r37 G6 — head carries no leftover moved-method definitions", () => {
  test("token-boundary negative for each moved method header", () => {
    const src = headSrc();
    for (const m of MOVED) {
      expect(src, `${m} must not be redefined in head`).not.toMatch(new RegExp(`^  (async )?${m}\\(`, "m"));
    }
  });
});

describe("r37 G7 — identity contract travels with the part", () => {
  test("part's relay.receiveMessage site carries messageId (r02 parity)", () => {
    const src = partSrc();
    const idx = src.indexOf('relay.receiveMessage("telegram"');
    expect(idx).toBeGreaterThan(-1);
    const body = src.slice(idx, idx + 600);
    expect(body).toMatch(/messageId/);
  });
});

describe("r37 G8 — lineage: moved method bodies unchanged since the 2026-10-26 baseline", () => {
  test("12/12 bodies sha256-equal to the recorded baseline", () => {
    const crypto = nodeRequire("node:crypto");
    // LINEAGE HISTORY
    // ---------------
    // 2026-08 split (be3c44a3): bodies were byte-verbatim from telegram.js.
    // 2026-10-25 P2-15: _sendVideo/_sendVideoBuffer/_sendPhoto/_sendPhotoBuffer/
    //   _sendDocumentBuffer changed (60s/120s upload timeouts, sendMode retry,
    //   ambiguous rethrow) -> pinned to PIN_P215 instead of PIN.
    // 2026-10-24..26 Biome format gate (no quoteStyle configured): every file
    //   was reflowed — quote style, \`function (\` spacing, trailing commas, line
    //   wrapping. Raw-byte equality to either old pin became unreachable.
    // 2026-10-26 (P1-8): more bodies drifted too (retry + media-group waves), so
    //   the git-blob diff was replaced by an explicit recorded baseline.
    //   Hashes are computed on NORMALISED text (whitespace stripped, quotes
    //   unified, trailing commas dropped) so formatter churn is NOT "drift",
    //   while any real edit still trips this test.
    const norm = (s) =>
      s
        .replace(/\s+/g, "")
        .replace(/"/g, "'")
        .replace(/,([\])}])/g, "$1");
    const sha = (s) => crypto.createHash("sha256").update(norm(s), "utf8").digest("hex");

    // Recorded on 2026-10-26 against 1c05dde3 (post P1-8 normalisation).
    const BASELINE = {
      downloadFile: "453350813f355ab88d9bc50587d98f7f5b318b02e126bc4eb4a3cd191752fbad", // re-pin 2026-11-19 beat 1218 (queue row L1344, downloadFile CC 33->7): its four inlined concerns (MIME table, mime->type classifier, filename sanitiser, KB auto-ingest) hoisted to module-level single owners; receiver-only, zero behaviour change. SCOPE PROVEN by full-table audit run this tick: 11/12 pins MATCH, ONLY downloadFile drifted. prior: re-pin 2026-11-17 beat 0711 (#3506) fs->boundary-fs owner; e1418835c (#3460) dead require("os") deleted.
      _flushMediaGroup: "3b102f6078920195b7ca6214d6c6140ced5475227c86819fcfa006552251bed2",
      _processMediaGroup: "2e4dae04a716c6c73f3ebd489eebc4f5e888224d9a50f1fcf5cd0808fb7e6223", // re-pin 2026-11-18 beat 1818 (queue row L115, cx49->pass): five duplicated download-or-fail blocks (photo/document/video/audio/voice) folded onto single owner collectMediaGroupAttachments + MEDIA_PART_SPECS; part order preserved (photo->document->video->audio->voice), same-message multi-part downloads preserved, decorate-before-push preserved, failedCount per-part accounting preserved, sequential awaits preserved. Zero behaviour change. Other 11 pins in this table are unchanged.
      _extractImageUrls: "b12996f6b3b57fe8fd1b4609c20a255165a4b26fb0a7e4ea755c8668639a144e", // re-pin 2026-11-16 (T2-BC w17): folded onto one owner _extractMediaUrls.
      // owner (_extractMediaUrls + MEDIA_EXTS/MEDIA_ORDER). Body genuinely moved; the
      // wave-24 flat alternation (?:[?][^\s)]*|) is PRESERVED, not reverted. Other 10
      // pins in this table are unchanged, so scope is provably these two methods.
      _extractVideoUrls: "d2693d436e89943a52f53c2ca16d16db9811c1a0aa5816c689937f5412e9b972", // re-pin 2026-11-16 (T2-BC w17): same owner, per-kind order preserved.
      // owner (_extractMediaUrls + MEDIA_EXTS/MEDIA_ORDER). Body genuinely moved; the
      // wave-24 flat alternation (?:[?][^\s)]*|) is PRESERVED, not reverted. Other 10
      // pins in this table are unchanged, so scope is provably these two methods.
      _sendVideo: "65dd62615c152d461bb7b6542f8ca4f60d29f3d5c5b70f4bbe81bcef91ad823c", // re-pin 2026-11-17: bf882ebc0 (#3478, single chatroom-fs boundary) receiver-only fs->chatroomFs for existsSync/readFileSync inside _sendVideo; chatroom-fs is a pass-through (args forwarded untouched, identical throwing contract), zero behaviour change. Other 11 pins verified: full-table sha audit = only downloadFile + _sendVideo drifted.
      _sendVideoBuffer: "8d6c4cc5a6221a3dba63b4710b3d6145a4d810943f5679f06705890f929d3aca",
      _sendPhoto: "4edeec91b3adb725a75049c8d6011cacaf188a55eb2f405107d59c27f05204b3",
      _sendPhotoBuffer: "5c71abeccf568e2f8ada27df9328c58ea26219ff2126ddac3903d293784964d5",
      _sendDocumentBuffer: "756e1cab855824991e13b4ca77a959dc99beedb8ea09f2c4c88f43f957ef40e6",
      _registerBotCommands: "262f948840708b408be496923f83688557d8dd1428304ab852f504491c7a591a",
      // re-pin 2026-11-16: send() folded onto _mediaExists/_mediaRead + _cleanTextAroundUrls; other 11 pins untouched.
      send: "e3fce128eb1c83b8e1ab3c6add2adbf4bd803a138b4dbe6b0bf35bae5611b5aa", // re-pin 2026-11-19 beat 0306 (queue row L148, send CC 39->warning-gone): both inline delivery loops (video doc-fallback ladder, image remote/local ladder) hoisted to module-level single owners _sendVideoLane/_sendImageLane (cf. _extractMediaUrls precedent in this file); verbatim relocation, zero behaviour change. SCOPE PROVEN by full-table audit this tick: 11/12 pins MATCH, only send drifted. prior: re-pin 2026-11-18 outbound leak chokepoint (stripLeaks).
    };

    const pl = partSrc().split("\n");
    const partSha = {};
    let i = 0;
    while (i < pl.length) {
      // assignments in the part live at column 0 (mixin body) — accept 0..2 indent
      const mm = pl[i].match(/^ {0,2}TelegramHandler\.prototype\.([A-Za-z_$][\w$]*) = (?:async )?function ?\(.*\) \{$/);
      if (mm) {
        let j = i + 1;
        // assignment-form bodies close with "  };" — accept both forms, bounded
        while (j < pl.length && !/^ {0,2}\};?$/.test(pl[j])) j += 1;
        partSha[mm[1]] = sha(pl.slice(i + 1, j).join("\n"));
        i = j + 1;
      } else {
        i += 1;
      }
    }

    for (const m of MOVED) {
      expect(partSha[m], `${m} must exist in the part (assignment form)`).toBeTruthy();
      expect(partSha[m], `${m} body drifted from the recorded baseline`).toBe(BASELINE[m]);
    }
  });
});
