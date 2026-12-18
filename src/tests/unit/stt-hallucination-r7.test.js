// r7 regression: composite thank-you ghosts (謝謝大家觀看 family) — escaped rounds 1-6.
// Root cause: each pattern family matched only FIXED adjacency (謝謝觀看 OR
// 謝謝大家), never the composite "謝謝+大家+觀看". Boss-reported 07Nov2026.
// The regexes below mirror the patched patterns in src/ipc/stt-local-transcribe.js.
import { describe, it, expect } from "vitest";

const R7_FULL =
  /(謝謝|多謝|感謝|唔該|谢谢|多谢|感谢|唔请)(大家|各位|哂|晒|嗮)?(觀看|观看|收看|收聽|收听|收睇|聆聽|聆听)/;
const R7_TAIL =
  /\s*[，,。.！!？?~～]*\s*(?:謝謝|多謝|感謝|唔該|谢谢|多谢|感谢|唔请)(?:大家|各位|哂|晒|嗮)?(?:觀看|观看|收看|收聽|收听|收睇|聆聽|聆听)\s*[。！!？?~～]*\s*$/i;

describe("r7 composite ghost guard (謝謝大家觀看 family)", () => {
  const ghosts = [
    "謝謝大家觀看",
    "谢谢大家观看",
    "多謝各位收睇",
    "感謝大家觀看",
    "唔該大家收聽",
    "多謝晒收看",
    "謝謝大家收看!",
    "多謝各位聆聽",
    "感謝各位收聽。",
  ];
  it.each(ghosts)("blocks full-text composite ghost: %s", (g) => {
    expect(R7_FULL.test(g)).toBe(true);
  });

  it("strips trailing composite ghost after a valid sentence", () => {
    expect("搞掂晒。謝謝大家觀看".replace(R7_TAIL, "").trim()).toBe("搞掂晒");
    expect("今天天氣很好。多謝各位收聽".replace(R7_TAIL, "").trim()).toBe("今天天氣很好");
  });

  const real = [
    "你哋幫我check下呢個API",
    "多謝你幫手呀",
    "唔該晒你呀師傅",
    "多謝",
    "我想去睇戲呀",
    "你聽日返唔返工呀",
    "我哋聽日開會傾下呢個project",
  ];
  it.each(real)("passes real Cantonese speech through: %s", (r) => {
    expect(R7_FULL.test(r)).toBe(false);
    expect(R7_TAIL.test(r)).toBe(false);
  });
});
