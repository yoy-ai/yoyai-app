/**
 * W1110-A140 pin: saveGenericAPIKey must honour the setupIntegration contract.
 *
 * BUG (production, user-visible):
 *   src/integrations/manager.js#setupIntegration NEVER throws on bad credentials.
 *   It RESOLVES `{ success: false, error }` (connector missing / testConnection
 *   rejected → disconnect + return). src/preload.js:341 only forwards it.
 *   saveGenericAPIKey guarded the call with try/catch ALONE and never read
 *   `result`, so:
 *     1. the renderer painted the green "✅ Connected!" screen for a key the
 *        backend had just rejected, and
 *     2. `connectState[connId]` had already been written BEFORE the await, and
 *        connect-cards.js / connect-render.js read that map as pure truthiness
 *        (`!!connectState[app.id]`), so the app card stayed green afterwards.
 *   Net effect: the user is told YOY has access to an app it does not have.
 *
 * HOUSE PATTERN: connect-oauth-test.js L203-224 already handles this exact
 * contract ("Fix (ghost-ipc)"). This test pins the same discipline for the
 * generic API-key wizard, which was missed.
 *
 * Guards:
 *  A140-1  `result.success === false` is checked (contract honoured).
 *  A140-2  the failure branch precedes the success-screen branch in source order.
 *  A140-3  connectState[connId] is never written before the awaited call.
 *  A140-4  behaviour: {success:false} → failure UI, no ghost state entry.
 *  A140-5  behaviour: {success:true}  → success UI, connected entry written once.
 *  A140-6  behaviour: rejected promise → error toast, no ghost state entry.
 *  A140-7  behaviour: failed re-save preserves a previously valid badge.
 *  A140-8  error text is escaped into innerHTML (no raw error injection).
 */
import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FILE = path.resolve(__dirname, "../../renderer/js/connect-generic.js");
const src = fs.readFileSync(FILE, "utf8");

