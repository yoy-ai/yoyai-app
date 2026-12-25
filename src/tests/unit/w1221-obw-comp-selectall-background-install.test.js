// w1221-obw-comp-selectall-background-install.test.js
// [2026-12-21] Pins the two onboarding Step-5 UX fixes from the Boss report (02:10):
//   A. one-click select/uncheck-all + "N of M selected" count
//   B. install is BACKGROUND — the wizard no longer blocks on a serial await queue
//
// WHY: the step shipped with 5 checkboxes, no way to opt out in one click, and an
// `await bridge.install(id)` loop that only called obwCompFinish() AFTER every
// download finished — so a new user sat on a progress bar for the whole queue.
// Settings → Capabilities already promised "you can leave this page, it keeps
// going"; onboarding did not.
//
// Source-extract assertions (repo convention: renderer is browser-global JS, no
// jsdom harness for one flow). Run:
//   npx vitest run src/tests/unit/w1221-obw-comp-selectall-background-install.test.js
import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";

const ROOT = path.resolve(__dirname, "../../..");
const HTML = fs.readFileSync(path.join(ROOT, "src/renderer/index.html"), "utf8");
const WIZ = fs.readFileSync(path.join(ROOT, "src/renderer/js/onboarding-wizard.js"), "utf8");

const compStepSlice = () => HTML.slice(HTML.indexOf('id="obw-comp-step"'), HTML.indexOf('id="obw-s5"'));
/** the body of a top-level `function NAME(...) { ... }` (balanced-brace scan) */
function fnBody(src, marker) {
  const at = src.indexOf(marker);
  if (at < 0) return null;
  const open = src.indexOf("{", at);
  let d = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === "{") d++;
    else if (src[i] === "}") {
      d--;
      if (d === 0) return src.slice(open, i + 1);
    }
  }
  return null;
}

describe("obw Step-5 components — select-all (A)", () => {
  it("the component step carries a select-all control and a selected-count label", () => {
    const s = compStepSlice();
    expect(s).toContain('id="obw-comp-toggleall"');
    expect(s).toContain("obwCompToggleAll()");
    expect(s).toContain('id="obw-comp-count"');
  });

  it("every rendered checkbox re-counts on change (no stale count)", () => {
    expect(WIZ).toContain('onchange="obwCompSyncSelAll()"');
  });

  it("obwCompToggleAll flips ALL boxes and obwCompSyncSelAll publishes the number", () => {
    const toggle = fnBody(WIZ, "function obwCompToggleAll()");
    const sync = fnBody(WIZ, "function obwCompSyncSelAll()");
    expect(toggle).toBeTruthy();
    expect(sync).toBeTruthy();
    expect(toggle).toContain(".obw-comp-check");
    expect(toggle).toContain("b.checked = makeChecked");
    expect(sync).toContain("obw-comp-count");
    expect(sync).toContain("selected");
    expect(sync).toContain("obw-comp-toggleall");
  });

  it("the Install button says how many rows it will install", () => {
    const sync = fnBody(WIZ, "function obwCompSyncSelAll()");
    expect(sync).toContain("obw-comp-install");
    expect(sync).toMatch(/Install selected/);
  });

  it("the rows are re-counted right after they are painted", () => {
    const body = fnBody(WIZ, "function obwCompRenderRows(");
    expect(body).toContain("obwCompSyncSelAll()");
  });
});

describe("obw Step-5 components — background install (B)", () => {
  it("obwCompInstall no longer awaits the installs in a serial loop", () => {
    const body = fnBody(WIZ, "async function obwCompInstall()");
    expect(body).toBeTruthy();
    // the old shape: `for (...) { ... await bridge.install(id) ... }`
    expect(body).not.toMatch(/for\s*\(\s*var i = 0; i < selected\.length/);
    expect(body).not.toContain("await bridge.install");
  });

  it("obwCompInstall fires one install per checked row and advances immediately", () => {
    const body = fnBody(WIZ, "async function obwCompInstall()");
    expect(body).toContain("bridge.install(id)");
    expect(body).toContain("obwCompFinish()");
    // obwCompFinish must be reachable BEFORE any download resolves — i.e. it is
    // called synchronously in the same function body, not inside a .then()
    const idxFinish = body.indexOf("obwCompFinish()");
    const idxThen = body.indexOf(".then(");
    expect(idxFinish).toBeGreaterThan(-1);
    expect(idxThen).toBeGreaterThan(-1);
    expect(idxFinish).toBeLessThan(idxThen);
  });

  it("a rejected or ok:false install is still reported per row (never unhandled)", () => {
    const body = fnBody(WIZ, "async function obwCompInstall()");
    expect(body).toContain(".catch(");
    expect(body).toContain('"failed"');
    expect(body).toContain("res.ok === false");
  });

  it("an empty selection still finishes without installing anything", () => {
    const body = fnBody(WIZ, "async function obwCompInstall()");
    expect(body).toContain("selected.length === 0");
  });
});
