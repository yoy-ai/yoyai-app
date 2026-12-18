// acc-guest-version-pill.test.js — pins the settings-sweep item 5 finding (pre-launch, 2026-12-07):
// "About: version + update check button present and responds".
//
// DEFECT SHAPE (user-feels-it): a brand-new user who has NOT signed in opens
// Settings → Account and reads "YOY Version —". The version card ships TWO
// twins in index.html: the guest one (#acc-guest-version-label) and the
// signed-in one (#acc-version-label). Both leave the factory showing "—" and
// rely on JS to overwrite it. account.js:_renderAccountVersionLabel() only ever
// looked up the SIGNED-IN id, so the guest pill was a placeholder forever —
// the very first-run surface that says "Free updates automatically" could not
// name its own version. Measured live on 30b3173c3 (isolated instance, real
// click on the Settings button): guest label text "—", while window.YOY
// app.getVersion() reported 1.7.1 on the same instance.
//
// WHY (sweep evidence, not a guess): the sweep captured BOTH pills in one
// session — guest visible with "—", signed-in hidden with "—" — so the
// signed-in pill was unmeasured. This test therefore asserts the WIRING (the
// function addresses both ids) rather than a screenshot of either one.
//
// HOW: nothing is re-implemented. G1/G2 ask the real HTML. G3 runs the REAL
// function from account.js against a fake DOM and a fake getVersionInfo, and
// reads both pills back.
//
// RED-first on main 6d4ad1389: G2 + G3 fail (2 red / 3 green). After the fix: 5/5.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it, expect } from "vitest";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.join(HERE, "..", "..", "renderer");
const HTML = fs.readFileSync(path.join(SRC, "index.html"), "utf8");
const ACCOUNT_JS = fs.readFileSync(path.join(SRC, "js", "account.js"), "utf8");

const GUEST_ID = "acc-guest-version-label";
const SIGNED_IN_ID = "acc-version-label";

describe("account tab — version pill is wired on both cards", () => {
  // G1 — both twins ship in the markup (if one is renamed, the pin must follow).
  it("G1: both version pill ids exist in index.html", () => {
    expect(HTML).toContain(`id="${GUEST_ID}"`);
    expect(HTML).toContain(`id="${SIGNED_IN_ID}"`);
  });

  // G2 — the single owner function names BOTH ids. Extract its body by brace
  // walk so a comment elsewhere in the file cannot satisfy this by accident.
  it("G2: _renderAccountVersionLabel addresses the guest id, not only the signed-in id", () => {
    const start = ACCOUNT_JS.indexOf("async function _renderAccountVersionLabel(");
    expect(start, "function not found in account.js").toBeGreaterThan(-1);
    let depth = 0;
    let end = -1;
    for (let i = ACCOUNT_JS.indexOf("{", start); i < ACCOUNT_JS.length; i++) {
      if (ACCOUNT_JS[i] === "{") depth++;
      else if (ACCOUNT_JS[i] === "}") {
        depth--;
        if (depth === 0) {
          end = i + 1;
          break;
        }
      }
    }
    expect(end, "function body not closed").toBeGreaterThan(start);
    const body = ACCOUNT_JS.slice(start, end);
    expect(body).toContain(GUEST_ID);
    expect(body).toContain(SIGNED_IN_ID);
  });

  // G3 — run the REAL function. Fake DOM + fake getVersionInfo; read both back.
  const runReal = async (versionInfo) => {
    const pills = { [GUEST_ID]: { textContent: "—" }, [SIGNED_IN_ID]: { textContent: "—" } };
    const document = { getElementById: (id) => pills[id] || null };
    const window = { YOY: { getVersionInfo: async () => versionInfo } };
    const console_ = { warn: () => {} };
    const start = ACCOUNT_JS.indexOf("async function _renderAccountVersionLabel(");
    let depth = 0;
    let end = -1;
    for (let i = ACCOUNT_JS.indexOf("{", start); i < ACCOUNT_JS.length; i++) {
      if (ACCOUNT_JS[i] === "{") depth++;
      else if (ACCOUNT_JS[i] === "}") {
        depth--;
        if (depth === 0) {
          end = i + 1;
          break;
        }
      }
    }
    const src = ACCOUNT_JS.slice(start, end).replace("async function", "return async function");
    const fn = new Function("document", "window", "console", src)(document, window, console_);
    await fn();
    return pills;
  };

  it("G3: a version string reaches the GUEST pill (new user, not signed in)", async () => {
    const pills = await runReal({ version: "1.7.1" });
    expect(pills[GUEST_ID].textContent).toBe("v1.7.1");
    expect(pills[SIGNED_IN_ID].textContent).toBe("v1.7.1");
  });

  // G4 — legacy string shape (the function already handles it; keep it that way).
  it("G4: a plain-string version still renders on both pills", async () => {
    const pills = await runReal("9.9.9");
    expect(pills[GUEST_ID].textContent).toBe("v9.9.9");
    expect(pills[SIGNED_IN_ID].textContent).toBe("v9.9.9");
  });

  // G5 — fail-soft: no version info leaves the placeholder, never a crash.
  it("G5: no version info keeps the placeholder on both pills", async () => {
    const pills = await runReal(null);
    expect(pills[GUEST_ID].textContent).toBe("—");
    expect(pills[SIGNED_IN_ID].textContent).toBe("—");
  });
});
