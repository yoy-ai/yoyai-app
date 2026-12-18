/**
 * W119 — one-click API key validation (renderer contract tests).
 *
 * Pins the behaviour that matters:
 *  - never silent (every reachable outcome produces a human sentence)
 *  - never guesses the provider (wrong-provider validation is worse than none)
 *  - display-only (no pricing, no quota, no trial numbers)
 *  - no HTML injection surface
 */
import { describe, it, expect } from "vitest";
import { createRequire } from "module";

const require = createRequire(import.meta.url);
const mod = require("../../renderer/js/api-key-validator.js");

const COPY = mod.COPY;

// ── fake DOM helpers ─────────────────────────────────────────────────────
function makeEl(id, opts = {}) {
  const el = {
    id,
    value: opts.value != null ? opts.value : "",
    attributes: {},
    children: [],
    parentNode: null,
    listeners: {},
    textContent: "",
    className: "",
    getAttribute(k) {
      return Object.prototype.hasOwnProperty.call(this.attributes, k) ? this.attributes[k] : null;
    },
    setAttribute(k, v) {
      this.attributes[k] = String(v);
    },
    addEventListener(ev, fn) {
      (this.listeners[ev] = this.listeners[ev] || []).push(fn);
    },
    insertBefore(node, ref) {
      node.parentNode = this;
      this.children.push(node);
      return node;
    },
    appendChild(node) {
      node.parentNode = this;
      this.children.push(node);
      return node;
    },
    nextSibling: null,
  };
  return el;
}

function makeDoc(seed = {}) {
  const store = Object.assign({}, seed);
  return {
    store,
    body: makeEl("body"),
    getElementById(id) {
      return store[id] || null;
    },
    createElement(tag) {
      return makeEl(tag);
    },
  };
}

describe("W119 COPY — never-silent guarantee", () => {
  it("every reachable non-idle outcome has a human sentence", () => {
    const must = [
      "checking",
      "valid",
      "invalidPrefix",
      "invalidFallback",
      "noBridge",
      "noProvider",
      "tooShort",
      "threw",
    ];
    for (const k of must) {
      expect(typeof COPY[k], k).toBe("string");
      expect(COPY[k].trim().length, k).toBeGreaterThan(0);
    }
  });

  it("idle is intentionally empty (nothing to say before typing)", () => {
    expect(COPY.idle).toBe("");
  });

  it("bridge-missing message tells the user saving still works", () => {
    expect(COPY.noBridge).toContain("繼續儲存");
  });

  it("provider-unknown message explains what to do", () => {
    expect(COPY.noProvider).toContain("供應商");
  });
});

describe("W119 provider resolution — never guesses", () => {
  it("rejects non-strings", () => {
    expect(mod.cleanProvider(null)).toBe(null);
    expect(mod.cleanProvider(undefined)).toBe(null);
    expect(mod.cleanProvider(42)).toBe(null);
    expect(mod.cleanProvider({})).toBe(null);
  });

  it("lowercases and trims a valid provider", () => {
    expect(mod.cleanProvider("  OpenAI ")).toBe("openai");
  });

  it("rejects overly long values", () => {
    expect(mod.cleanProvider("a".repeat(41))).toBe(null);
  });

  it("rejects values with unsafe characters", () => {
    expect(mod.cleanProvider("open ai")).toBe(null);
    expect(mod.cleanProvider("<script>")).toBe(null);
  });

  it("explicit provider wins over everything", () => {
    const win = { activeProviderId: "xai" };
    const doc = makeDoc();
    expect(mod.resolveProvider(win, doc, "openai")).toBe("openai");
  });

  it("falls back to window state", () => {
    const win = { activeProviderId: "anthropic" };
    expect(mod.resolveProvider(win, makeDoc(), null)).toBe("anthropic");
  });

  it("ignores removed wizard-v2 ids even if a stale element appears", () => {
    const card = makeEl("ob-provider-card");
    card.setAttribute("data-provider", "google");
    const doc = makeDoc({ "ob-provider-card": card });
    expect(mod.resolveProvider({}, doc, null)).toBe(null);
  });

  it("returns null when nothing is knowable", () => {
    expect(mod.resolveProvider({}, makeDoc(), null)).toBe(null);
  });
});

