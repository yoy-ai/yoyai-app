"use strict";
/**
 * [unchecked-IPC 2026-11-24 Hugo] renderer paste reads the clipboard IPC envelope as if it were a string.
 *
 * BUG (origin/main @ 7be9a2c45, src/renderer/js/ui-utilities.js:158-175, hit #6 of
 * scan-unchecked-ipc.py — ipc "nativeClipboardGet"):
 *
 *   const text = await window.YOY.nativeClipboardGet();
 *   if (text !== null && text !== undefined) { input.value = text; showToast("Pasted!", "success"); }
 *
 * The main-side handler does NOT answer a bare string — src/ipc/file-shell-handlers.js:282-292
 * answers `{ success: true, text }`, and on a refusal it answers
 * `{ success: false, error }` (e.g. "clipboard read failed: …", and the tool-path
 * cancellation "Clipboard read cancelled — not approved by user."). Both answers are
 * objects, so the `!== null` check is always true:
 *   • success  -> input.value = the whole envelope  -> the user pastes "[object Object]"
 *   • refused  -> input.value = the failure envelope -> green "Pasted!" toast, nothing pasted,
 *                and the reason the user needed (approval/cancel) is never shown.
 *
 * CONTRACT PINNED HERE (executes the SHIPPED pasteToInput bytes via vm, not a copy):
 *   1. success envelope  -> input.value === res.text, success toast
 *   2. refused envelope  -> input.value untouched, ERROR toast carrying the main-side reason
 *   3. no bridge at all  -> error toast, input untouched (never a crash)
 */
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const UI = path.resolve(__dirname, "../../renderer/js/ui-utilities.js");
const IPC_RESULT = path.resolve(__dirname, "../../renderer/js/ipc-result.js");

const UI_SRC = fs.readFileSync(UI, "utf8");
const IPC_RESULT_SRC = fs.readFileSync(IPC_RESULT, "utf8");

function sliceFunction(src, name) {
  const at = src.indexOf("function " + name + "(");
  if (at === -1) throw new Error("function " + name + " not found in shipped source");
  // keep the `async ` prefix when the shipped function has one, so the vm body is legal
  const start = src.slice(Math.max(0, at - 6), at) === "async " ? at - 6 : at;
  const open = src.indexOf("{", start);
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === "{") depth++;
    else if (src[i] === "}") {
      depth--;
      if (depth === 0) return src.slice(start, i + 1);
    }
  }
  throw new Error("unbalanced braces in " + name);
}

/** Run the SHIPPED pasteToInput against a fake DOM + fake bridge. */
function runPaste(bridgeImpl, initialValue) {
  const toasts = [];
  const input = {
    value: initialValue === undefined ? "before" : initialValue,
    focus() {
      this.focused = true;
    },
  };
  const sandbox = {
    console,
    setTimeout,
    document: {
      getElementById: (id) => (id === "target-input" ? input : null),
    },
    showToast: (msg, kind) => toasts.push({ msg: String(msg), kind: kind || "" }),
    window: {},
  };
  vm.createContext(sandbox);
  // the real page has window === globalThis, so ipc-result.js's window.assertIpcOk IS the
  // global the renderer calls; mirror that here or the fix under test cannot resolve.
  sandbox.window = sandbox;
  // real assertIpcOk/ipcFailed bytes (single owner) — same as the page gets from ipc-result.js
  vm.runInContext(IPC_RESULT_SRC, sandbox);
  if (bridgeImpl) sandbox.window.YOY = { nativeClipboardGet: bridgeImpl };
  const body = sliceFunction(UI_SRC, "pasteToInput");
  vm.runInContext(body + "\nthis.__paste = pasteToInput;", sandbox);
  return sandbox
    .__paste("target-input")
    .then(() => ({ input, toasts }))
    .catch((e) => ({ input, toasts, threw: e }));
}

describe("pasteToInput reads the native-clipboard-get envelope", () => {
  test("success envelope {success:true,text} pastes the TEXT, not the object", async () => {
    const { input, toasts, threw } = await runPaste(async () => ({
      success: true,
      text: "hello-boss",
    }));
    expect(threw).toBeUndefined();
    expect(input.value).toBe("hello-boss");
    expect(String(input.value)).not.toMatch(/object Object/);
    expect(toasts.some((t) => t.kind === "success")).toBe(true);
  });

  test("refused envelope {success:false,error} leaves the input untouched and shows the reason", async () => {
    const reason = "Clipboard read cancelled — not approved by user.";
    const { input, toasts, threw } = await runPaste(async () => ({
      success: false,
      error: reason,
    }));
    expect(threw).toBeUndefined();
    expect(input.value).toBe("before");
    expect(toasts.some((t) => t.kind === "success")).toBe(false);
    const errToast = toasts.find((t) => t.kind === "error");
    expect(errToast).toBeTruthy();
    expect(errToast.msg).toContain("not approved by user");
  });

  test("missing bridge is reported as an error, never a crash", async () => {
    const { input, toasts, threw } = await runPaste(undefined);
    expect(threw).toBeUndefined();
    expect(input.value).toBe("before");
    expect(toasts.some((t) => t.kind === "error")).toBe(true);
  });
});
