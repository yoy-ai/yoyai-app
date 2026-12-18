// W1110 — activation gate fail-closed hardening (security-adjacent).
//
// Before: showActivationScreen() dereferenced 4 gate nodes with zero null
// guard. One missing node => TypeError => account.js's caller catch runs
// hideActivationScreen() => app UN-hidden => suspended/banned gate unwound
// (fail-open). The fix: verify all critical nodes exist FIRST; if incomplete,
// keep the app hidden, leave one _accTrail line, return without throwing.
//
// The r31 G10 byte pin is re-pinned to this drift commit per the documented
// C140/W126/W148/C748 sanctioned re-pin playbook (attribution in header).
const fs = require("fs");
const path = require("path");

const SRC = path.join(__dirname, "../../renderer/js/account-tz-activation.js");
const src = fs.readFileSync(SRC, "utf8");

// ── Harness: same pattern as w1109 trail test (real file in stub scope) ──
function load(opts = {}) {
  const warns = [];
  const els = opts.els || {};
  const document = {
    getElementById: (id) => (Object.prototype.hasOwnProperty.call(els, id) ? els[id] : null),
    querySelector: (sel) => (opts.app && sel === ".app" ? opts.app : null),
    createElement: () => ({ style: {}, textContent: "", onclick: null, appendChild() {} }),
  };
  const win = { addEventListener() {}, YOY: opts.YOY, location: { reload() {} } };
  const factory = new Function(
    "window",
    "document",
    "localStorage",
    "console",
    "Intl",
    src +
      "\n;return { showActivationScreen, hideActivationScreen, checkAndHandleActivation, _accTrail, emitted: () => _accTrailEmitted };",
  );
  const api = factory(win, document, {}, { warn: (...a) => warns.push(a.join(" ")), log() {}, error() {} }, undefined);
  return { api, warns, win };
}

function fullEls() {
  const mk = () => ({ textContent: "", innerHTML: "", style: {}, appendChild() {} });
  return {
    "activation-gate-screen": mk(),
    "ag-icon": mk(),
    "ag-title": mk(),
    "ag-message": mk(),
    "ag-actions": mk(),
  };
}

describe("W1110 — activation gate fail-closed (real file)", () => {
  it("A1: happy path unchanged — full gate drawn, zero trail lines", () => {
    const els = fullEls();
    const { api, warns } = load({ els, app: { style: {} } });
    api.showActivationScreen({ title: "Suspended", icon: "⚠️", message: "reason", showLogout: true, showContact: true });
    expect(els["ag-icon"].textContent).toBe("⚠️");
    expect(els["ag-title"].textContent).toBe("Suspended");
    expect(els["ag-message"].textContent).toBe("reason");
    expect(api.emitted()).toBe(0);
    expect(warns.length).toBe(0);
  });

  it("A2: missing ag-actions — no throw, app STAYS hidden, 1 trail line", () => {
    const els = fullEls();
    delete els["ag-actions"]; // partial DOM — the old bug trigger
    const app = { style: {} };
    const { api, warns } = load({ els, app });
    expect(() =>
      api.showActivationScreen({ title: "Suspended", icon: "⚠️", message: "reason", showLogout: true }),
    ).not.toThrow();
    expect(app.style.display).toBe("none"); // fail-closed: barrier held
    expect(api.emitted()).toBe(1);
    expect(warns.length).toBe(1);
    expect(warns[0]).toContain("activation-gate-missing");
    expect(warns[0]).toContain("activation-gate-missing:ag-actions");
  });

  it("A3: banned flow with missing ag-icon — still gate-blocked, never unwinds", async () => {
    const els = fullEls();
    delete els["ag-icon"];
    const app = { style: {} };
    const { api, warns } = load({ els, app });
    const p = api.checkAndHandleActivation({ status: "banned", reason: "test" });
    expect(app.style.display).toBe("none"); // synchronous draw path held
    await expect(p).resolves.toBe(false); // still gate-blocked
    expect(api.emitted()).toBe(1);
    expect(warns[0]).toContain("activation-gate-missing:ag-icon");
  });

  it("A4: missing screen element — trail line names +no-screen, app hidden", () => {
    const els = fullEls();
    delete els["activation-gate-screen"];
    const app = { style: {} };
    const { api, warns } = load({ els, app });
    api.showActivationScreen({ title: "x", icon: "y", message: "z", showLogout: true });
    expect(app.style.display).toBe("none");
    expect(warns[0]).toContain("activation-gate-missing-screen");
  });

  it("A5: guard block present and runs BEFORE first bare dereference", () => {
    expect(src).toContain("W1110 fail-closed");
    expect(src).toContain("const MISSING_IDS");
    const guardPos = src.indexOf("const missing = MISSING_IDS.filter");
    const firstDeref = src.indexOf('document.getElementById("ag-icon").textContent');
    expect(guardPos).toBeGreaterThan(-1);
    expect(guardPos).toBeLessThan(firstDeref);
  });

  it("A6: exactly the 3 content writes + actions deref remain, all after guard", () => {
    const bare = (src.match(/document\.getElementById\("ag-(?:icon|title|message)"\)\.textContent =/g) || []).length;
    expect(bare).toBe(3);
    expect(src).toContain('const actions = document.getElementById("ag-actions");');
    expect(src.indexOf("const actions = document.getElementById")).toBeGreaterThan(src.indexOf("W1110 fail-closed"));
  });

  it("A7: happy-path ordering — guard, content, buttons, show", () => {
    const iGuard = src.indexOf("W1110 fail-closed");
    const iContent = src.indexOf('document.getElementById("ag-icon").textContent');
    const iActions = src.indexOf('actions.innerHTML = ""');
    const iShow = src.indexOf('screen.style.display = "flex"');
    expect(iGuard).toBeGreaterThan(-1);
    expect(iGuard).toBeLessThan(iContent);
    expect(iContent).toBeLessThan(iActions);
    expect(iActions).toBeLessThan(iShow);
  });
});
