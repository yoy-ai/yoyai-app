/**
 * verify-china-mirror.js — every platform must be checked, not just macOS.
 *
 * Regression this locks down (seen live on 2026-12-13):
 *   https://nindeai.cn/updates/latest.yml returned HTTP 200 whose payload was
 *   `path: PENDING-RELEASE.yaml` / `sha512: PENDING-RELEASE` — i.e. a manifest
 *   pointing at a file that does not exist. The post-release verifier only
 *   fetched latest-mac.yml (a plain 404 that the job tolerated as "not live
 *   yet"), so a Chinese Windows client was handed a dead manifest and its
 *   updater downloaded nothing. No test caught it because no check existed.
 */
import { createRequire } from "node:module";
import http from "node:http";

const require = createRequire(import.meta.url);
const {
  verifyMirror,
  classifyManifest,
  STATUS,
  PLATFORM_MANIFESTS,
} = require("../../../scripts/verify-china-mirror.js");

const VALID_MAC = `version: 1.6.0
files:
  - url: YOY-1.6.0.dmg
    sha512: macsha512value
    size: 100
path: YOY-1.6.0.dmg
sha512: macsha512value
releaseDate: '2026-12-13T00:00:00.000Z'
`;

const VALID_WIN = `version: 1.6.0
files:
  - url: YOY-Setup-1.6.0.exe
    sha512: winsha512value
    size: 200
path: YOY-Setup-1.6.0.exe
sha512: winsha512value
releaseDate: '2026-12-13T00:00:00.000Z'
`;

const VALID_LINUX = `version: 1.6.0
files:
  - url: YOY-1.6.0.AppImage
    sha512: linuxsha512value
    size: 300
path: YOY-1.6.0.AppImage
sha512: linuxsha512value
releaseDate: '2026-12-13T00:00:00.000Z'
`;

// The exact shape the live mirror was serving.
const PENDING_WIN = `version: 1.6.0
path: PENDING-RELEASE.yaml
sha512: PENDING-RELEASE
releaseDate: '2026-09-17T00:00:00.000Z'
`;

const NO_SHA = `version: 1.6.0
files:
  - url: YOY-1.6.0.dmg
    size: 100
path: YOY-1.6.0.dmg
`;

/** Serve a map of "/manifest" -> body over real HTTP; unknown paths are 404. */
async function serve(map) {
  const server = http.createServer((req, res) => {
    const body = map[req.url];
    if (body === undefined) {
      res.writeHead(404, { "content-type": "text/plain" });
      res.end("not found");
      return;
    }
    res.writeHead(200, { "content-type": "text/yaml" });
    res.end(body);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}/updates`;
  return { base, close: () => new Promise((r) => server.close(r)) };
}

describe("classifyManifest", () => {
  it("a PENDING placeholder is a dead manifest, not a healthy 200", () => {
    const r = classifyManifest(200, PENDING_WIN);
    expect(r.status).toBe(STATUS.PENDING);
    expect(r.reason).toMatch(/PENDING/);
  });

  it('a 404 means "not published for this platform"', () => {
    expect(classifyManifest(404, "").status).toBe(STATUS.ABSENT);
  });

  it("a manifest without sha512 is rejected — the updater would refuse it", () => {
    expect(classifyManifest(200, NO_SHA).status).toBe(STATUS.INVALID);
  });

  it("a real manifest is usable", () => {
    expect(classifyManifest(200, VALID_WIN).status).toBe(STATUS.OK);
  });
});

describe("verify-china-mirror — platform completeness", () => {
  it("reports every platform manifest, not just the mac one", () => {
    expect(PLATFORM_MANIFESTS).toEqual(["latest-mac.yml", "latest.yml", "latest-linux.yml"]);
  });

  it("passes when every platform manifest is usable", async () => {
    const s = await serve({
      "/updates/latest-mac.yml": VALID_MAC,
      "/updates/latest.yml": VALID_WIN,
      "/updates/latest-linux.yml": VALID_LINUX,
    });
    try {
      const v = await verifyMirror({ baseUrl: s.base, configured: true });
      expect(v.results).toHaveLength(3);
      expect(v.published).toBe(3);
      expect(v.broken).toHaveLength(0);
      expect(v.ok).toBe(true);
    } finally {
      await s.close();
    }
  });

  it("REGRESSION: catches the live 2026-12-13 state — mac 404 + Windows PENDING", async () => {
    const s = await serve({ "/updates/latest.yml": PENDING_WIN });
    try {
      const v = await verifyMirror({ baseUrl: s.base, configured: true });
      const win = v.results.find((r) => r.manifest === "latest.yml");
      const mac = v.results.find((r) => r.manifest === "latest-mac.yml");
      expect(mac.status).toBe(STATUS.ABSENT);
      expect(win.status).toBe(STATUS.PENDING); // the defect the old check could not see
      expect(v.broken.map((b) => b.manifest)).toContain("latest.yml");
      expect(v.ok).toBe(false);
    } finally {
      await s.close();
    }
  });

  it("a mac-only publish still passes, but the missing platforms are visible", async () => {
    const s = await serve({ "/updates/latest-mac.yml": VALID_MAC });
    try {
      const v = await verifyMirror({ baseUrl: s.base, configured: true });
      expect(v.published).toBe(1);
      expect(v.results.filter((r) => r.status === STATUS.ABSENT).map((r) => r.manifest)).toEqual([
        "latest.yml",
        "latest-linux.yml",
      ]);
      expect(v.ok).toBe(true);
    } finally {
      await s.close();
    }
  });

  it("fails when the deploy is configured but nothing usable landed", async () => {
    const s = await serve({});
    try {
      const v = await verifyMirror({ baseUrl: s.base, configured: true });
      expect(v.published).toBe(0);
      expect(v.ok).toBe(false);
    } finally {
      await s.close();
    }
  });

  it("stays green when the deploy credential is unset, but still surfaces the dead manifest", async () => {
    const s = await serve({ "/updates/latest.yml": PENDING_WIN });
    try {
      const v = await verifyMirror({ baseUrl: s.base, configured: false });
      expect(v.ok).toBe(true); // a missing credential must never red the release
      expect(v.broken).toHaveLength(1);
      expect(v.broken[0].status).toBe(STATUS.PENDING);
    } finally {
      await s.close();
    }
  });
});
