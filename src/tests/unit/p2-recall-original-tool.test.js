/**
 * [V6 P2 2026-11-09] recall_original tool wiring.
 *
 * Proves the last mile of Boss's DCI intent: the model sees a thin INDEX
 * (topic card) and can pull the real conversation back on demand — which is
 * what makes a long memory affordable. A broken tool here means the index
 * silently becomes a dead end, so this test runs the REAL handler.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");

const hp = require("../../runtime/sdk/history-projection");
const paths = require("../../runtime/paths");
const { applyMemoryRecallOriginalMixin } = require("../../tool-handlers/memory-recall-original-tools");
const { getToolDefinitions } = require("../../tool-handlers/tool-definitions");

const TOPIC = "HOME";

class FakeExecutor {}
applyMemoryRecallOriginalMixin(FakeExecutor);

const rows = [
  { role: "user", timestamp: 1_700_000_000_000, content: "Boss: 記住 shopfitter ABN 要驗" },
  { role: "assistant", timestamp: 1_700_000_060_000, content: "AI: 已記錄，ABN 驗證排入隊列" },
  { role: "user", timestamp: 1_700_000_120_000, content: "Boss: 仲有 Pure Marble GBP 未 update" },
];

describe("V6 P2 — recall_original tool", () => {
  let prev;
  let tmp;

  beforeEach(() => {
    prev = process.env.YOY_DATA_DIR;
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-recall-tool-"));
    process.env.YOY_DATA_DIR = tmp;
    fs.mkdirSync(path.join(tmp, "topics", TOPIC), { recursive: true });
    hp.appendToArchive(paths.getPath("topics"), TOPIC, rows);
  });

  afterEach(() => {
    if (prev === undefined) delete process.env.YOY_DATA_DIR;
    else process.env.YOY_DATA_DIR = prev;
    try {
      fs.rmSync(tmp, { recursive: true, force: true });
    } catch {
      /* best effort */
    }
  });

  it("is actually advertised to the model", () => {
    const defs = getToolDefinitions();
    const def = defs.find((d) => d.function?.name === "recall_original");
    expect(def).toBeTruthy();
    expect(def.function.parameters.required).toEqual(["topic_id"]);
    expect(def.function.description).toMatch(/ORIGINAL conversation/);
  });

  it("returns the real original turns for a card span", async () => {
    const ex = new FakeExecutor();
    const out = await ex._caseRecallOriginal({ topic_id: TOPIC, from_index: 0, to_index: 1 });

    expect(out).toContain("ABN 要驗");
    expect(out).toContain("已記錄");
    expect(out).not.toContain("Pure Marble"); // span respected, nothing extra
    expect(out).toMatch(/2 original message/);
  });

  it("explains itself instead of dumping the whole archive when no span is given", async () => {
    const ex = new FakeExecutor();
    const out = await ex._caseRecallOriginal({ topic_id: TOPIC });
    expect(out).toMatch(/nothing recovered/);
    expect(out).toMatch(/span/);
  });

  it("fails loudly with guidance when topic_id is missing", async () => {
    const ex = new FakeExecutor();
    const out = await ex._caseRecallOriginal({});
    expect(out).toMatch(/topic_id is required/);
    expect(out).toContain("recall_original(topic_id=");
  });
});
