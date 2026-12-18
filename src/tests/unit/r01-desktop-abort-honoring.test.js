require("../../tool-handlers/desktop-tools.js");
const { ToolExecutor } = require("../../tool-executor.js");

function makeExec({ aborted }) {
  const ex = Object.create(ToolExecutor.prototype);
  ex._abortSignal = { aborted };
  ex._actionVerifier = {
    captureBefore: async () => {},
    captureAfter: async () => {},
    verify: async () => ({ changed: true, shouldRetry: false }),
    reset: () => {},
  };
  return ex;
}

describe("R01-F012 — desktop automation honors the abort signal", () => {
  test("an aborted action is NOT executed (no new side effects after cancel)", async () => {
    const ex = makeExec({ aborted: true });
    let executed = false;
    const res = await ex._executeWithVerify(
      { type: "click", x: 10, y: 20 },
      async () => {
        executed = true;
        return { success: true };
      },
      async () => {
        executed = true;
        return { success: true };
      },
    );
    expect(executed).toBe(false);
    expect(res).toMatchObject({ success: false, aborted: true });
  });

  test("a non-aborted action still executes normally", async () => {
    const ex = makeExec({ aborted: false });
    let executed = false;
    const res = await ex._executeWithVerify(
      { type: "click", x: 10, y: 20 },
      async () => {
        executed = true;
        return { success: true, message: "ok" };
      },
      async () => ({ success: true }),
    );
    expect(executed).toBe(true);
    expect(res.success).toBe(true);
  });
});