describe("W119 bridge resolution", () => {
  it("finds YOY.validateApiKey", () => {
    const win = { YOY: { validateApiKey: () => {} } };
    expect(mod.resolveBridge(win)).toBe(win.YOY);
  });

  it("falls back to electronAPI.validateApiKey", () => {
    const win = { electronAPI: { validateApiKey: () => {} } };
    expect(mod.resolveBridge(win)).toBe(win.electronAPI);
  });

  it("returns null when no bridge exists", () => {
    expect(mod.resolveBridge({})).toBe(null);
    expect(mod.resolveBridge(null)).toBe(null);
  });
});

describe("W119 result mapping", () => {
  it("valid result maps to the ok tone", () => {
    const m = mod.messageForResult({ valid: true, error: "" });
    expect(m.tone).toBe("ok");
    expect(m.text).toBe(COPY.valid);
  });

  it("invalid result surfaces the real provider error", () => {
    const m = mod.messageForResult({ valid: false, error: "insufficient quota" });
    expect(m.tone).toBe("bad");
    expect(m.text).toContain("insufficient quota");
  });

  it("invalid result without an error still says something", () => {
    const m = mod.messageForResult({ valid: false, error: "" });
    expect(m.tone).toBe("bad");
    expect(m.text).toContain("API key");
  });

  it("garbage result is treated as a hard failure, not a pass", () => {
    expect(mod.messageForResult(null).tone).toBe("warn");
    expect(mod.messageForResult("nope").tone).toBe("warn");
  });
});

describe("W119 validate() behaviour", () => {
  it("empty key stays silent and never calls the bridge", async () => {
    let called = 0;
    const win = {
      YOY: {
        validateApiKey: () => {
          called++;
        },
      },
      activeProviderId: "openai",
    };
    const input = makeEl("new-api-key", { value: "   " });
    const doc = makeDoc({ "new-api-key": input });
    await mod.validate(win, doc, "new-api-key");
    expect(called).toBe(0);
  });

  it("too-short key warns instead of calling the provider", async () => {
    let called = 0;
    const win = {
      YOY: {
        validateApiKey: () => {
          called++;
        },
      },
      activeProviderId: "openai",
    };
    const input = makeEl("new-api-key", { value: "abc" });
    const doc = makeDoc({ "new-api-key": input });
    await mod.validate(win, doc, "new-api-key");
    expect(called).toBe(0);
  });

  it("missing bridge produces an honest message, not a false failure", async () => {
    const input = makeEl("new-api-key", { value: "sk-1234567890abcdef" });
    const doc = makeDoc({ "new-api-key": input });
    const node = await mod.validate({}, doc, "new-api-key");
    expect(node).toBeTruthy();
    expect(node.getAttribute("data-tone")).toBe("warn");
    expect(node.textContent).toBe(COPY.noBridge);
  });

  it("unknown provider refuses to validate rather than guessing", async () => {
    let called = 0;
    const win = {
      YOY: {
        validateApiKey: () => {
          called++;
        },
      },
    };
    const input = makeEl("new-api-key", { value: "sk-1234567890abcdef" });
    const doc = makeDoc({ "new-api-key": input });
    const node = await mod.validate(win, doc, "new-api-key");
    expect(called).toBe(0);
    expect(node.textContent).toBe(COPY.noProvider);
  });

  it("success path calls the bridge with the resolved provider and shows ok", async () => {
    let received = null;
    const win = {
      YOY: {
        validateApiKey: (args) => {
          received = args;
          return { valid: true, error: "" };
        },
      },
      activeProviderId: "openai",
    };
    const input = makeEl("new-api-key", { value: "  sk-1234567890abcdef  " });
    const doc = makeDoc({ "new-api-key": input });
    const node = await mod.validate(win, doc, "new-api-key");
    expect(received).toEqual({ key: "sk-1234567890abcdef", provider: "openai" });
    expect(node.textContent).toBe(COPY.valid);
    expect(node.getAttribute("data-tone")).toBe("ok");
  });

  it("rejection path shows the real error text", async () => {
    const win = {
      YOY: { validateApiKey: () => ({ valid: false, error: "invalid x-api-key" }) },
      activeProviderId: "anthropic",
    };
    const input = makeEl("new-api-key", { value: "sk-ant-000000000000" });
    const doc = makeDoc({ "new-api-key": input });
    const node = await mod.validate(win, doc, "new-api-key");
    expect(node.textContent).toContain("invalid x-api-key");
    expect(node.getAttribute("data-tone")).toBe("bad");
  });

  it("a throwing bridge is reported, never swallowed", async () => {
    const win = {
      YOY: {
        validateApiKey: () => {
          throw new Error("boom");
        },
      },
      activeProviderId: "openai",
    };
    const input = makeEl("new-api-key", { value: "sk-1234567890abcdef" });
    const doc = makeDoc({ "new-api-key": input });
    const node = await mod.validate(win, doc, "new-api-key");
    expect(node.textContent).toBe(COPY.threw);
  });

  it("a rejecting bridge is reported, never swallowed", async () => {
    const win = {
      YOY: { validateApiKey: () => Promise.reject(new Error("net down")) },
      activeProviderId: "openai",
    };
    const input = makeEl("new-api-key", { value: "sk-1234567890abcdef" });
    const doc = makeDoc({ "new-api-key": input });
    const node = await mod.validate(win, doc, "new-api-key");
    expect(node.textContent).toBe(COPY.threw);
  });

  it("missing input element does not throw", async () => {
    await expect(mod.validate({}, makeDoc(), "nope")).resolves.toBeNull();
  });
});

