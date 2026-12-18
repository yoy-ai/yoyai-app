/**
 * p30-u005 — PLATFORM VOICE DISCIPLINE GUARDS (Boss directive 2026-11-07)
 *
 * Boss order, verbatim intent:
 *   "if macOS voice not available then delete them all in window version
 *    and make sure future agents don't merge them same as Mac again,
 *    also mark it clear that if window only voice so Mac version don't show them."
 *
 * Three invariants locked by this file:
 *   G1  The Edge/neural voice catalog is CROSS-PLATFORM and must never contain
 *       macOS-only or Windows-only voice names masquerading as neural voices.
 *   G2  The voice picker must never hard-code a native:: option with a specific
 *       OS voice name — OS Native options come ONLY from live platform detection
 *       (tts:native-voices), so each platform shows only what it really has.
 *   G3  In ipc-handlers/tts.js, macOS-only voice names may appear ONLY inside the
 *       darwin branch, Windows-only names ONLY inside the win32 branch.
 *
 * NOTE: _VOICE_GENDER in voice-populate-family.js is a gender-LABEL map (metadata),
 * not a voice source — macOS names there are acceptable and exempt from G2.
 */
import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";
import vm from "vm";

const ROOT = path.resolve(__dirname, "../../..");
const CATALOG = path.join(ROOT, "src/renderer/js/tts-edge-voices.js");
const POPULATE = path.join(ROOT, "src/renderer/js/voice-populate-family.js");
const TTS = path.join(ROOT, "src/ipc-handlers/tts.js");

// Unambiguous macOS-premium voice names (never shipped as Windows SAPI/WinRT names)
const MACOS_ONLY = [
  "Sinji",
  "Tingting",
  "Mei-Jia",
  "Samantha",
  "Tessa",
  "Moira",
  "Fiona",
  "Karen",
  "Rishi",
  "Veena",
  "Damayanti",
  "Carmit",
  "Lekha",
  "Kanya",
  "Amira",
  "Nora",
  "Paulina",
  "Luciana",
  "Milena",
  "Yuna",
];
// Unambiguous Windows SAPI voice names (never shipped as macOS premium names)
// NOTE: 'Elsa' deliberately excluded — Azure Neural is-IS-ElsaNeural/sv-SE share the name;
// it is a cross-platform Edge catalog voice, not Windows-SAPI-only.
const WIN_ONLY = [
  "Zira",
  "Tracy",
  "Huihui",
  "Yaoyao",
  "Kangkang",
  "Peiyou",
  "Hortense",
  "Karina",
  "Sabina",
  "Catherine",
];

describe("p30-u005 — platform voice discipline (Boss 2026-11-07)", () => {
  it("G1: neural catalog contains ZERO macOS-only or Windows-only voice names", () => {
    const src = fs.readFileSync(CATALOG, "utf8");
    const offenders = [...MACOS_ONLY, ...WIN_ONLY].filter((n) => new RegExp('["(]' + n + '[\\s")"]').test(src));
    expect(offenders).toEqual([]);
  });

  it("G1b: every catalog voice id is an Azure/Edge ShortName (locale-prefixed Neural)", () => {
    const src = fs.readFileSync(CATALOG, "utf8");
    const ctx = { window: {}, console };
    vm.createContext(ctx);
    vm.runInContext(src + "\nthis.X = EDGE_VOICES_RAW;", ctx);
    const bad = [];
    for (const [lang, list] of Object.entries(ctx.X)) {
      for (const [id] of list) {
        if (!/^[a-z]{2,3}-[A-Za-z]{2,4}(-[A-Za-z]{2,4})?-[A-Za-z0-9]+Neural$/.test(id)) {
          bad.push(lang + ":" + id);
        }
      }
    }
    expect(bad).toEqual([]);
  });

  it("G2: picker never hard-codes a native::<VoiceName> option", () => {
    const src = fs.readFileSync(POPULATE, "utf8");
    // hard-coded = "native::Sinji" style literals; live = "native::" + v.name
    expect(src).not.toMatch(/native::[A-Za-z]/);
  });

  it("G3: macOS-only voices appear ONLY in darwin-scoped code (tts.js)", () => {
    const src = fs.readFileSync(TTS, "utf8");
    const hStart = src.indexOf('"tts:native-speak"');
    expect(hStart).toBeGreaterThan(-1);
    const winBranch = src.indexOf('} else if (process.platform === "win32") {', hStart);
    expect(winBranch).toBeGreaterThan(-1);
    const hEnd = src.indexOf('"tts:native-voices"', winBranch);
    const darwinSeg = src.slice(hStart, winBranch);
    const winSeg = src.slice(winBranch, hEnd > 0 ? hEnd : src.length);
    // Windows branch must never speak with a macOS-only voice name
    const winOffenders = MACOS_ONLY.filter((n) => new RegExp('["(]' + n + '[\\s")]').test(winSeg));
    expect(winOffenders).toEqual([]);
    // macOS branch must never hard-code a Windows-only voice name
    const macOffenders = WIN_ONLY.filter((n) => new RegExp('["(]' + n + '[\\s")]').test(darwinSeg));
    expect(macOffenders).toEqual([]);
  });

  it("G3b: macOS-only names OUTSIDE both platform branches are inline platform-guarded", () => {
    const src = fs.readFileSync(TTS, "utf8");
    const hStart = src.indexOf('"tts:native-speak"');
    expect(hStart).toBeGreaterThan(-1);
    const winBranch = src.indexOf('} else if (process.platform === "win32") {', hStart);
    expect(winBranch).toBeGreaterThan(-1);
    const hEnd = src.indexOf('"tts:native-voices"', winBranch);
    // Strip BOTH platform-branch bodies before scanning — code inside the darwin
    // branch is darwin-scoped by definition (G3 covers cross-branch leakage).
    const outside =
      src.slice(0, hStart) + src.slice(winBranch, hEnd > 0 ? hEnd : src.length) + (hEnd > 0 ? src.slice(hEnd) : "");
    for (const line of outside.split("\n")) {
      for (const n of MACOS_ONLY) {
        if (new RegExp('"' + n + '"').test(line)) {
          expect(
            /darwin|macOS/i.test(line) || line.trim().startsWith("//"),
            "unguarded macOS voice outside platform branches: " + line.trim(),
          ).toBe(true);
        }
      }
    }
  });
});
