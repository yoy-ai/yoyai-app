// p25-U05 — whisper.cpp manufacturer-parameter contract + TTS sanitize behaviour
// Boss directive 2026-11-05: "are we following the manufacturer's most proven
// settings?"  whisper.cpp upstream (examples/server/README.md) ships a specific
// anti-hallucination set.
//
// [STT-OUTAGE 2026-11-06 REWRITE] The original test locked HARDCODED flags in
// the spawn/CLI arg arrays. Reality: the custom Windows whisper build rejects
// unknown flags (`error: unknown argument: -nc`) and exits BEFORE producing a
// transcript → every PTT press returned empty → "No speech detected" outage.
// The contract is now: flags flow through the capability probe — emit only
// what the real binary supports, with semantic fallbacks.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../../..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

describe("U05 — warm whisper-server spawn carries upstream anti-hallucination flags", () => {
  const src = read("src/runtime/whisper-server-manager.js");

  it("resolves tune flags through the capability probe (never hardcodes)", () => {
    expect(src).toContain("u05TuneArgs(await probeWhisperFlags(bin))");
  });
  it("falls back to legacy (empty tune) args when the probe fails", () => {
    // [PIN-MIGRATION 2026-11-13] This pin used to hard-code `catch (_)` with no
    // nested braces between it and `tuneArgs = []`. The W1110-A1 ratchet added a
    // bounded warn-once block inside that catch (so a failed flag probe can never
    // be silent), which renamed the binding to `_e` and put a brace in between —
    // the code was MORE correct than the pin. Pin the CONTRACT instead of the
    // literal shape: any catch binding, a bounded window, and the reset to [].
    // [PIN-MIGRATION 2026-11-14] The DEBT-1114 single-owner pass deleted the
    // hand-copied warn-once body and calls noteSwallowed("flags:probe", e), so the
    // binding is `e`, not `_e`. The documented contract was "any catch binding, a
    // bounded window, and the reset to []" — the regex now says exactly that, and
    // additionally pins that the fallback is no longer silent.
    expect(src).toMatch(/catch\s*\(\s*_?\w*\s*\)\s*\{[\s\S]{0,800}?noteSwallowed\(\s*"flags:probe"/);
    expect(src).toMatch(/noteSwallowed\(\s*"flags:probe"[\s\S]{0,120}?tuneArgs = \[\]/);
  });
  it("sends temperature=0 and temperature_inc=0.2 on the inference request", () => {
    expect(src).toContain('fd.append("temperature", "0")');
    expect(src).toContain('fd.append("temperature_inc", "0.2")');
  });
});

describe("U05 — CLI fallback carries the same probed flag set", () => {
  // [f2201] C731-x retarget: _localSTT carved verbatim to stt-local-transcribe.js (40960B red-line campaign); pins read concatenated family source — byte-equivalent to pre-split handlers.
  const readFamily = () => read("src/ipc/tts-stt-utility-handlers.js") + read("src/ipc/stt-local-transcribe.js");
  const src = readFamily();

  it("CLI whisper invocation probes the binary and spreads the tune args", () => {
    expect(src).toContain("u05TuneArgs(await probeWhisperFlags(whisperBin))");
    expect(src).toContain("..._u05Tune");
  });
});

describe("U05 — capability probe module (whisper-capability-probe.js)", () => {
  const probe = read("src/runtime/whisper-capability-probe.js");
  // [CANTO-PROMPT 2026-11-07] -nc/--no-context removed — that rule no longer
  // exists in the probe (max-context 0 discards the per-request prompt).
  const rules = [
    ["-sns", "--suppress-nst"],
    ["-nth", "--no-speech-thold"],
    ["-et", "--entropy-thold"],
    ["-lpt", "--logprob-thold"],
    ["-tp", "--temperature"],
    ["-tpi", "--temperature-inc"],
  ];

  it("declares the full upstream anti-hallucination tune set with long+short forms", () => {
    for (const [short, long] of rules) {
      expect(probe).toContain(`"${short}"`);
      expect(probe).toContain(`"${long}"`);
    }
  });
  it("[CANTO-PROMPT 2026-11-07] -nc/-mc 0 rule is gone — max-context 0 discards the prompt", () => {
    expect(probe).not.toContain('"-mc", "0"');
    expect(probe).not.toContain('"-nc"');
  });
});

const { createRequire } = await import("node:module");
const _req = createRequire(import.meta.url);
const { u05TuneArgs } = _req(path.join(ROOT, "src", "runtime", "whisper-capability-probe.js"));

describe("U05 — u05TuneArgs behaviour (unit)", () => {
  const mk = (toks) => new Set(toks);

  it("full upstream build: supported flags emitted (-nc rule removed 2026-11-07)", () => {
    const toks = mk(["-nc", "-sns", "-nth", "-et", "-lpt", "-tp", "-tpi"]);
    // [CANTO-PROMPT 2026-11-07] -nc rule removed → never emitted
    expect(u05TuneArgs(toks)).toEqual(["-sns", "-nth", "0.6", "-et", "2.4", "-lpt", "-1.0", "-tp", "0", "-tpi", "0.2"]);
  });

  it("custom Windows build (no -nc, no -tp/-tpi): no -mc 0, rest kept", () => {
    const toks = mk(["-mc", "-sns", "-nth", "-et", "-lpt"]);
    expect(u05TuneArgs(toks)).toEqual(["-sns", "-nth", "0.6", "-et", "2.4", "-lpt", "-1.0"]);
  });

  it("probe failed (null tokens) -> empty legacy arg set (always safe)", () => {
    expect(u05TuneArgs(null)).toEqual([]);
  });

  it("long forms honoured as support evidence (--no-context now emits nothing — rule removed)", () => {
    const toks = mk(["--no-context", "--suppress-nst", "-nth", "-et", "-lpt", "--temperature", "--temperature-inc"]);
    const out = u05TuneArgs(toks);
    expect(out).not.toContain("-nc"); // [CANTO-PROMPT 2026-11-07] rule removed
    expect(out).toContain("-sns");
  });
});
