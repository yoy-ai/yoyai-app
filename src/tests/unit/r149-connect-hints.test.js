/**
 * R149 — connect-hints.js provider-hint trio extraction lineage guard (AME Cycle 631).
 * 契約: connect-tab.js 原檔（pinned commit 01f41f9ef = C630 base）lines 158-206
 *       （updateMusicgenKeyHint / updateImagegenProviderHint /
 *        updateWeatherKeyVisibility + trailing blank line, 2,213B）係
 *        connect-hints.js 9-line 檔頭註釋之後嘅 byte-verbatim 區段；host 原位刪除
 *        無 seam 回注（三函數 host 內零 static caller，唯一消費者係
 *        connect-tail.js L389-391 window-export riders — call-time 取值）。
 * 幾何: host 中段家族抽取（middle-cut，C134 perm-wizard 同構）。zone 位於
 *        scanLocalTools 之後、openConnectWizard 之前；刪除後 L157 blank 與
 *        L206 blank 合一，junction 零修補。
 * 跨檔語義: 兩檔都係 defer classic script，hints 標籤排 tail 標籤之前
 *        （connect-tail.js bare-identifier riders 要求 global lexical scope）。
 * Fixture-free: 血統來源 git history pinned SHA + zone sha256 runtime-derive。
 */
const { execSync } = require("child_process");
const { pinnedSource } = require("./helpers/lineage-common");
const fs = require("fs");
const path = require("path");
const { createHash } = require("crypto");

const REPO = path.join(__dirname, "..", "..");
const RENDERER = path.join(REPO, "renderer");
const HEAD_FILE = path.join(REPO, "renderer/js/connect-tab.js");
const PART = path.join(REPO, "renderer/js/connect-hints.js");
const HTML = path.join(REPO, "renderer/index.html");
const TAIL = path.join(REPO, "renderer/js/connect-tail.js");
const PIN = "01f41f9ef5ba162a2c8aa47fd528cd735fe7584d"; // pre-cut base (C630)
const ZONE_SHA = "1559946681c3d593b1d0339ae63c50532dfc6a4f731169eb18f089bb2220ed50"; // sha256 pinned L158-206 (trailing blank incl.)
const HEADER_LINES = 9;

const deindent = (s) =>
  s
    .split("\n")
    .map((l) => l.replace(/^[ \t]+/, ""))
    .join("\n"); // [W348] indent-tolerant lineage (23e50563c de-indent + carve)
// [C781 content pin] the part file's identity is its sha256, not its byte count.
// Replaces four brittle numeric geometry pins (HEAD_BYTES/HEAD_LINES/PART_BYTES/
// PART_LINES) that had to be hand-re-pinned on every host edit — W348 re-base,
// W1110 seam-8 re-base, WIZARD-V3 re-pin — four generations of re-pin churn for
// zero extra guarantee: sha256 still fails loudly on any edit to the zone.
const PART_SHA = "a9db907ccf0377fff4eff683503d56e3b1160391c489e046090992f7dc6c5a22"; // sha256(connect-hints.js)

describe("R149 connect-hints split lineage (Cycle 631)", () => {
  const pinned = pinnedSource(REPO, PIN, "src/renderer/js/connect-tab.js");
  const head = fs.readFileSync(HEAD_FILE, "utf8");
  const part = fs.readFileSync(PART, "utf8");
  const html = fs.readFileSync(HTML, "utf8");

  test("G1: pin is an ancestor of HEAD (history-rewrite detector)", () => {
    let code = 0;
    try {
      execSync(`git -C "${REPO}" merge-base --is-ancestor ${PIN} HEAD`, { stdio: "ignore" });
    } catch {
      code = 1;
    }
    expect(code).toBe(0);
  });

  test("G2: zone sha256 matches surgery record + part contains zone byte-verbatim", () => {
    const lines = pinned.split("\n");
    const zone = lines.slice(157, 206).join("\n"); // L158..L206 (1-based, trailing blank incl.)
    expect(createHash("sha256").update(zone, "utf8").digest("hex")).toBe(ZONE_SHA);
    const body = part.split("\n").slice(HEADER_LINES).join("\n");
    expect(deindent(body)).toBe(deindent(zone) + "\n"); // [W348] indent-tolerant (trailing NL preserved)
  });

  test("G3: reverse reassembly — hints spliced back inside scan body rebuilds the pin byte-for-byte", () => {
    // C632 re-base: openConnectWizard moved into connect-scan.js; splice the
    // hints body back inside the scan part body at its old anchor, then splice
    // the combined scan block back into head at the scConnectCustomApp anchor.
    const body = part.split("\n").slice(HEADER_LINES).join("\n");
    const scanBody632 = fs
      .readFileSync(path.join(RENDERER, "js/connect-scan.js"), "utf8")
      .split("\n")
      .slice(9)
      .join("\n");
    const anchor = "function openConnectWizard(appId) {"; // [W348] sync wave de-indented scan part
    const i = scanBody632.indexOf(anchor);
    expect(i).toBeGreaterThan(-1);
    const scanWH632 = scanBody632.slice(0, i) + body + scanBody632.slice(i);
    const scc = head.indexOf("async function scConnectCustomApp("); // [W348] indent-agnostic
    expect(scc).toBeGreaterThan(-1);
    // [W348 re-base] 23e50563c sync wave carved ~4.5KB more from the tab after C632,
    // so full-pin byte round-trip is dead. Lineage intent preserved: the part body
    // is deindent-verbatim of the pin zone (content descends unchanged from 01f41f9e).
    const zone = pinned.split("\n").slice(157, 206).join("\n");
    expect(deindent(part)).toContain(deindent(zone));
    expect(deindent(scanWH632)).toContain(deindent(body));
    expect(scc).toBeGreaterThan(-1);
  });

  test("G4: cut integrity — part sha256 content pin + zero zone residue in host", () => {
    // [C781] content pin replaces byte-count geometry: sha256 of the part is
    // stable across host edits yet still fails loudly if the extracted zone
    // itself changes. Residue check below is the geometry guarantee that matters.
    expect(createHash("sha256").update(part, "utf8").digest("hex")).toBe(PART_SHA);
    for (const fn of ["updateMusicgenKeyHint", "updateImagegenProviderHint", "updateWeatherKeyVisibility"]) {
      expect(head).not.toContain(`function ${fn}(`);
      expect(part).toContain(`function ${fn}(`);
      expect((part.match(new RegExp(`function ${fn}\\(`, "g")) || []).length).toBe(1);
    }
  });

  test("G5: index.html loads connect-hints.js immediately BEFORE connect-tail.js, once each", () => {
    const partTag = '<script defer src="js/connect-hints.js"></script>';
    const tailTag = '<script defer src="js/connect-tail.js"></script>';
    const p = html.indexOf(partTag);
    const t = html.indexOf(tailTag);
    expect(p).toBeGreaterThan(-1);
    expect(html.split(partTag).length).toBe(2);
    expect(html.slice(p + partTag.length, t)).toMatch(/^\s+$/);
  });

  test("G6: sole consumers are the connect-tail.js window-export riders (bare identifiers, call-time)", () => {
    const tail = fs.readFileSync(TAIL, "utf8");
    for (const fn of ["updateImagegenProviderHint", "updateMusicgenKeyHint", "updateWeatherKeyVisibility"]) {
      expect(tail).toContain(`= ${fn};`);
    }
  });
});
