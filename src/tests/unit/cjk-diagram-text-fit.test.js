/**
 * CJK diagram text-fit regression guard (2026-10-24)
 *
 * BUG: the native SVG diagram builder measured EVERY character as
 * fontSize * 0.58 ("Helvetica avg advance ratio") and wrapped on whitespace
 * only. Chinese has no spaces and every CJK codepoint renders full-width
 * (1.0em), so a long Chinese label was treated as one unbreakable word ~1.7x
 * narrower than reality — the text escaped the box and collided with arrows.
 *
 * These tests FAIL if the wrapper ever goes back to Latin-only metrics.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");

const REPO = path.resolve(__dirname, "../../..");

const isWide = (ch) => {
  const c = ch.codePointAt(0);
  return (
    (c >= 0x1100 && c <= 0x115f) ||
    (c >= 0x2e80 && c <= 0x303e) ||
    (c >= 0x3041 && c <= 0x33ff) ||
    (c >= 0x3400 && c <= 0x4dbf) ||
    (c >= 0x4e00 && c <= 0x9fff) ||
    (c >= 0xa000 && c <= 0xa4cf) ||
    (c >= 0xac00 && c <= 0xd7a3) ||
    (c >= 0xf900 && c <= 0xfaff) ||
    (c >= 0xfe30 && c <= 0xfe6f) ||
    (c >= 0xff00 && c <= 0xff60) ||
    (c >= 0xffe0 && c <= 0xffe6)
  );
};
const textEm = (s) => {
  let em = 0;
  for (const ch of String(s || "")) em += isWide(ch) ? 1.0 : 0.55;
  return em;
};

describe("CJK diagram text fit (no overflow, no lost spaces)", () => {
  let te;
  let outDir;

  beforeAll(() => {
    outDir = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-cjk-diagram-"));
    const { applyDiagramFamily } = require(path.join(REPO, "src/tool-handlers/creative-diagram-family.js"));
    class FakeTE {}
    FakeTE.prototype._notifyFileSaved = async () => {};
    FakeTE.prototype._svgHasText = () => true;
    FakeTE.prototype._svgPngHasGlyphs = () => true;
    FakeTE.prototype._svgToPngViaQlmanage = () => true;
    applyDiagramFamily(FakeTE);
    te = new FakeTE();
  });

  const render = async (args) => {
    const out = path.join(outDir, "diag-" + Date.now() + ".svg");
    const res = await te._createDiagramDrawio({ ...args, output_path: out });
    expect(res.success).toBe(true);
    const svgPath = fs.existsSync(out) ? out : res.path;
    return fs.readFileSync(svgPath, "utf8");
  };

  it("wraps a long Chinese label inside the box instead of overflowing", async () => {
    const BOX_W = 160;
    const INNER = BOX_W - 16;
    const svg = await render({
      shapes: [
        {
          type: "rounded",
          label: "客戶提交訂單並完成付款確認程序",
          x: 20,
          y: 40,
          width: BOX_W,
          height: 60,
        },
      ],
    });
    const texts = [...svg.matchAll(/<text[^>]*font-size="(\d+(?:\.\d+)?)"[^>]*>([\s\S]*?)<\/text>/g)];
    expect(texts.length).toBeGreaterThan(0);
    for (const m of texts) {
      const fsz = parseFloat(m[1]);
      const spans = [...m[2].matchAll(/<tspan[^>]*>([\s\S]*?)<\/tspan>/g)].map((x) => x[1]);
      expect(spans.length).toBeGreaterThan(0);
      for (const line of spans) {
        const px = textEm(line) * fsz;
        expect(px).toBeLessThanOrEqual(INNER + 1);
      }
      // reassembled text must keep every glyph of the original label
      const joined = spans.join("");
      expect(joined.replace(/\s/g, "")).toBe("客戶提交訂單並完成付款確認程序");
    }
  });

  it("keeps the space between Latin words that share a line with CJK", async () => {
    const svg = await render({
      shapes: [
        {
          type: "rectangle",
          label: "Salesforce CRM 系統整合測試",
          x: 20,
          y: 40,
          width: 160,
          height: 60,
        },
      ],
    });
    expect(svg).toContain("Salesforce CRM");
  });

  it("sizes auto-generated nodes by CJK width, not by character count", async () => {
    const svg = await render({
      description: "接收客戶訂單,驗證付款狀態,更新庫存數量,通知物流出貨",
    });
    const heights = [...svg.matchAll(/<rect[^>]*height="(\d+(?:\.\d+)?)"/g)].map((m) => parseFloat(m[1]));
    expect(heights.length).toBeGreaterThanOrEqual(4);
    // A 10-char Chinese label at ~14px wraps to >= 2 lines => node taller than
    // the old fixed 64px floor for at least one node.
    expect(Math.max(...heights)).toBeGreaterThan(64);
  });
});