/** Extract `async function saveGenericAPIKey(...) { ... }` by brace matching. */
function extractFn(text, name) {
  const start = text.indexOf(`async function ${name}(`);
  if (start === -1) throw new Error(`${name} not found`);
  const brace = text.indexOf("{", start);
  let depth = 0;
  for (let i = brace; i < text.length; i++) {
    if (text[i] === "{") depth++;
    else if (text[i] === "}") {
      depth--;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  throw new Error(`unbalanced braces in ${name}`);
}

const fnSrc = extractFn(src, "saveGenericAPIKey");

/** Build an isolated harness around the extracted function. */
function harness(behaviour, { priorState } = {}) {
  const body = { innerHTML: "<form>old wizard</form>" };
  const input = { value: "sk-test-key" };
  const document = {
    getElementById(id) {
      if (id === "wizard-body") return body;
      if (id === "wiz-api-key") return input;
      return null;
    },
  };
  const connectState = {};
  if (priorState !== undefined) connectState["acme"] = priorState;

  const toasts = [];
  const summaryCalls = [];
  const bizCalls = [];
  const rerenderCalls = [];

  const showToast = (m, t) => toasts.push({ m, t });
  const updateConnectSummary = () => summaryCalls.push(1);
  const renderBizCategories = () => bizCalls.push(1);
  const renderGenericWizardAPI = (...a) => rerenderCalls.push(a);
  const _ctEscape = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const window = {
    YOY: {
      setupIntegration:
        behaviour === "throw" ? () => Promise.reject(new Error("ipc blew up")) : () => Promise.resolve(behaviour),
    },
  };

  const factory = new Function(
    "document",
    "window",
    "connectState",
    "showToast",
    "updateConnectSummary",
    "renderBizCategories",
    "renderGenericWizardAPI",
    "_ctEscape",
    `return (${fnSrc});`,
  );
  const fn = factory(
    document,
    window,
    connectState,
    showToast,
    updateConnectSummary,
    renderBizCategories,
    renderGenericWizardAPI,
    _ctEscape,
  );
  return { fn, body, connectState, toasts, summaryCalls, bizCalls, rerenderCalls };
}

describe("W1110-A140 saveGenericAPIKey honours the setupIntegration contract", () => {
  it("A140-1: checks result.success === false instead of relying on try/catch", () => {
    expect(fnSrc).toMatch(/result\s*\.\s*success\s*===\s*false/);
  });

  it("A140-2: failure branch is emitted before the success screen", () => {
    // Anchor on the rendered heading markup, not bare words (the patch comment
    // above the branch also mentions "Connected!").
    const failAt = fnSrc.indexOf('<div style="font-weight:700;font-size:17px;">Connection failed</div>');
    const okAt = fnSrc.indexOf('<div style="font-weight:700;font-size:17px;">Connected!</div>');
    expect(failAt).toBeGreaterThan(-1);
    expect(okAt).toBeGreaterThan(-1);
    expect(failAt).toBeLessThan(okAt);
  });

  it("A140-3: connectState is never assigned before the awaited bridge call", () => {
    const awaitAt = fnSrc.indexOf("await window.YOY.setupIntegration");
    // The object-literal write only; `restoreConnState()` legitimately assigns
    // the snapshot back (that is the rollback path, not an optimistic write).
    const writeAt = fnSrc.indexOf("connectState[connId] = {");
    expect(awaitAt).toBeGreaterThan(-1);
    expect(writeAt).toBeGreaterThan(awaitAt);
  });

  it("A140-4: {success:false} shows the failure UI and leaves no ghost badge", async () => {
    const h = harness({ success: false, error: "Invalid API key" });
    await h.fn("acme");
    expect(h.body.innerHTML).not.toContain("Connected!");
    expect(h.body.innerHTML).toContain("Connection failed");
    expect(h.body.innerHTML).toContain("Invalid API key");
    expect(h.connectState.acme).toBeUndefined();
    expect(h.toasts[0].t).toBe("error");
    // Failure must not refresh the summary as if connected.
    expect(h.summaryCalls.length).toBe(0);
  });

  it("A140-4b: a result-less (undefined) resolution is treated as failure", async () => {
    const h = harness(undefined);
    await h.fn("acme");
    expect(h.body.innerHTML).not.toContain("Connected!");
    expect(h.connectState.acme).toBeUndefined();
  });

  it("A140-5: {success:true} paints success and writes exactly one connected entry", async () => {
    const h = harness({ success: true, message: "ok" });
    await h.fn("acme");
    expect(h.body.innerHTML).toContain("Connected!");
    expect(h.connectState.acme).toMatchObject({ connected: true, method: "api-key" });
    expect(typeof h.connectState.acme.connectedAt).toBe("number");
    expect(h.summaryCalls.length).toBe(1);
    expect(h.bizCalls.length).toBe(1);
  });

  it("A140-6: a rejected bridge leaves no ghost badge and toasts the error", async () => {
    const h = harness("throw");
    await h.fn("acme");
    expect(h.connectState.acme).toBeUndefined();
    expect(h.body.innerHTML).not.toContain("Connected!");
    expect(h.toasts.some((t) => t.t === "error")).toBe(true);
  });

  it("A140-7: a failed re-save preserves a previously valid badge", async () => {
    const prior = { connected: true, method: "api-key", connectedAt: 111 };
    const h = harness({ success: false, error: "nope" }, { priorState: prior });
    await h.fn("acme");
    expect(h.connectState.acme).toEqual(prior);
  });

  it("A140-8: backend error text is escaped before innerHTML injection", () => {
    const failBlock = fnSrc.slice(fnSrc.indexOf("result?.error"));
    expect(failBlock).toContain("_ctEscape(errMsg)");
    expect(failBlock).not.toMatch(/' \+ errMsg \+ '/);
  });
});
