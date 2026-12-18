// memory-import-chatgpt-export.test.js — ChatGPT REAL export shape (2026-12-12)
// Contract: the ChatGPT file lane reads what OpenAI actually ships in a data export —
// conversations.json, an array of conversations, each with a `mapping` tree — and turns
// what the USER said into memories. The old parser only knew [{content}] / {memories:[…]},
// so a real export imported 0 facts ("No memories found").
//
// Runs the REAL module (src/ipc/memory-import-handlers.js) against an isolated temp data
// root. Electron is stubbed through Module._load; the live profile is never touched.
const fs = require("fs");
const os = require("os");
const path = require("path");
const Module = require("module");

const SRC = path.resolve(__dirname, "../../ipc/memory-import-handlers.js");
const { register } = require(SRC);

let picked = null; // the file the fake dialog hands back, or null for "cancelled"
const __origLoad = Module._load;
const electronStub = {
  app: { getPath: () => null },
  dialog: {
    showOpenDialog: async () => (picked ? { canceled: false, filePaths: [picked] } : { canceled: true, filePaths: [] }),
  },
};
Module._load = function (request, parent, isMain) {
  if (request === "electron") return electronStub;
  return __origLoad.call(this, request, parent, isMain);
};

function harness() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-chatgpt-export-"));
  const handlers = {};
  register(
    { handle: (ch, fn) => (handlers[ch] = fn) },
    { mainWindow: null, DATA_DIR: dir, getPath: (name, d) => path.join(d || dir, name), memorySystem: null },
  );
  const lt = path.join(dir, "profile", "memories", "dci", "long-term");
  const bodies = () => {
    try {
      return fs
        .readdirSync(lt)
        .filter((f) => f.endsWith(".md"))
        .sort()
        .map((f) => fs.readFileSync(path.join(lt, f), "utf8"));
    } catch (_) {
      return [];
    }
  };
  const run = async (json) => {
    picked = path.join(dir, "conversations.json");
    fs.writeFileSync(picked, JSON.stringify(json));
    const r = await handlers["import-chatgpt-memory"]({});
    picked = null;
    return r;
  };
  return { dir, handlers, bodies, run, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

// One conversation in the real export shape: mapping nodes with parent/children links.
function conversation(title, turns) {
  const ids = turns.map((_, i) => "n" + i);
  const mapping = { clientcreate_root: { id: "clientcreate_root", message: null, parent: null, children: [ids[0]] } };
  turns.forEach((t, i) => {
    mapping[ids[i]] = {
      id: ids[i],
      message: {
        id: ids[i],
        author: { role: t.role, metadata: {} },
        content: { content_type: "text", parts: t.role ? [t.text] : [] },
        create_time: 1760000000 + i,
      },
      parent: i === 0 ? "clientcreate_root" : ids[i - 1],
      children: i === turns.length - 1 ? [] : [ids[i + 1]],
    };
  });
  return { title, create_time: 1760000000, update_time: 1760000100, mapping, current_node: ids[ids.length - 1] };
}

describe("ChatGPT file lane — real export shape (conversations.json with a mapping tree)", () => {
  let h;
  beforeEach(() => {
    h = harness();
  });
  afterEach(() => {
    h.cleanup();
  });

  it("imports what the user said as memories (assistant turns are not memories)", async () => {
    const r = await h.run([
      conversation("About me", [
        { role: "user", text: "I'm Alex, I live in Sydney and I run a small tech company called LiteCo." },
        { role: "assistant", text: "Nice to meet you, Alex." },
        { role: "user", text: "Please always answer short and direct, and call me Boss." },
      ]),
      conversation("Work", [
        { role: "user", text: "I review pull requests every morning before 9." },
        { role: "assistant", text: "Noted." },
        { role: "user", text: "My main project is YOY, a personal AI assistant." },
      ]),
    ]);
    expect(r.success).toBe(true);
    expect(r.imported).toBe(4);
    const bodies = h.bodies();
    expect(bodies).toHaveLength(4);
    expect(bodies.some((b) => b.includes("call me Boss"))).toBe(true);
    expect(bodies.some((b) => b.includes("Nice to meet you"))).toBe(false);
  });

  it("reads turns in conversation order even when the mapping keys are unordered", async () => {
    const c = conversation("One", [
      { role: "user", text: "First thing the user said here." },
      { role: "user", text: "Second thing the user said here." },
    ]);
    c.mapping = Object.fromEntries(Object.entries(c.mapping).reverse());
    const r = await h.run([c]);
    expect(r.success).toBe(true);
    expect(r.imported).toBe(2);
    expect(
      h
        .bodies()
        .map((b) => (b.includes("First thing") ? 1 : 0) + (b.includes("Second thing") ? 2 : 0))
        .sort(),
    ).toEqual([1, 2]);
  });

  it("skips system turns, tool calls and empty parts", async () => {
    const r = await h.run([
      conversation("Mixed", [
        { role: "system", text: "You are ChatGPT, a large language model." },
        { role: "user", text: "The user keeps a real fact in this turn." },
        { role: "assistant", text: "" },
        { role: "tool", text: "tool output is not a memory" },
      ]),
    ]);
    expect(r.success).toBe(true);
    expect(r.imported).toBe(1);
    expect(h.bodies()[0]).toContain("real fact");
  });

  it("still reads the older shapes: an array of {content} and {memories:[…]}", async () => {
    const a = await h.run([
      { content: "The user lives in Melbourne." },
      { text: "The user moved there in March 2024." },
    ]);
    expect(a).toEqual({ success: true, imported: 2, source: "ChatGPT" });
    h.cleanup();
    h = harness();
    const b = await h.run({ memories: [{ content: "The user has a golden retriever named Biscuit." }] });
    expect(b).toEqual({ success: true, imported: 1, source: "ChatGPT" });
  });

  it("a real export with no user text reports 'No memories found' and writes nothing", async () => {
    const r = await h.run([conversation("Empty", [{ role: "assistant", text: "Only the assistant spoke here." }])]);
    expect(r).toEqual({ success: false, error: "No memories found" });
    expect(h.bodies()).toHaveLength(0);
  });

  it("cancel in the file dialog writes nothing", async () => {
    picked = null;
    const r = await h.handlers["import-chatgpt-memory"]({});
    expect(r).toEqual({ success: false, error: "No file selected" });
    expect(h.bodies()).toHaveLength(0);
  });
});
