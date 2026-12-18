// W1110-A108 pin: tts-speak-functions.js silent-catch sentinels stay put.
// Anchored to src/renderer/js/tts-speak-functions.js @ W1110-A108 (717 lines).
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FILE = path.resolve(__dirname, "../../renderer/js/tts-speak-functions.js");

// Single owner for the file read. src()/lines() were plain readers, so this pin
// re-read the same 717-line file 10x per run (A108-1/3/4/5 each read it twice,
// A108-0 and A108-2 once). One read now backs both views.
let _src;
const src = () => (_src ??= fs.readFileSync(FILE, "utf8"));
let _lines;
const lines = () => (_lines ??= src().split("\n"));

// Single owner for the pinned shape: `catch (<param>) {` + one sentinel comment.
// Each pin used to hand-spell that boilerplate itself - 6 separate spellings of
// the same shape. The sentinel TEXT stays spelled out at every pin (that text
// IS the assertion); only the catch/newline/comment-open machinery moves here.
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const catchOpens = (param) => String.raw`catch \(${esc(param)}\) \{\s*\n\s*\/\* `;
const sentinelCatch = (param, text) => catchOpens(param) + esc(text);
const bareCatch = (param) => String.raw`catch \(${esc(param)}\) \{\}`;

// The sentinel TEXT is the assertion, so it stays spelled out at each pin;
// wrapping it in a RegExp is not, so that happens in one place.
const sentinelRe = (param, text) => new RegExp(sentinelCatch(param, text));

// Single owner for "locate the anchor, hold the test to it existing, hand back
// the window". A108-3 and A108-4 were byte-identical copies of this 4-step
// dance (indexOf -> assert > -1 -> slice) differing only in anchor text, window
// size and sentinel; A108-1 spelled the same dance line-wise. If the anchor
// ever goes missing, both window owners fail loudly instead of the pin silently
// asserting against an empty string.
const beforeAnchor = (anchor, chars) => {
  const k = src().indexOf(anchor);
  expect(k).toBeGreaterThan(-1);
  return src().slice(k - chars, k);
};
const lineWindow = (pattern, n) => {
  const i = lines().findIndex((l) => pattern.test(l));
  expect(i).toBeGreaterThan(-1);
  return lines()
    .slice(i, i + n)
    .join("\n");
};

describe("W1110-A108 tts-speak-functions sentinel pins", () => {
  it("A108-0 file surface: exists, >700 lines, speakText seam intact", () => {
    expect(fs.existsSync(FILE)).toBe(true);
    const L = lines();
    expect(L.length).toBeGreaterThan(700);
    expect(L.filter((l) => /function speakText\(/.test(l)).length).toBe(1);
  });

  it("A108-1 bus claim cancel catch carries best-effort sentinel", () => {
    expect(lineWindow(/claim\(owner\)/, 12)).toMatch(sentinelRe("_", "best-effort: speechSynthesis.cancel may throw"));
  });

  it("A108-2 espeak-route fall-through catch carries expected-degradation sentinel", () => {
    const zone = src().match(
      new RegExp(String.raw`esOk[\s\S]{0,900}?` + sentinelCatch("e", "expected: espeak-route degrade")),
    );
    expect(zone).not.toBeNull();
  });

  it("A108-3 native/edge D40-F001 fall-through catch carries expected sentinel", () => {
    expect(beforeAnchor("// D40-F001: do NOT return here", 400)).toMatch(
      sentinelRe("e", "expected: native::/edge:: degrade"),
    );
  });

  it("A108-4 30s safety cancel catch carries best-effort sentinel", () => {
    expect(beforeAnchor("kill stalled utterance", 450)).toMatch(sentinelRe("_", "best-effort: cancel may throw"));
  });

  it("A108-5 regression guard: zero bare catch(_){} remain in this file", () => {
    expect(src()).not.toMatch(new RegExp(bareCatch("_")));
    expect(src()).not.toMatch(new RegExp(catchOpens("e") + String.raw`fall through \*\/\s*\n\s*\}`));
  });
});
