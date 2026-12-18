// [2026-12-01 Boss report] In a USER bubble, a numbered/lettered list outdented to the bubble
// border; normal paragraphs were fine.
//
// Measured live on the running app before the fix:
//   .message.user  .message-bubble ol -> padding-left 0px, li text 16px from the bubble edge
//   .message.assistant .message-bubble ol -> padding-left 18px, li text 35px
// Cause: the list rule was scoped to .message.assistant only. With list-style-position:outside
// and no padding, the markers are painted outside the content box, i.e. on the border.
//
// This pin fails if the rule stops covering either role, and if someone "fixes" the outdent by
// switching to list-style-position:inside (which would put wrapped text under the marker).
import { describe, it, expect } from "vitest";
const fs = require("fs");
const path = require("path");

const CSS = fs.readFileSync(path.join(process.cwd(), "src/renderer/css/main.css"), "utf8");

function listRule() {
  // the block that sets list padding for message bubbles
  const re = /([^{}]*\.message[^{}]*bubble[^{}]*(?:ul|ol)[^{}]*)\{([^}]*)\}/g;
  let m,
    found = [];
  while ((m = re.exec(CSS))) {
    if (/padding-left/.test(m[2])) found.push({ sel: m[1], body: m[2] });
  }
  return found;
}

describe("user bubble list padding (Boss 2026-12-01)", () => {
  it("one padding rule covers BOTH user and assistant list items", () => {
    const rules = listRule();
    expect(rules.length, "a list padding rule must exist").toBeGreaterThan(0);
    const coversBoth = rules.some((r) => /\.message\.user/.test(r.sel) && /\.message\.assistant/.test(r.sel));
    expect(coversBoth, "the same rule must name .message.user and .message.assistant").toBe(true);
  });

  it("keeps a real left padding (not 0, not inside-positioned)", () => {
    const rules = listRule();
    const both = rules.find((r) => /\.message\.user/.test(r.sel) && /\.message\.assistant/.test(r.sel));
    const m = /padding-left:\s*(\d+)px/.exec(both.body);
    expect(m, "padding-left must be an explicit px value").toBeTruthy();
    expect(Number(m[1]), "18px keeps markers off the border").toBeGreaterThanOrEqual(12);
    expect(/list-style-position:\s*inside/.test(both.body), "do not switch to inside").toBe(false);
  });
});