describe("W119 attach + boot", () => {
  it("attach is idempotent", () => {
    const input = makeEl("new-api-key");
    const doc = makeDoc({ "new-api-key": input });
    expect(mod.attach({}, doc, "new-api-key")).toBe(input);
    const firstCount = (input.listeners.input || []).length;
    mod.attach({}, doc, "new-api-key");
    expect((input.listeners.input || []).length).toBe(firstCount);
  });

  it("boot attaches the live settings input and reports it", () => {
    const b = makeEl("new-api-key");
    const doc = makeDoc({ "new-api-key": b });
    const attached = mod.boot({}, doc);
    expect(attached).toEqual(["new-api-key"]);
  });

  it("boot is safe on an empty document", () => {
    expect(mod.boot({}, makeDoc())).toEqual([]);
  });
});

describe("W119 source contracts", () => {
  it("uses textContent, never assigns innerHTML", async () => {
    const fs = await import("fs");
    const src = fs.readFileSync(new URL("../../renderer/js/api-key-validator.js", import.meta.url), "utf8");
    // Guard against the W118 false-positive trap: assert real assignments.
    expect(/\.innerHTML\s*=/.test(src)).toBe(false);
    expect(/\.textContent\s*=/.test(src)).toBe(true);
  });

  it("carries no pricing or quota numbers (display-only)", async () => {
    const fs = await import("fs");
    const src = fs.readFileSync(new URL("../../renderer/js/api-key-validator.js", import.meta.url), "utf8");
    expect(/\$\s?\d/.test(src)).toBe(false);
    expect(/\b2900\b|\b29000\b/.test(src)).toBe(false);
    expect(/\b14\b|\b30\b/.test(src)).toBe(false);
  });

  it("no longer scans removed wizard-v2 ids (r46a depin)", async () => {
    const fs = await import("fs");
    const src = fs.readFileSync(new URL("../../renderer/js/api-key-validator.js", import.meta.url), "utf8");
    expect(src).not.toContain("ob-api-key-input");
    expect(src).not.toContain("ob-provider-card");
    expect(src).not.toContain("ob-selected-provider");
  });

  it("calls the real IPC channel contract via the exposed bridge only", async () => {
    const fs = await import("fs");
    const src = fs.readFileSync(new URL("../../renderer/js/api-key-validator.js", import.meta.url), "utf8");
    expect(src).toContain("validateApiKey");
    expect(src).not.toContain("ipcRenderer");
    expect(src).not.toContain('require("electron")');
  });
});
