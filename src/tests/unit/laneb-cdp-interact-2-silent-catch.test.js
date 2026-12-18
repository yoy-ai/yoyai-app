/**
 * Lane B batch 30 — cdp-interact per-char key dispatch + modal eval-parse silent catches.
 *
 * cdp-interact.js:198/:201 — a dead Input domain used to drop every per-char
 * keyDown/keyUp with zero signal while the caller still reported typing success.
 * Now inline counters + warn-once; the fail-open fallback loop is UNCHANGED
 * (pin: same early-return contract, remaining chars still attempted).
 *
 * cdp-interact.js:338 — handleModal click-eval JSON.parse failure used to read
 * as {clicked:false} — a CDP transport regression masqueraded as "Button not
 * found", misleading the agent's next move. Counter modalClickParseFailed +
 * warn-once; the {clicked:false, reason:"eval-parse"} fail-open UNCHANGED.
 *
 * Run: node src/tests/unit/laneb-cdp-interact-2-silent-catch.test.js
 * (Added to vitest exclude per documented r203/r204 runner-mismatch reason.)
 */
const path = require("path");

const REPO = path.resolve(__dirname, "..", "..", "..");
const SRC_TOOLS = path.join(REPO, "src/tools");
const cdpInteract = require(path.join(SRC_TOOLS, "cdp-interact.js"));
const cdpState = require(path.join(SRC_TOOLS, "cdp-state.js"));
const fs = require("fs");

const { check, withWarnCapture, settle, summary } = require("./helpers/laneb-harness");

// Hermetic typing domains via the cdp-state seam (batch 4-11 convention).
function installFakeDomains({ keyDownThrows, keyUpThrows, verifyValue, keyEvents }) {
  const fakeInput = {
    insertText: async () => {}, // fast path fires; acceptance decided by verifyValue
    dispatchKeyEvent: async (p) => {
      if (p.type === "keyDown" && keyDownThrows) throw new Error("Input domain dead");
      if (p.type === "keyUp" && keyUpThrows) throw new Error("Input domain dead");
      keyEvents.push(p);
    },
  };
  const fakeRuntime = {
    evaluate: async ({ expression }) => {
      if (expression.includes("new Promise")) return { result: { value: "[]" } }; // options poll -> none
      return { result: { value: verifyValue } }; // focus/clear eval + verify check
    },
  };
  cdpState.set("_cdpInput", fakeInput);
  cdpState.set("_cdpRuntime", fakeRuntime);
}

// Hermetic CDP client: detect evals get a visible modal; click evals (hit.click())
// are scriptable per-test. getCDPClient() returns the cdpState "_client" seam.
function installFakeClient({ clickEvalValue }) {
  let clickEvals = 0;
  const fakeClient = {
    send: async (_method, params) => {
      const expr = (params && params.expression) || "";
      if (expr.includes("hit.click()")) {
        clickEvals += 1;
        const v = typeof clickEvalValue === "function" ? clickEvalValue(clickEvals) : clickEvalValue;
        return { result: { value: v } };
      }
      return { result: { value: JSON.stringify({ present: true, text: "Continue?", actions: ["OK"] }) } };
    },
  };
  cdpState.set("_client", fakeClient);
}

