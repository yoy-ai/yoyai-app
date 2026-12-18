const fs = require("fs");
const path = require("path");
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;

const SRC = path.resolve(__dirname, "../../renderer/js/enhancement-stt-settings.js");
const source = fs.readFileSync(SRC, "utf8");

function extractFunctionBody(name) {
  const start = source.indexOf(`async function ${name}()`);
  if (start < 0) throw new Error(`${name} not found`);
  const open = source.indexOf("{", start);
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === "{") depth += 1;
    if (source[i] === "}") {
      depth -= 1;
      if (depth === 0) return source.slice(open + 1, i);
    }
  }
  throw new Error(`${name} body is unbalanced`);
}

function fakeDom() {
  const values = {
    "imggen-provider": "openai",
    "imggen-apikey": "key",
    "imggen-model": "model",
  };
  return { getElementById: (id) => ({ value: values[id] || "" }) };
}

test("saveImageGen shows failure toast when saveConfig returns success:false", async () => {
  const toasts = [];
  const body = extractFunctionBody("saveImageGen");
  const fn = new AsyncFunction("window", "document", "showToast", "assertIpcOk", "restoreChatInput", body);
  const window = {
    YOY: {
      loadConfig: async () => ({}),
      saveConfig: async () => ({ success: false, error: "disk full" }),
    },
  };
  await fn(
    window,
    fakeDom(),
    (message, kind) => toasts.push({ message, kind }),
    (result, label) => {
      if (result && result.success === false) throw new Error(`${label} failed: ${result.error}`);
      return result;
    },
    () => {},
  );
  expect(toasts).toEqual([
    { message: "Error saving: save image generation settings failed: disk full", kind: "error" },
  ]);
  expect(toasts.some(({ message }) => message.includes("saved") && !message.includes("Error"))).toBe(false);
});
