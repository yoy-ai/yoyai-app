const { buildServedRoutePayload } = require("../../runtime/sdk/served-route-payload");

describe("served-route payload key truth", () => {
  it("preserves the exact index when identical provider/model keys exist", () => {
    const keys = [
      { provider: "zai-coding", model: "glm-5.3", key: "first-aaaaaaaa" },
      { provider: "zai-coding", model: "glm-5.3", key: "second-bbbbbbbb" },
      { provider: "zai-coding", model: "glm-5.3", key: "third-cccccccc" },
    ];
    const result = buildServedRoutePayload({ selectedEntry: keys[2] }, { apiKeys: keys });
    expect(result.servedKeyIdx).toBe(2);
    expect(result.servedKeyFp).toBe("fp:cccccccc");
  });

  it("returns null metadata instead of inventing a current key", () => {
    expect(buildServedRoutePayload(null, { apiKeys: [] })).toEqual({ servedKeyFp: null, servedKeyIdx: null });
  });
});