async function main() {
  // --- _typeRealAndSelect: keyDown failures ---
  cdpInteract.__laneBResetForTests();
  const keyEvents = [];
  installFakeDomains({ keyDownThrows: true, verifyValue: "", keyEvents });
  const r1 = await withWarnCapture(() => cdpInteract._typeRealAndSelect("#q", "hi", { typed: "hi" }));
  check(
    "keyDown fail-open: same return contract (combobox, 0 options, typed kept)",
    r1.result && r1.result.combobox === true && r1.result.comboboxOptions === 0 && r1.result.typed === "hi",
  );
  check(
    "keyDown fail-open: loop NOT aborted — remaining chars attempted (keyUp x2 recorded)",
    keyEvents.length === 2 && keyEvents.every((k) => k.type === "keyUp"),
  );
  check("counter: keyDownDispatchFailed = 2", cdpInteract.__laneBCounters().keyDownDispatchFailed === 2);
  check(
    "warn: exactly once, names the drop-chars risk",
    // re-pin 2026-11-14: message now rendered by the single owner template
    // "<what> failed — continuing"; impact moved into <what>, so the guard
    // pins once-ness + the keyDown subject + the drop-chars risk itself.
    r1.lines.length === 1 && /keyDown/.test(r1.lines[0]) && /drop characters/.test(r1.lines[0]),
  );
  check("counter: keyUpDispatchFailed untouched (0)", cdpInteract.__laneBCounters().keyUpDispatchFailed === 0);

  // warn-once: second failing call adds counter, not warns
  const keyEvents2 = [];
  installFakeDomains({ keyDownThrows: true, verifyValue: "", keyEvents: keyEvents2 });
  const r2 = await withWarnCapture(() => cdpInteract._typeRealAndSelect("#q", "hi", { typed: "hi" }));
  check(
    "warn-once: second failure -> counter 4, zero new warns",
    cdpInteract.__laneBCounters().keyDownDispatchFailed === 4 && r2.lines.length === 0,
  );

  // --- _typeRealAndSelect: keyUp failures (separate counter/message) ---
  cdpInteract.__laneBResetForTests();
  const keyEvents3 = [];
  installFakeDomains({ keyUpThrows: true, verifyValue: "", keyEvents: keyEvents3 });
  const r3 = await withWarnCapture(() => cdpInteract._typeRealAndSelect("#q", "hi", { typed: "hi" }));
  check("keyUp fail-open: same return contract", r3.result.combobox === true && r3.result.comboboxOptions === 0);
  check(
    "counter: keyUpDispatchFailed = 2, warn once, keyDown counter flat",
    cdpInteract.__laneBCounters().keyUpDispatchFailed === 2 &&
      cdpInteract.__laneBCounters().keyDownDispatchFailed === 0 &&
      r3.lines.length === 1 &&
      /keyUp/.test(r3.lines[0]) && // re-pin 2026-11-14: owner template renders "failed"
      /mis-fire/.test(r3.lines[0]),
  );

  // --- happy path: accepted insertText -> zero visibility tax ---
  cdpInteract.__laneBResetForTests();
  const keyEvents4 = [];
  installFakeDomains({ verifyValue: "hi", keyEvents: keyEvents4 });
  const r4 = await withWarnCapture(() => cdpInteract._typeRealAndSelect("#q", "hi", { typed: "hi" }));
  check(
    "happy path: accepted -> zero key events, zero counters, zero warns",
    keyEvents4.length === 0 &&
      r4.lines.length === 0 &&
      cdpInteract.__laneBCounters().keyDownDispatchFailed === 0 &&
      cdpInteract.__laneBCounters().keyUpDispatchFailed === 0,
  );

  cdpState.set("_cdpInput", null);
  cdpState.set("_cdpRuntime", null);

  // --- handleModal: click-eval parse failure ---
  cdpInteract.__laneBResetForTests();
  installFakeClient({ clickEvalValue: "<<not-json>>" });
  const m1 = await withWarnCapture(() => cdpInteract.handleModal("click", "OK"));
  const m1res = JSON.parse(m1.result);
  check(
    "modal parse fail-open: same contract (ok:false, Button not found, reason eval-parse)",
    m1res.ok === false && /Button not found: OK/.test(m1res.error) && m1res.reason === "eval-parse",
  );
  check(
    "counter: modalClickParseFailed = 1, warn exactly once",
    cdpInteract.__laneBCounters().modalClickParseFailed === 1 &&
      m1.lines.length === 1 &&
      /unparseable/.test(m1.lines[0]),
  );

  const m2 = await withWarnCapture(() => cdpInteract.handleModal("click", "OK"));
  check(
    "modal warn-once: second failure -> counter 2, zero new warns",
    cdpInteract.__laneBCounters().modalClickParseFailed === 2 && m2.lines.length === 0,
  );

  // --- handleModal happy path: parseable click -> clicked, zero tax ---
  cdpInteract.__laneBResetForTests();
  installFakeClient({
    clickEvalValue: (n) =>
      n === 1 ? JSON.stringify({ clicked: true, label: "OK" }) : JSON.stringify({ present: false }),
  });
  const m3 = await withWarnCapture(() => cdpInteract.handleModal("click", "OK"));
  const m3res = JSON.parse(m3.result);
  check(
    "modal happy: clicked reported, counter flat, no warn",
    m3res.ok === true && cdpInteract.__laneBCounters().modalClickParseFailed === 0 && m3.lines.length === 0,
  );

  cdpState.set("_client", null);

  // --- wiring (re-pin 2026-11-14): the 3 hand-rolled counter+warn-once pairs
  // collapsed onto the single fail-open owner _failOpenOnce(key, what, err) —
  // catch blocks now call it; the b29 no-cross-function-signal ratchet stays.
  const src = fs.readFileSync(path.join(SRC_TOOLS, "cdp-interact.js"), "utf8");
  check(
    "wiring: 3 fail-open catches wired to the single owner",
    /_failOpenOnce\("keyDownDispatch"/.test(src) &&
      /_failOpenOnce\("keyUpDispatch"/.test(src) &&
      /_failOpenOnce\("modalClickParse"/.test(src),
  );
  check(
    "wiring: hand-rolled warn-once+counter pairs gone (single owner ratchet)",
    !/_keyDownDispatchFailures/.test(src) && !/_keyUpDispatchFailures/.test(src) && !/_modalClickParseFailures/.test(src),
  );
  check("wiring: no cross-function signal helper (b29 ratchet lesson)", !/_laneBSignal/.test(src));

  // --- reset re-arms ---
  cdpInteract.__laneBResetForTests();
  // __laneBCounters() mixes numeric counters with boolean warn flags; comparing
  // every value to the number 0 made this assertion unpassable (false !== 0).
  check(
    "reset: counters zeroed",
    Object.entries(cdpInteract.__laneBCounters()).every(([k, v]) => (typeof v === "boolean" ? v === false : v === 0)),
  );

  summary("laneb-cdp-interact-2-silent-catch");
  settle();
}

main().catch((e) => {
  console.error(e);
  settle(true);
});
