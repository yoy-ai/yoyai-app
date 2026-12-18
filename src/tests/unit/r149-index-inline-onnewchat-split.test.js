/**
 * R149 — index-inline-onnewchat.js split lineage guard (AME C731 seam-7, 2026-11-06)
 * 契約: index-inline-1.js（pinned commit 4cc25f85ae，pre-seam-7 last-touch）
 *       zone L506-790 (285L) relay onNewChat listener + streaming-response handler tail
 *       + auto-save/window-controls byte-verbatim 搬去 js/index-inline-onnewchat.js：
 *       開帶 "// Listen for incoming messages from relay" .. 收帶 btnClose listener close。
 * seam: R99 registrar pattern（u243/C100 先例）— part B 定義 _yoyRegisterOnNewChatTail()，
 *       part A DCL 原位留 4-line stub（registration-time preserved）。
 * 促升: 無 — registrar 內 free refs 經 shared global lexical scope + window bridges（R99）。
 * Fixture-free: 血統來源 git history pinned SHA。
 */
const { createHash } = require("crypto");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const REPO = path.join(__dirname, "..", "..");
const II1 = path.join(REPO, "renderer/js/index-inline-1.js");
const PART = path.join(REPO, "renderer/js/index-inline-onnewchat.js");
const HTML = path.join(REPO, "renderer/index.html");
const PKG = path.resolve(__dirname, "../../../package.json");
const WRAP = "function _yoyRegisterOnNewChatTail() {";
const ZONE_S = "// Listen for incoming messages from relay";
const ZONE_E = "if (btnClose)";
// [2026-11-13 re-pin] G1 was a whole-zone byte-freeze vs pinned commit 4cc25f85ae.
// Debt beat (silent-catch purge) legitimately changed the zone: 3 silent catch →
// bounded log, 1 duplicated responseId dedup mechanism deleted (single owner =
// DEDUP LAYER 1), 2 resolved incident scar comments compressed. The freeze could
// never reconstruct after that. Narrowed to a ZONE_SHA256 content pin: the zone
// must still run between the same boundary markers and hash to the pinned value,
// so ANY undeclared byte change still trips. Split fidelity provenance: verified
// byte-verbatim against 4cc25f85ae at split time (2026-11-06, git history).
const ZONE_SHA256 = "f1c958dc8e41d3259796545149a0d072e76dfacbc8f80da18c3e4bddc180232e";
// [2026-11-18 re-pin] Debt beat L184 (cognitive-complexity 44 -> 18) legitimately
// changed the zone again: 5 cohesive helpers (_yoyBufferTopicMessage / _yoyDedupKeyFor /
// _yoyScheduleAiRender / _yoyRenderAiResponse / _yoyBuildToolMedia / _yoyFlushQueuedImagesToBubble)
// lifted to script scope AFTER the wrapper close (zone boundary unchanged, same
// markers, same wrapper position). Callback body now guard-flow only; behaviour
// byte-equivalent (same guards/order/log strings/500ms/3s timing). Precedent:
// 2026-11-13 re-pin below. Zone sha 8556ed6d… -> f1c958dc….
function findIdx(lines, sub, from) {
  for (let i = from || 0; i < lines.length; i++) if (lines[i].includes(sub)) return i;
  return -1;
}

describe("R149 index-inline-onnewchat split lineage (C731 seam-7)", () => {
  const head = fs.readFileSync(II1, "utf8");
  const part = fs.readFileSync(PART, "utf8");
  const pl = part.split("\n");

  // zone = registrar body between the same boundary markers (ZONE_S → first "});" past ZONE_E)
  const zs = findIdx(pl, ZONE_S);
  let ze = -1;
  for (let i = zs + 1; i < pl.length; i++) {
    if (pl[i].includes(ZONE_E)) {
      for (let j = i + 1; j < pl.length; j++)
        if (pl[j].trim() === "});") {
          ze = j;
          break;
        }
      break;
    }
  }

  test("G1: onNewChat tail zone ZONE_SHA256-pinned inside the registrar wrapper", () => {
    expect(zs).toBeGreaterThan(-1);
    expect(ze).toBeGreaterThan(zs);
    const w = findIdx(pl, WRAP);
    expect(w).toBe(4); // 4-line header comment, then wrapper open
    expect(zs).toBe(w + 1); // zone opens right after the wrapper
    const body = pl.slice(w + 1, ze + 1).join("\n");
    expect(createHash("sha256").update(body).digest("hex")).toBe(ZONE_SHA256);
    expect(pl[ze + 1]).toBe("}"); // wrapper close
    expect(pl[pl.length - 1]).toBe(""); // trailing newline
  });

  test("G2: single-home — stub once in head, wrapper once in part, zone gone from head", () => {
    expect(head.split("_yoyRegisterOnNewChatTail();").length - 1).toBe(1);
    expect(part.split(WRAP).length - 1).toBe(1);
    expect(head).not.toContain(ZONE_S);
    expect(head).not.toContain("STREAMING RESPONSE HANDLER");
    expect(head).not.toContain("btnClose");
    expect(part).toContain("STREAMING RESPONSE HANDLER");
    expect(part).toContain("btnClose");
  });

  test("G3: index.html loads part after index-inline-1.js, before index-inline-stream-done.js; exactly once", () => {
    const html = fs.readFileSync(HTML, "utf8");
    const a = html.indexOf('src="js/index-inline-1.js"');
    const b = html.indexOf("js/index-inline-onnewchat.js");
    const d = html.indexOf("js/index-inline-stream-done.js");
    expect(a).toBeGreaterThan(-1);
    expect(b).toBeGreaterThan(a);
    expect(d).toBeGreaterThan(b);
    expect(html.split("js/index-inline-onnewchat.js").length - 1).toBe(1);
  });

  test("G4: both files under the 40960B lane cap", () => {
    expect(Buffer.byteLength(head)).toBeLessThan(40960);
    expect(Buffer.byteLength(part)).toBeLessThan(40960);
  });

  test("G5: knip entry lists index-inline-onnewchat.js", () => {
    const pkg = JSON.parse(fs.readFileSync(PKG, "utf8"));
    expect(pkg.knip.entry).toContain("src/renderer/js/index-inline-onnewchat.js");
  });

  test("G6: both files stay syntactically valid classic scripts (vm.Script compile, no exec)", () => {
    expect(() => new vm.Script(head)).not.toThrow();
    expect(() => new vm.Script(part)).not.toThrow();
  });
});
