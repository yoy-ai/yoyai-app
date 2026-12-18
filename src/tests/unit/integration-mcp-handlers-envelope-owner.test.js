// 12 envelopes read e.message directly -> a NON-Error throw published error:undefined.
const { register } = require("../../ipc/integration-mcp-handlers");
const wire = (m) => {
  const h = new Map();
  register(
    { handle: (c, f) => h.set(c, f) },
    {
      getMcpManager: () => m,
      getIntegrationManager: () => null,
      loadConfig: () => ({}),
      saveConfig: () => {},
      getToolExecutor: () => null,
    },
  );
  return h;
};
const call = (h, a) => h.get("mcp-add-server")({}, a);
describe("mcp envelope owner", () => {
  test("non-Error STRING throw yields that string", async () => {
    expect(
      (
        await call(
          wire({
            addServer: () => {
              throw "boom";
            },
          }),
          { id: "s" },
        )
      ).error,
    ).toBe("boom");
  });
  test("real Error keeps its message", async () => {
    expect(
      (
        await call(
          wire({
            addServer: () => {
              throw new Error("m");
            },
          }),
          { id: "s" },
        )
      ).error,
    ).toBe("m");
  });
  test("message bounded to 200 chars", async () => {
    expect(
      (
        await call(
          wire({
            addServer: () => {
              throw new Error("x".repeat(500));
            },
          }),
          { id: "s" },
        )
      ).error.length,
    ).toBe(200);
  });
});
