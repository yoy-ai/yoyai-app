// [2026-12-01] Boss report: on first open the hamburger's Topics list is empty; you must
// close it and open it again for your topics to appear.
//
// Cause is a stale snapshot, not slow IPC:
//   _topicDeps() hands _render() the CURRENT _topics array;
//   _render() awaits loadTopics(), which sets _topics = freshArray (assignment, not mutation);
//   the destructured `topics` still points at the old empty array, so the Topics section
//   builds with nothing. Second open works because _topics was already filled by then.
//
// This test reproduces the sequence without a DOM: it loads the real render family into a
// sandbox, passes a stale snapshot plus a loader that replaces the list, and records what the
// Topics section is built with.
import { describe, it, expect, vi } from "vitest";
const fs = require("fs");
const path = require("path");

function loadRenderFamily() {
  const code = fs.readFileSync(path.join(process.cwd(), "src/renderer/js/hamburger-menu-render-family.js"), "utf8");
  const win = {};
  const node = () => ({
    appendChild() {},
    addEventListener() {},
    style: {},
    classList: { add() {}, remove() {}, toggle() {} },
  });
  const doc = { createElement: node, getElementById: () => node(), querySelector: () => null, addEventListener() {} };
  new Function("window", "document", "console", "localStorage", code)(win, doc, console, {
    getItem: () => null,
    setItem() {},
  });
  return win;
}

async function run({ withGetter }) {
  const win = loadRenderFamily();
  const built = [];
  win.HMTopicsSection = { build: (topics) => built.push(topics) };
  const el = { appendChild() {}, innerHTML: "" };

  let store = []; // what the menu currently holds (empty on first open)
  const topicsSnapshot = store; // destructured arg captured BEFORE the await
  const loader = async () => {
    // topic:list resolves and REPLACES the store
    store = [{ id: "topic-a" }, { id: "topic-b" }];
  };

  const args = {
    el,
    topics: topicsSnapshot,
    loadTopics: loader,
    item: () => ({}),
    divider: () => ({}),
    label: () => ({}),
    depthRow: () => ({}),
    topicItem: () => ({}),
    syncTTS: () => {},
    hide: () => {},
  };
  if (withGetter) args.getTopics = () => store;
  await win.HMRender.render(args);
  return built[0];
}

describe("hamburger first open shows the topics", () => {
  it("builds the Topics section from the list the loader actually produced", async () => {
    const builtWith = await run({ withGetter: true });
    expect(builtWith, "first open must render the loaded topics, not the stale snapshot").toHaveLength(2);
    expect(builtWith[0].id).toBe("topic-a");
  });

  it("documents the defect: without the getter the first open renders nothing", async () => {
    const builtWith = await run({ withGetter: false });
    expect(builtWith, "this is the bug the fix removes").toHaveLength(0);
  });
});
