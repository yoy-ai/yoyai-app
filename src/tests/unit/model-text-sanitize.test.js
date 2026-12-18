/**
 * model-text-sanitize — orphan UTF-16 surrogates must never reach a model provider.
 *
 * Fleet incident 2026-12-15/16 (Fay, mini2): a char-count truncation cut an emoji in half
 * inside the DCI memory block. The orphan surrogate rode the system prompt into every
 * DeepSeek request as the JSON escape `\ud83d`; DeepSeek's strict parser rejected the WHOLE
 * request with 400 "messages[0].content: lone leading surrogate in hex escape" — three turns
 * in a row (22:37, 22:37, 01:37), the user got no reply and no error.
 *
 * Contract pinned here:
 *   1. orphans (high OR low) → U+FFFD; valid surrogate PAIRS are kept;
 *   2. clean input comes back as the SAME reference (prompt cache, pins, identity checks);
 *   3. nothing is mutated in place; binary/class leaves pass through untouched;
 *   4. the three request paths are wired: system assembly, every prepareStep result, the
 *      quality-gate verify call — and a clean turn is byte-identical to before.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const SDK = path.join(__dirname, "..", "..", "runtime", "sdk");
const mts = require(path.join(SDK, "model-text-sanitize.js"));

// The exact failure shape: "abc😀def".slice(0, 4) keeps the HIGH half of the pair only
// (UTF-16: a=0 b=1 c=2, the emoji is TWO code units at 3 and 4 — a char-count cut at 4
// lands between them).
const CUT_EMOJI = "abc😀def".slice(0, 4); // "abc" + U+D83E (orphan high)
const LONE_LOW = "x\uDE00y"; // orphan low half
const PAIR = "ok 😀 ok";
const REPLACED = "\uFFFD";

/** Strict-parser view of a JSON body: no `\uXXXX` surrogate escape may stand alone. */
const loneEscapes = (body) =>
  body.match(/\\u[dD][89a-fA-F][0-9a-fA-F]{2}(?!\\u[dD][c-fC-F][0-9a-fA-F]{2})/g) ||
  body.match(/(?<!\\u[dD][89a-fA-F][0-9a-fA-F]{2})\\u[dD][c-fC-F][0-9a-fA-F]{2}/g) ||
  [];

describe("model-text-sanitize — text", () => {
  it("replaces an orphan HIGH surrogate (a half-cut emoji) with U+FFFD", () => {
    expect(CUT_EMOJI.charCodeAt(3) >= 0xd800 && CUT_EMOJI.charCodeAt(3) <= 0xdbff).toBe(true); // a lone lead
    expect(CUT_EMOJI.length).toBe(4); // …and the low half is gone
    expect(mts.sanitizeModelText(CUT_EMOJI)).toBe("abc" + REPLACED);
  });

  it("replaces an orphan LOW surrogate with U+FFFD", () => {
    expect(mts.sanitizeModelText(LONE_LOW)).toBe("x" + REPLACED + "y");
  });

  it("keeps a valid surrogate pair (a real emoji) intact", () => {
    expect(mts.sanitizeModelText("a" + PAIR + CUT_EMOJI)).toBe("a" + PAIR + "abc" + REPLACED);
    expect(mts.sanitizeModelText(PAIR)).toBe(PAIR);
  });

  it("returns a CLEAN string as the same reference (no copy, no cache churn)", () => {
    const clean = "plain ascii + 中文 + " + PAIR;
    expect(mts.sanitizeModelText(clean)).toBe(clean);
    expect(mts.sanitizeModelText("")).toBe("");
    expect(mts.sanitizeModelText("".padEnd(5000, "x"))).toBe("".padEnd(5000, "x"));
  });

  it("passes non-strings through untouched", () => {
    for (const v of [undefined, null, 0, 42, false, {}, []]) expect(mts.sanitizeModelText(v)).toBe(v);
  });

  it("makes the request body strict-parser safe (the DeepSeek 400 regression)", () => {
    const poisoned = { messages: [{ role: "system", content: CUT_EMOJI + " tail" + LONE_LOW }] };
    expect(loneEscapes(JSON.stringify(poisoned)).length).toBe(2); // the bug reproduces…
    const clean = mts.sanitizeModelMessages(poisoned.messages);
    expect(loneEscapes(JSON.stringify({ messages: clean }))).toEqual([]); // …and is gone
  });
});

