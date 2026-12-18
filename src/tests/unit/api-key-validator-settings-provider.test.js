import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const validator = require("../../renderer/js/api-key-validator.js");

function element(id, value = "") {
  return {
    id,
    value,
    attributes: {},
    parentNode: null,
    children: [],
    getAttribute(name) {
      return this.attributes[name] || null;
    },
    setAttribute(name, nextValue) {
      this.attributes[name] = String(nextValue);
    },
    insertBefore(node) {
      node.parentNode = this;
      this.children.push(node);
    },
    appendChild(node) {
      node.parentNode = this;
      this.children.push(node);
    },
    addEventListener() {},
  };
}

describe("API Keys Settings provider resolution", () => {
  it("uses the selected provider from the API key form", async () => {
    let received;
    const input = element("new-api-key", "sk-ant-1234567890");
    const provider = element("new-key-provider", "anthropic");
    const doc = {
      body: element("body"),
      getElementById(id) {
        return { "new-api-key": input, "new-key-provider": provider }[id] || null;
      },
      createElement: (tag) => element(tag),
    };
    const win = {
      YOY: {
        validateApiKey(args) {
          received = args;
          return { valid: true };
        },
      },
    };

    const status = await validator.validate(win, doc, "new-api-key");
    expect(received).toEqual({ key: "sk-ant-1234567890", provider: "anthropic" });
    expect(status.getAttribute("data-tone")).toBe("ok");
  });
});
