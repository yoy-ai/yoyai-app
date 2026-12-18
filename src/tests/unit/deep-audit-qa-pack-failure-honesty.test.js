/**
 * The QA packs grade a model against memory scenarios. When sendMessage answers {success:false}, the old helper
 * turned that into "" and the checker marked the MODEL wrong — the pack lied about what failed, in the direction that
 * makes the harness look like the product needs work. Both helpers must now raise.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const src = readFileSync(path.join(ROOT, "src/renderer/js/qa-behavioral-packs.js"), "utf8");

// load the module in a fake browser: the file defines functions on window scope
function loadWith(sendMessage) {
  const window = {
    YOY: { sendMessage },
    assertIpcOk: (res, label) => {
      if (res && typeof res === "object" && (res.success === false || res.ok === false))
        throw new Error(label + " failed: " + (res.error || "unknown error"));
      return res;
    },
  };
  const factory = new Function(
    "window",
    "document",
    "showToast",
    "currentSessionId",
    "setTimeout",
    src + "\nreturn { runMemoryBehavioralPackV1, runMemoryBehavioralPackV2 };",
  );
  const doc = {
    getElementById: () => null,
    createElement: () => ({ style: {}, remove() {} }),
    body: { appendChild() {} },
  };
  const toasts = [];
  return {
    api: factory(
      window,
      doc,
      (m, t) => toasts.push({ m, t }),
      "sess-1",
      (fn) => fn(),
    ),
    toasts,
  };
}

describe("QA packs do not blame the model for an app failure", () => {
  it("V1 reports the IPC error instead of scoring an empty answer", async () => {
    const { api, toasts } = loadWith(async () => ({ success: false, error: "provider unavailable" }));
    await api.runMemoryBehavioralPackV1();
    const errors = toasts.filter((t) => t.t === "error").map((t) => t.m);
    expect(errors.join(" | ")).toMatch(/provider unavailable/);
  });

  it("V1 still runs normally when the IPC succeeds", async () => {
    const { api, toasts } = loadWith(async () => ({ success: true, response: "ALPHA-BRIDGE-731" }));
    await api.runMemoryBehavioralPackV1();
    expect(toasts.some((t) => /Memory QA V1/.test(t.m))).toBe(true);
  });
});