describe("model-text-sanitize — messages (AI SDK ModelMessage shapes)", () => {
  const toolOutputWithCut = { stdout: CUT_EMOJI, nested: { note: PAIR + " fine", cut: LONE_LOW } };

  function buildMessages() {
    return [
      { role: "user", content: "find the bug 😀" },
      {
        role: "assistant",
        content: [
          { type: "text", text: "reading file" },
          { type: "tool-call", toolCallId: "c1", toolName: "read_file", input: { path: "a.js", expect: CUT_EMOJI } },
        ],
      },
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "c1",
            toolName: "read_file",
            output: { type: "json", value: toolOutputWithCut },
          },
          { type: "tool-result", toolCallId: "c2", toolName: "shot", output: { type: "text", value: PAIR } },
          { type: "text", text: "after" },
        ],
      },
      {
        role: "user",
        content: [
          { type: "text", text: "image below" },
          { type: "image", image: new Uint8Array([0xff, 0xd8, 0xff]), mediaType: "image/png" },
        ],
      },
    ];
  }

  it("sweeps every string in parts, tool inputs and tool outputs", () => {
    const out = mts.sanitizeModelMessages(buildMessages());
    expect(out[1].content[1].input.expect).toBe("abc" + REPLACED);
    const json = out[2].content[0].output.value;
    expect(json.stdout).toBe("abc" + REPLACED);
    expect(json.nested.note).toBe(PAIR + " fine"); // pair kept
    expect(json.nested.cut).toBe("x" + REPLACED + "y");
    expect(out[2].content[1].output.value).toBe(PAIR);
  });

  it("leaves binary payloads and the clean parts alone (same leaves)", () => {
    const input = buildMessages();
    const out = mts.sanitizeModelMessages(input);
    expect(out[3].content[1].image).toBe(input[3].content[1].image); // same Uint8Array
    expect(out[0]).toBe(input[0]); // clean message → same reference
    expect(out[3]).toBe(input[3]); // image message is clean → same reference
  });

  it("never mutates the input", () => {
    const input = buildMessages();
    mts.sanitizeModelMessages(input);
    expect(input[1].content[1].input.expect).toBe(CUT_EMOJI);
    expect(input[2].content[0].output.value.stdout).toBe(CUT_EMOJI);
  });

  it("returns a CLEAN conversation as the same reference", () => {
    const clean = [
      { role: "user", content: "hi " + PAIR },
      { role: "assistant", content: [{ type: "text", text: "hello 中文 😀" }] },
      {
        role: "tool",
        content: [
          { type: "tool-result", toolCallId: "c", toolName: "t", output: { type: "json", value: { a: [1, "two"] } } },
        ],
      },
    ];
    expect(mts.sanitizeModelMessages(clean)).toBe(clean);
    expect(mts.sanitizeModelMessages([])).toEqual([]);
  });

  it("passes class instances through untouched", () => {
    class Cookie {
      constructor() {
        this.text = CUT_EMOJI;
      }
    }
    const c = new Cookie();
    const out = mts.sanitizeModelMessages([{ role: "user", content: [{ type: "x", cookie: c }] }]);
    expect(out[0].content[0].cookie).toBe(c); // not ours to rewrite
  });
});

describe("model-text-sanitize — sweepPrepareStepOutput", () => {
  const poisonedIncoming = [
    { role: "user", content: "history" },
    { role: "tool", content: [{ type: "text", text: CUT_EMOJI }] },
  ];
  const cleanIncoming = [{ role: "user", content: "history 😀" }];

  it("step 0, clean: stays `undefined` — zero behaviour change vs before", () => {
    expect(mts.sweepPrepareStepOutput({ messages: cleanIncoming }, undefined)).toBeUndefined();
    expect(mts.sweepPrepareStepOutput(undefined, undefined)).toBeUndefined();
  });

  it("step 0, poisoned: hands back a swept copy of the incoming step messages", () => {
    const out = mts.sweepPrepareStepOutput({ messages: poisonedIncoming }, undefined);
    expect(out).toEqual({
      messages: [
        { role: "user", content: "history" },
        { role: "tool", content: [{ type: "text", text: "abc" + REPLACED }] },
      ],
    });
    expect(poisonedIncoming[1].content[0].text).toBe(CUT_EMOJI); // original untouched
  });

  it("keeps every other key of a nudge result (tools / system) and sweeps its messages", () => {
    const nudge = { messages: [...poisonedIncoming, { role: "system", content: "keep going " + PAIR }], tools: {} };
    const out = mts.sweepPrepareStepOutput({ messages: poisonedIncoming }, nudge);
    expect(out.tools).toEqual({});
    expect(out.messages.length).toBe(3);
    expect(out.messages[1].content[0].text).toBe("abc" + REPLACED);
    expect(out.messages[2].content).toBe("keep going " + PAIR);
    expect(nudge.messages[1].content[0].text).toBe(CUT_EMOJI); // original untouched
  });

  it("returns a clean nudge result as the SAME object", () => {
    const nudge = { messages: [...cleanIncoming, { role: "system", content: "note " + PAIR }], tools: {} };
    expect(mts.sweepPrepareStepOutput({ messages: cleanIncoming }, nudge)).toBe(nudge);
  });

  it("sweeps a returned `system` string (the threshold strip branch returns one)", () => {
    const out = mts.sweepPrepareStepOutput({}, { system: "base " + CUT_EMOJI, tools: {} });
    expect(out.system).toBe("base abc" + REPLACED);
    expect(out.tools).toEqual({});
  });
});

