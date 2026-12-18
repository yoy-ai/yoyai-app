import { describe, it, expect } from "vitest";
const { applyConfigMethods } = require("../../chatroom/relay-config-methods");

/**
 * [row 347 doctrine-reject rework, 2026-11-23]
 * #4413's keyword heuristic was rejected (it GUESSED whether prose is code).
 * The REAL defect: relay-config-methods.js:292 strips fences with /gm, which
 * anchors ^ and $ to EVERY LINE — so any fenced block sitting mid-response
 * (prose before/after, exactly what models emit) is stripped before
 * marked.parse. The fence was never "lost on the stream path" and the model
 * contract is fine: the sanitizer ate it. These pins enforce:
 *   - mid-response fences SURVIVE _sanitizeResponse (all reply funnels:
 *     relay-pm-pipeline.js:108/223/260, relay-pm-dispatch.js:327,
 *     relay-local-ai-methods.js:242)
 *   - a single fence wrapping the ENTIRE response is still stripped
 *     (documented intent, line 291 comment)
 */

function makeRelay() {
  const proto = {};
  applyConfigMethods(proto);
  return proto;
}

describe("sanitize-fence-preservation (row 347)", () => {
  it("PRESERVES a fenced block mid-response with prose around it (#4413 report scenario)", () => {
    const r = makeRelay();
    const input = "Here is how:\n\n```js\nconst x = 5;\n```\n\nDone.";
    const out = r._sanitizeResponse(input);
    expect(out).toContain("```js");
    expect(out).toContain("const x = 5;");
    expect(out).toContain("Done.");
  });

  it("PRESERVES a leading fenced block when prose trails it (same /gm false-match family)", () => {
    const r = makeRelay();
    const input = "```python\nprint('hi')\n```\n\nThat is the function.";
    const out = r._sanitizeResponse(input);
    expect(out).toContain("```python");
    expect(out).toContain("print('hi')");
  });

  it("still STRIPS a whole-response fence (documented intent, relay-config-methods.js:291)", () => {
    const r = makeRelay();
    const out = r._sanitizeResponse("```js\nreturn 1;\n```");
    expect(out).toBe("return 1;");
    expect(out).not.toContain("```");
  });
});
