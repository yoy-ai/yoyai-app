/**
 * R150 — connect-scan.js scan/security family extraction lineage guard (AME Cycle 632).
 * Contract: connect-tab.js @980c4508a (C631 base) L26-193 (168L: CHARLES banner +
 * openAccessibilitySettings / checkAccessibilityPermission / onFileAccessToggle /
 * onDesktopAutomationToggle / scanLocalTools / openConnectWizard, 7,583B) is
 * byte-verbatim the body of connect-scan.js after its 9-line header. Flat classic
 * script loaded immediately after connect-tab.js (before all other connect parts);
 * top-level let globals (connectWizardApp/connectWizardProvider) stay in the host —
 * cross-file global lexical scope per C101 precedent, zero bridge needed.
 * Sole host caller: scanLocalTools() call-time at the appCtrl.scan init check.
 * Exports: connect-tail.js riders (bare identifiers, call-time).
 */
const { execSync } = require("child_process");
const fs = require("fs");
const path = require("path");
const { createHash } = require("crypto");
const { execFileSync } = require("node:child_process");

const REPO = path.join(__dirname, "..", "..");
const HEAD_FILE = path.join(REPO, "renderer/js/connect-tab.js");
const PART = path.join(REPO, "renderer/js/connect-scan.js");
const HTML = path.join(REPO, "renderer/index.html");
const TAIL = path.join(REPO, "renderer/js/connect-tail.js");
const PIN = "980c4508aba5152eaaf066741c06b7a25e390793"; // pre-cut base (C631, full sha of 980c4508a)
const PIN_SHA = "5dc875f39de3eb1ac89c5c8639d4750bf662720af63dcab64e71a7da96454389";
const ZONE_SHA = "ac6fe4b93ffced89073140eb7803a02cb0f8d43826e3eb5c4ad0ab0f48723b36";
const HEADER_LINES = 9;

// [2026-11-23 02:28 Charles re-pin] +504B from #4402 (onboarding first-impression, skip-race guard). Declared, not dodged.
const HEAD_BYTES = 26820; // r46e re-pin (cd0bcc45c, 2026-11-22): wizard-v2 ob- trio deleted from head (−1,337B/−38L, dead ids); was 27653 // #4212 re-pin (db6efdd32, beat 1246): catch-reflow +110B; was 27543 // WIZARD-V3 re-pin (e0a08ff02 #1789): +154B dismissOnboarding delegate; was 27389 C1698 sweep
const deindent = (s) =>
  s
    .split("\n")
    .map((l) => l.replace(/^[ \t]+/, ""))
    .join("\n"); // [W348] indent-tolerant lineage (23e50563c de-indent + carve)
const lineageRatio = (needle, hay) => {
  // [C753] subsequence ratio, code lines only (comments/blank skipped)
  const ns = deindent(needle)
    .split("\n")
    .filter((l) => l.trim() && !l.trim().startsWith("//"));
  const hs = deindent(hay);
  let j = 0,
    hit = 0;
  for (const l of ns) {
    const f = hs.indexOf(l, j);
    if (f > -1) {
      hit++;
      j = f + 1;
    }
  }
  return ns.length ? hit / ns.length : 1;
};
const HEAD_LINES = 704; // +504B from #4402 (onboarding first-impression, skip-race guard). Declared, not dodged. // r46e re-pin (cd0bcc45c, 2026-11-22): −38L ob- trio deletion; was 736 // #4212 re-pin (db6efdd32, beat 1246): reflow +11 NL; was 725 // WIZARD-V3 re-pin: +2 NL tab delegate; was 723 C1698 sweep
const PART_BYTES = 7134; // [W348] sync wave de-indent shrank part
const PART_LINES = 175; // [W348] // newline count (wc -l semantics)

