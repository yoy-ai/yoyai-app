/**
 * P1-GAP4 (2026-11-11) — cdpPipe bounded / chunked reads.
 *
 * Before this fix the in-pipe `read` step returned `el.textContent` wholesale,
 * so reading a large node (document.body on a content-heavy page) pushed a
 * multi-MB string through a single CDP evaluate + JSON.parse with no ceiling.
 * This suite pins the bound: default 20000-char chunks, `readOffset` paging,
 * chars/total/truncated reporting, and the `type` step's echoed value getting
 * the same cap. It also pins the size-window contract the w10 suite relies on.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const ROOT = process.cwd();
const src = readFileSync(resolve(ROOT, "src/tools/cdp-registry.js"), "utf8");
const pipe = src.match(/async function cdpPipe[\s\S]{0,6000}/)[0];

/** Pull the real in-page capRead implementation out of the template literal. */
function loadCapRead() {
  const m = src.match(/function capRead\(s,l,o\)\{.*\}/);
  if (!m) throw new Error("capRead not found in cdp-registry.js");
  // eslint-disable-next-line no-new-func
  return new Function("return (" + m[0] + ")")();
}

describe("P1-GAP4 — cdpPipe chunked reads", () => {
  it("capRead + readStep are defined inside the cdpPipe evaluate expression", () => {
    expect(pipe).toContain("function capRead(s,l,o){");
    expect(pipe).toContain("function readStep(i,el,st,ty){");
    expect(pipe).toMatch(/:20000/); // default ceiling literal
  });

  it("defaults to a 20000-char ceiling on a huge read", () => {
    const capRead = loadCapRead();
    const r = capRead("x".repeat(50000));
    expect(r.chunk.length).toBe(20000);
    expect(r.total).toBe(50000);
    expect(r.truncated).toBe(true);
    expect(r.nextOffset).toBe(20000);
  });

  it("short reads are untouched (no false truncation)", () => {
    const capRead = loadCapRead();
    const r = capRead("hello world");
    expect(r.chunk).toBe("hello world");
    expect(r.truncated).toBe(false);
    expect(r.total).toBe(11);
    expect(r.nextOffset).toBe(11);
  });

  it("null / undefined payloads degrade to empty, never throw", () => {
    const capRead = loadCapRead();
    for (const v of [null, undefined]) {
      const r = capRead(v);
      expect(r.chunk).toBe("");
      expect(r.total).toBe(0);
      expect(r.truncated).toBe(false);
    }
  });

  it("readOffset pages through a large node losslessly", () => {
    const capRead = loadCapRead();
    const doc = Array.from({ length: 47000 }, (_, i) => String.fromCharCode(97 + (i % 26))).join("");
    let off = 0;
    let rebuilt = "";
    let pages = 0;
    for (;;) {
      const r = capRead(doc, 10000, off);
      rebuilt += r.chunk;
      pages++;
      if (!r.truncated) break;
      off = r.nextOffset;
      if (pages > 20) throw new Error("paging did not terminate");
    }
    expect(pages).toBe(5); // 10000 x4 + 7000
    expect(rebuilt).toBe(doc);
  });

  it("readLimit override is honoured and zero/negative falls back to the default", () => {
    const capRead = loadCapRead();
    expect(capRead("y".repeat(5000), 100).chunk.length).toBe(100);
    expect(capRead("y".repeat(50000), 0).chunk.length).toBe(20000);
    expect(capRead("y".repeat(50000), -5).chunk.length).toBe(20000);
  });

  it("negative readOffset clamps to 0 instead of slicing from the tail", () => {
    const capRead = loadCapRead();
    const r = capRead("abcdef", 3, -100);
    expect(r.offset).toBe(0);
    expect(r.chunk).toBe("abc");
  });

  it("the read step routes through readStep with readLimit/readOffset", () => {
    expect(pipe).toContain("else if (st.read) { out.push(readStep(i, q(st.read), st, false)); }");
    expect(pipe).toContain("st&&st.readLimit");
    expect(pipe).toContain("st&&st.readOffset");
    expect(pipe).toContain("nextOffset:r.nextOffset");
    expect(pipe).toContain('o.hint="readOffset:"+r.nextOffset');
  });

  it("the type step's echoed value is capped too", () => {
    expect(pipe).toContain("out.push(readStep(i, el, st, true))");
    expect(pipe).toContain("if(ty)o.typed=true");
  });

  it("no unbounded textContent pass-through survives", () => {
    // the read step must NOT inline a raw textContent return any more
    const readBranch = src.slice(src.indexOf("async function cdpPipe"), src.indexOf("else if (st.exists)"));
    expect(readBranch).not.toContain("el.value : el.textContent");
    // inside readStep the payload is always routed through capRead
    const helper = src.match(/function readStep\(i,el,st,ty\)\{.*\}/)[0];
    expect(helper).toContain("capRead(");
    expect(helper).toContain("el.textContent");
    expect(helper).toMatch(/capRead\(el\?/);
  });

  it("keeps the w10 size-window contract (pins must stay inside their windows)", () => {
    // w10-cdppipe matches /async function cdpPipe[\s\S]{0,N}/ — anchors must land
    // inside N chars AFTER the "async function cdpPipe" header (23 chars long).
    const i = src.indexOf("async function cdpPipe");
    const win = (n) => src.slice(i + "async function cdpPipe".length, i + "async function cdpPipe".length + n);
    expect(win(3200)).toContain("awaitPromise: true");
    expect(win(3200)).toContain("failedAt");
    expect(win(3000)).toContain("st.submit");
    expect(win(1800)).toContain("Math.min(st.wait, 2000)");
  });
});
