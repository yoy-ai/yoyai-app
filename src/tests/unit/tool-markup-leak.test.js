import { describe, it, expect } from "vitest";
const {
  stripToolMarkup,
  hasToolMarkup,
  createStreamStripper,
  createGuardedOnStream,
} = require("../../chatroom/sanitize-tool-markup");

/**
 * P0 regression suite — tool-call markup leaking into the chatroom.
 *
 * REAL INCIDENT (2026-10-19): 6 assistant + 2 user messages in
 * Brian/topics/home/history.json held raw `<｜｜DSML｜｜ calls>` blocks. The relay
 * and both history chokepoints stripped only `__YOY_THINK__` and
 * `[[INTERNAL-MEMORY-CONTEXT]]`, so provider tool markup painted the UI, was
 * persisted, and was re-sent inside every subsequent prompt.
 */

const BAR = "\uFF5C"; // ｜
const payload =
  "收到，Boss，我而家去查。\n\n" +
  `<${BAR}${BAR}DSML${BAR}${BAR} calls>\n` +
  `<${BAR}${BAR}DSML${BAR}${BAR} invoke name="shell_exec">\n` +
  `<${BAR}${BAR}DSML${BAR}${BAR} parameter name="command" string="true">git log</${BAR}${BAR}DSML${BAR}${BAR} parameter>\n` +
  `<${BAR}${BAR}DSML${BAR}${BAR} parameter name="reason" string="true">check repo</${BAR}${BAR}DSML${BAR}${BAR} parameter>\n` +
  `</${BAR}${BAR}DSML${BAR}${BAR} invoke>\n` +
  `</${BAR}${BAR}DSML${BAR}${BAR} calls>\n`;

describe("sanitize-tool-markup / stripToolMarkup", () => {
  it("removes a nested DSML block but keeps the prose before it", () => {
    const out = stripToolMarkup(payload);
    expect(hasToolMarkup(out)).toBe(false);
    expect(out).toContain("收到，Boss，我而家去查。");
    expect(out).not.toContain("DSML");
  });

  it("removes an orphan closing tail left by a naive non-greedy strip", () => {
    const orphan = `</${BAR}${BAR}DSML${BAR}${BAR} invoke>\n</${BAR}${BAR}DSML${BAR}${BAR} calls>`;
    expect(stripToolMarkup(orphan)).toBe("");
  });

  it("keeps text that follows a closed block", () => {
    const t = `<${BAR}${BAR}DSML${BAR}${BAR} calls></${BAR}${BAR}DSML${BAR}${BAR} calls>搞掂，已 push。`;
    expect(stripToolMarkup(t)).toBe("搞掂，已 push。");
  });

  it("covers other provider dialects", () => {
    expect(stripToolMarkup('<tool_call>{"name":"x"}</tool_call>Done.')).toBe("Done.");
    expect(stripToolMarkup('<antml:invoke name="B">ls</antml:invoke>Done.')).toBe("Done.");
    expect(stripToolMarkup('<|python_tag|>{"x":1}<|eom|>Done.')).not.toContain("python_tag");
    // single-bar variant seen from some proxies
    expect(stripToolMarkup(`<${BAR}DSML${BAR} calls></${BAR}DSML${BAR} calls>Done.`)).toBe("Done.");
  });

  it("treats a truncated opener as markup-to-end", () => {
    expect(stripToolMarkup(`開始 <${BAR}${BAR}DSML${BAR}${BAR} invoke name="a"`)).toBe("開始");
  });

  // ── Negative controls: legitimate content must survive byte-identical ──
  it.each([
    ["plain Cantonese reply", "收到，Boss。P1 已完成，已 push 到 main。"],
    ["markdown table", "| 指標 | 舊 | 新 |\n|---|---|---|\n| MRR | 0.55 | 0.57 |"],
    ["inline code", "用 `git log --oneline` 睇 commit。"],
    ["prose with angle brackets", "如果 a < b 同 c > d，咁就 true。"],
    ["code fence with || ", "```js\nconst x = 1 || 2;\n```"],
    ["file path", "路徑係 /Users/andyliteco.com.au/YOY/source"],
    ["html example", "The array is a || b, and <div> is HTML."],
  ])("never damages %s", (_label, text) => {
    expect(stripToolMarkup(text)).toBe(text);
  });
});