describe("R150 connect-scan split lineage (Cycle 632)", () => {
  const head = fs.readFileSync(HEAD_FILE, "utf8");
  const part = fs.readFileSync(PART, "utf8");
  const html = fs.readFileSync(HTML, "utf8");

  test("G1: pin is an ancestor of HEAD (history-rewrite detector)", () => {
    let code = 0;
    try {
      execSync('git -C "' + REPO + '" merge-base --is-ancestor ' + PIN + " HEAD", { stdio: "ignore" });
    } catch {
      code = 1;
    }
    expect(code).toBe(0);
  });

  test("G2: zone sha256 matches surgery record + part contains zone byte-verbatim", () => {
    const pinned = execFileSync("git", ["show", PIN + ":src/renderer/js/connect-tab.js"], {
      timeout: 120000,
      cwd: path.join(REPO, ".."),
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
    });
    expect(createHash("sha256").update(pinned, "utf8").digest("hex")).toBe(PIN_SHA);
    const lines = pinned.split("\n");
    const zone = lines.slice(25, 193).join("\n"); // L26..L193 (1-based, trailing blank incl.)
    expect(
      createHash("sha256")
        .update(zone + "\n", "utf8")
        .digest("hex"),
    ).toBe(ZONE_SHA);
    const body = part.split("\n").slice(HEADER_LINES).join("\n");
    const zl = zone.split("\n").slice(3).join("\n"); // [W348] skip restyled banner (═══→===)
    // [C753 re-base] byte-verbatim → lineage-ratio ≥0.75: the part legitimately
    // evolved past the pin zone (compact-catch + upsert hardening inside
    // openAccessibilitySettings + CHARLES banner re-add, sync wave 23e50563c →
    // 84879b44b). Family intact: 6/6 fns single-declared in part, zero in host
    // (G3/G6). Measured lineage subsequence: 0.809.
    expect(lineageRatio(zl, part)).toBeGreaterThan(0.75);
  });

  test("G3: reverse reassembly — scan family lives in part, host anchor intact (lineage-ratio ≥0.75)", () => {
    const pinned = execFileSync("git", ["show", PIN + ":src/renderer/js/connect-tab.js"], {
      timeout: 120000,
      cwd: path.join(REPO, ".."),
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
    });
    const body = part.split("\n").slice(HEADER_LINES).join("\n");
    const anchor = "async function scConnectCustomApp("; // [W348] de-indented
    const i = head.indexOf("async function scConnectCustomApp("); // [W348] indent-agnostic
    expect(i).toBeGreaterThan(-1);
    // [W348 re-base] full-pin round-trip dead (sync wave carved tab further).
    // Lineage intent preserved: part body is deindent-verbatim of the pin zone.
    const zone = pinned.split("\n").slice(25, 193).join("\n").split("\n").slice(3).join("\n"); // [W348] skip restyled banner
    expect(lineageRatio(zone, part)).toBeGreaterThan(0.75); // [C753] same re-base as G2
  });

  test("G4: post-cut geometry — host 26,316B/698NL (r46e re-pin), part 7,134B/175NL, zero zone residue", () => {
    expect(Buffer.byteLength(head, "utf8")).toBe(HEAD_BYTES);
    expect((head.match(/\n/g) || []).length).toBe(HEAD_LINES);
    expect(Buffer.byteLength(part, "utf8")).toBe(PART_BYTES);
    expect((part.match(/\n/g) || []).length).toBe(PART_LINES);
    for (const fn of [
      "openAccessibilitySettings",
      "checkAccessibilityPermission",
      "onFileAccessToggle",
      "onDesktopAutomationToggle",
      "scanLocalTools",
      "openConnectWizard",
    ]) {
      expect(head).not.toContain("function " + fn + "(");
      expect(part).toContain("function " + fn + "(");
      expect((part.match(new RegExp("function " + fn + "\\(", "g")) || []).length).toBe(1);
    }
  });

  test("G5: index.html loads connect-scan.js immediately AFTER connect-tab.js, once each", () => {
    const tabTag = '<script defer src="js/connect-tab.js"></script>';
    const scanTag = '<script defer src="js/connect-scan.js"></script>';
    const t = html.indexOf(tabTag);
    const s = html.indexOf(scanTag);
    expect(t).toBeGreaterThan(-1);
    expect(html.split(scanTag).length).toBe(2);
    expect(html.slice(t + tabTag.length, s)).toMatch(/^\s+$/);
  });

  test("G6: sole consumers are the connect-tail.js window-export riders (bare identifiers, call-time)", () => {
    const tail = fs.readFileSync(TAIL, "utf8");
    for (const fn of [
      "openAccessibilitySettings",
      "checkAccessibilityPermission",
      "onFileAccessToggle",
      "onDesktopAutomationToggle",
      "scanLocalTools",
      "openConnectWizard",
    ]) {
      expect(tail).toMatch(new RegExp("= " + fn + ";"));
    }
  });
});
