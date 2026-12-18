// D19 — Attachment ledger / registry / rich-card-media
// Guards the D19 review fixes:
//   D19-F001  preprocessImageClient could leave its Promise PERMANENTLY pending —
//             any synchronous throw inside img.onload (null 2d context, 0×0 decode,
//             blank toDataURL) escaped as an unhandled window error, so neither
//             resolve nor reject ran → the await in the paste/drop/picker handler
//             hung forever and the file silently became no attachment.
//   D19-G002  the clipboard "text-preview" guard (Boss 2026-10-09) must stay: a
//             string flavor present ⇒ skip the image flavor (Word/Excel/Outlook
//             black-box preview image). Verified by source-guard.
const fs = require("fs");
const path = require("path");

const SRC = path.join(__dirname, "../../renderer/js/rich-card-media.js");
const src = fs.readFileSync(SRC, "utf8");
// [AME C582] re-anchor: the paste handler (incl. the clipboard text-preview
// guard) moved verbatim from rich-card-media.js into rich-card-dragdrop-family.js
// (C581 w67 pin-follows-family precedent).
const SRC_DD = path.join(__dirname, "../../renderer/js/rich-card-dragdrop-family.js");
const srcDD = fs.readFileSync(SRC_DD, "utf8");

describe("D19-F001 — rich-card-media source guards (real file)", () => {
  it("preprocessImageClient settles idempotently and never escapes a throw", () => {
    // idempotent settle helper + try/catch inside onload
    expect(src).toMatch(/let settled = false;/);
    expect(src).toMatch(/const done = \(v\) => \{ if \(!settled\) \{ settled = true; resolve\(v\); \} \};/);
    expect(src).toMatch(/img\.onload = \(\) => \{\s*try \{/s);
    expect(src).toMatch(/catch \(err\) \{\s*console\.warn\("\[ImagePreprocess\] client preprocess failed/);
    // failure fallbacks all route to the original (no hang, no "data:,")
    expect(src).toMatch(/if \(!ctx\) \{ done\(base64Data\); return; \}/);
    expect(src).toMatch(/if \(!w \|\| !h\) \{ done\(base64Data\); return; \}/);
    expect(src).toMatch(/optimized === "data:,"/);
  });

  it("clipboard text-preview guard stays (text paste must not grab the hidden preview image)", () => {
    expect(srcDD).toMatch(/const hasTextFlavor = Array\.from\(items\)\.some/);
    expect(srcDD).toMatch(/if \(hasTextFlavor && item\.type\.startsWith\("image\/"\)\)/);
    expect(srcDD).toMatch(/attachment_paste_skipped_text_preview/);
  });
});

// Spec-mirror: the decision table the patched function encodes. Kept in lockstep
// with the source-guards above (a DOM/jsdom E2E of the renderer closure is a
// deferred follow-up — this proves the decision table, the guards prove the wire).
function preprocessSpec({ ctx, w, h, encode }) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (v) => {
      if (!settled) {
        settled = true;
        resolve({ resolved: true, value: v });
      }
    };
    try {
      if (!ctx) {
        done("ORIGINAL");
        return;
      }
      let W = w,
        H = h;
      if (!W || !H) {
        done("ORIGINAL");
        return;
      }
      if (W > 512 || H > 512) {
        const r = Math.min(512 / W, 512 / H);
        W = Math.round(W * r);
        H = Math.round(H * r);
      }
      const optimized = encode(W, H);
      if (!optimized || optimized.length < 8 || optimized === "data:,") {
        done("ORIGINAL");
        return;
      }
      done(optimized);
    } catch (_e) {
      done("ORIGINAL");
    }
  });
}

describe("D19-F001 — preprocess decision table (spec mirror)", () => {
  it("null 2d context → original", async () => {
    expect((await preprocessSpec({ ctx: null, w: 100, h: 100, encode: () => "x" })).value).toBe("ORIGINAL");
  });
  it("0×0 decode → original (never 'data:,')", async () => {
    expect((await preprocessSpec({ ctx: {}, w: 0, h: 0, encode: () => "OK123456789" })).value).toBe("ORIGINAL");
  });
  it("blank/failed encode → original", async () => {
    expect((await preprocessSpec({ ctx: {}, w: 100, h: 100, encode: () => "data:," })).value).toBe("ORIGINAL");
  });
  it("encoder throw → original (never hangs)", async () => {
    const r = await preprocessSpec({
      ctx: {},
      w: 100,
      h: 100,
      encode: () => {
        throw new Error("boom");
      },
    });
    expect(r.resolved).toBe(true);
    expect(r.value).toBe("ORIGINAL");
  });
  it("healthy image → optimized JPEG", async () => {
    const r = await preprocessSpec({ ctx: {}, w: 100, h: 100, encode: () => "data:image/jpeg;base64,optimized12345" });
    expect(r.value).toBe("data:image/jpeg;base64,optimized12345");
  });
  it("downscales >512 preserving aspect", async () => {
    const r = await preprocessSpec({
      ctx: {},
      w: 1024,
      h: 2048,
      encode: (W, H) => `data:image/jpeg;base64,w${W}h${H}consistslong`,
    });
    expect(r.value).toContain("w256h512");
  });
});