describe("sanitize-tool-markup / createStreamStripper", () => {
  // The marker is split across chunks in the real stream — this is the case a
  // stateless strip cannot catch and the reason the bubble got painted.
  it.each([1, 2, 3, 7, 64])("suppresses a marker split into %i-char chunks", (size) => {
    const s = createStreamStripper();
    let emitted = "";
    for (let i = 0; i < payload.length; i += size) emitted += s.push(payload.slice(i, i + size));
    emitted += s.flush();
    expect(hasToolMarkup(emitted)).toBe(false);
    expect(emitted).not.toContain(BAR);
    expect(emitted).toContain("收到，Boss，我而家去查。");
  });

  it("passes legitimate markdown through untouched", () => {
    const p = "用 `git log` 睇，a || b 係 OR，<div> 係 HTML。\n\n```js\nconst x = 1 || 2;\n```";
    const s = createStreamStripper();
    let emitted = "";
    for (let i = 0; i < p.length; i += 5) emitted += s.push(p.slice(i, i + 5));
    emitted += s.flush();
    expect(emitted).toBe(p);
  });

  it("does not leak an unterminated marker on flush", () => {
    const p = `開始處理 <${BAR}${BAR}DSML${BAR}${BAR} calls>\n<${BAR}${BAR}DSML${BAR}${BAR} invoke name="x">\n<param`;
    const s = createStreamStripper();
    let emitted = "";
    for (let i = 0; i < p.length; i += 4) emitted += s.push(p.slice(i, i + 4));
    emitted += s.flush();
    expect(hasToolMarkup(emitted)).toBe(false);
    expect(emitted).toContain("開始處理");
  });
});

describe("relay chokepoint integration", () => {
  it("_sanitizeResponse strips tool markup (single funnel for every reply path)", () => {
    const { applyConfigMethods } = require("../../chatroom/relay-config-methods");
    const proto = {};
    applyConfigMethods(proto);
    const out = proto._sanitizeResponse(payload);
    expect(hasToolMarkup(out)).toBe(false);
    expect(out).toContain("收到，Boss，我而家去查。");
  });

  it("_sanitizeResponse still strips the 2026-09-24 internal-memory block", () => {
    const { applyConfigMethods } = require("../../chatroom/relay-config-methods");
    const proto = {};
    applyConfigMethods(proto);
    const t = "答覆\n\n[[INTERNAL-MEMORY-CONTEXT]]\n📌 RELEVANT FACTS: secret\n[[/INTERNAL-MEMORY-CONTEXT]]";
    expect(proto._sanitizeResponse(t)).toBe("答覆");
  });
});