describe("model-text-sanitize — wired into the three request paths", () => {
  it("system-prompt-assembly: the DCI memory block is swept into effectiveSystemPrompt", async () => {
    const { buildSystemPromptAssembly } = require(path.join(SDK, "system-prompt-assembly.js"));
    const out = await buildSystemPromptAssembly({
      text: "short", // < 20 chars → no KB brief lookup
      finalSystemPrompt: "BASE",
      dnaInjection: "",
      dciMemBlockText: "mem: result was " + CUT_EMOJI + " / " + LONE_LOW,
      isTrivialMessage: () => true,
      getBrief: async () => "",
      logger: { debug() {}, warn() {}, info() {} },
    });
    expect(out.effectiveSystemPrompt.startsWith("BASE")).toBe(true);
    expect(out.effectiveSystemPrompt).toContain("mem: result was abc" + REPLACED + " / x" + REPLACED);
    expect(loneEscapes(JSON.stringify(out.effectiveSystemPrompt))).toEqual([]);
  });

  it("system-prompt-assembly: a clean prompt is returned as the identical string", async () => {
    const { buildSystemPromptAssembly } = require(path.join(SDK, "system-prompt-assembly.js"));
    const out = await buildSystemPromptAssembly({
      text: "short",
      finalSystemPrompt: "BASE " + PAIR,
      dnaInjection: "",
      dciMemBlockText: "",
      isTrivialMessage: () => true,
      getBrief: async () => "",
      logger: { debug() {}, warn() {}, info() {} },
    });
    expect(out.effectiveSystemPrompt).toBe(out.rawPrompt);
    expect(out.effectiveSystemPrompt).toContain(PAIR);
  });

  it("run-inner-prepare-step: step 0 with a poisoned incoming step is swept; clean is untouched", () => {
    const { makePrepareStep } = require(path.join(SDK, "run-inner-prepare-step.js"));
    const mk = () =>
      makePrepareStep({
        maxSteps: 40,
        finalSystemPrompt: "SYS",
        _actionLedger: { getDeliveryCheck: () => ({}) },
        detectReadOnlyStagnationNudge: () => null,
        detectTrueRepeatNudge: () => null,
        detectBlindRetryNudge: () => null,
        contextWindow: 1000000,
        contextProfile: {},
        logger: { warn() {}, debug() {}, info() {} },
      });
    const clean = mts.sweepPrepareStepOutput; // reference behaviour, asserted directly below
    expect(typeof clean).toBe("function");
    expect(mk()({ stepNumber: 0, steps: [], messages: [{ role: "user", content: "clean 😀" }] })).toBeUndefined();
    const swept = mk()({
      stepNumber: 0,
      steps: [],
      messages: [{ role: "tool", content: [{ type: "text", text: CUT_EMOJI }] }],
    });
    expect(swept.messages[0].content[0].text).toBe("abc" + REPLACED);
  });

  it("source contract: all three paths require the sweep (a refactor must not drop it)", () => {
    for (const f of ["system-prompt-assembly.js", "run-inner-prepare-step.js", "quality-gate-runner.js"]) {
      const src = readFileSync(path.join(SDK, f), "utf8");
      expect(src, f + " must require ./model-text-sanitize").toContain('require("./model-text-sanitize")');
    }
  });
});