describe("leak-wiring guards (2026-10-20 regression)", () => {
  // A leak reached BOTH the desktop bubble and Telegram because two emit paths
  // had no stripper at all. These assertions fail loudly if the wiring is ever
  // removed — the stripper existing is useless if nothing calls it.
  const fs = require("fs");
  const path = require("path");
  const read = (rel) => fs.readFileSync(path.join(__dirname, "../../chatroom", rel), "utf8");

  it("engine emit boundary wraps onStream with a stateful stripper (covers every consumer)", () => {
    // The guard belongs at the engine's single emit point, NOT inside the
    // byte-verbatim migrated zone (r62 G1 pins that zone to its git pin).
    const src = fs.readFileSync(path.join(__dirname, "../../ai/streaming.js"), "utf8");
    // Guard lives at the provider-delta decode point: covers every consumer
    // without touching the byte-verbatim relay zone or growing engine.js past
    // its 40,960B megafile red line (r43 G6).
    // one stripper per stream, in BOTH provider parsers
    expect((src.match(/const _stripper = createStreamStripper\(\);/g) || []).length).toBe(2);
    // applied to the accumulated text too — fullText is what history persists
    // [W6 m-579173a6] W5d added a third decode point in streamOpenAI (the
    // ContentChunk[] array branch) - stripper applied there too. 2 parsers,
    // 3 push sites.
    // [AME 2026-11-09 08:46 re-anchor] e668851bc (silent-catch sweep:
    // streamAnthropic content_block_stop malformed-JSON catch) touched
    // streaming.js 26+/1− with ZERO stripper/push-site change — pins below
    // verified still 2/3 after the fix. Real delta via
    // git diff --numstat origin/main..HEAD -- src/ai/streaming.js
    // [beat 2026-11-17T1147 re-anchor] COMPLEXITY BATCH 1 moved the three
    // push sites verbatim from streaming.js into src/ai/streaming-events.js
    // (queue row 7.5). The guard intent is unchanged — one stripper per
    // stream, applied at every decode point — the sites now read s.stripper.
    // push. Follows the 2026-11-05 _sendText -> telegram-send-parts.js
    // precedent of re-anchoring a wiring pin when its mechanism moves home.
    const events = fs.readFileSync(path.join(__dirname, "../../ai/streaming-events.js"), "utf8");
    expect((src.match(/_stripper\.push\(/g) || []).length).toBe(0); // moved out, not duplicated
    expect((events.match(/stripper\.push\(/g) || []).length).toBe(3); // 2 parsers, 3 decode points, single owner
  });

  it("Telegram _sendText strips markup before any outbound send", () => {
    // 2026-11-05: _sendText moved telegram.js -> telegram-send-parts.js in the
    // upstream split; strip/normalize/trim all verified present at the new home.
    const src = read("telegram-send-parts.js");
    expect(src).toContain("hasToolMarkup");
    expect(src).toContain("stripToolMarkup");
    const body = src.slice(src.indexOf("async _sendText(text, opts = {})"));
    const head = body.slice(0, 900);
    expect(head).toContain("stripToolMarkup(text)");
  });

  it("main YAR stream path still guards with createStreamStripper", () => {
    const src = read("relay.js") + read("relay-pm-stream.js"); // C502: stripper moved to stream mixin
    expect(src).toContain("createStreamStripper()");
    expect(src).toContain("_yarToolStripper.push(");
  });
});

describe("createGuardedOnStream (engine emit boundary)", () => {
  const B = "\uFF5C";
  const collect = (chunks) => {
    const got = [];
    const cb = createGuardedOnStream((c) => got.push(c));
    for (const c of chunks) cb(c);
    return got;
  };

  it("suppresses a DSML marker fragmented across transport chunks", () => {
    const got = collect([
      "搞掂。",
      `<${B}${B}DS`,
      `ML${B}${B} inv`,
      `oke name="a">x`,
      `</${B}${B}DSML${B}${B} invoke>`,
    ]);
    const joined = got.join("");
    expect(hasToolMarkup(joined)).toBe(false);
    expect(joined).toBe("搞掂。");
  });

  it("drops an unterminated marker instead of showing it", () => {
    const got = collect(["Done. <", `${B}${B}DSML${B}${B} invoke name="a"`]);
    const joined = got.join("");
    expect(hasToolMarkup(joined)).toBe(false);
    expect(joined).toBe("Done. ");
  });

  it("passes the null done-signal straight through", () => {
    const seen = [];
    const cb = createGuardedOnStream((c) => seen.push(c));
    cb("hello");
    cb(null);
    expect(seen).toEqual(["hello", null]);
  });

  it("never damages legitimate markdown", () => {
    const p = "a || b 係 OR，<div> 係 HTML。\n\n```js\nconst x = 1 || 2;\n```";
    const got = collect([p.slice(0, 4), p.slice(4, 11), p.slice(11)]);
    expect(got.join("")).toBe(p);
  });
});

describe("streamOpenAI end-to-end — fragmented DSML over a real SSE body", () => {
  const B = "\uFF5C";
  const { streamOpenAI } = require("../../ai/streaming");

  const sse = (content) => "data: " + JSON.stringify({ choices: [{ delta: { content } }] }) + "\n\n";
  const makeResponse = (parts) => {
    const enc = new TextEncoder();
    return {
      ok: true,
      body: new ReadableStream({
        start(c) {
          for (const p of parts) c.enqueue(enc.encode(p));
          c.close();
        },
      }),
    };
  };

  it("suppresses a marker whose bytes are split across HTTPS chunks", async () => {
    // The marker itself is fragmented at the transport level — the real incident.
    const raw = `搞掂，Boss。<${B}${B}DSML${B}${B} calls><${B}${B}DSML${B}${B} invoke name="a">x</${B}${B}DSML${B}${B} invoke></${B}${B}DSML${B}${B} calls>`;
    const mid = Math.floor(raw.length / 3);
    const parts = [sse(raw.slice(0, 5)), sse(raw.slice(5, mid)), sse(raw.slice(mid, mid + 9)), sse(raw.slice(mid + 9))];
    let painted = "";
    const res = await streamOpenAI(
      makeResponse(parts),
      (c) => {
        painted += c;
      },
      null,
      null,
    );
    expect(hasToolMarkup(painted)).toBe(false);
    expect(painted).toBe("搞掂，Boss。");
    // fullText is what gets persisted — it must not carry markup either
    expect(hasToolMarkup(res.fullText)).toBe(false);
  });

  it("a plain reply streams through unchanged", async () => {
    let painted = "";
    await streamOpenAI(
      makeResponse([sse("Hello "), sse("Boss")]),
      (c) => {
        painted += c;
      },
      null,
      null,
    );
    expect(painted).toBe("Hello Boss");
  });
});
