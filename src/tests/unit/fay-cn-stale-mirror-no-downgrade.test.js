/**
 * CN stale-mirror no-downgrade lock (Fay, 2026-12-13 launch cycle).
 *
 * LAUNCH-DAY SCENARIO THIS PINS
 * -----------------------------
 * A Chinese install cannot reliably reach GitHub Releases or *.pages.dev behind
 * the GFW, so RegistryClient falls back to https://nindeai.cn/registry/ai-model-registry.json.
 * Live measurement 2026-12-13: that mirror serves version 5.9.3 / 35 providers /
 * 316 models, while the app bundles v5.9.18 / 38 providers / 378 models.
 *
 * So on launch day the MOST LIKELY China path is: primary unreachable, CN mirror
 * reachable but 62 models stale. In that exact situation the app must keep the
 * bundled registry. It must never adopt a feed that is OLDER than the shipped
 * registry, or Chinese users silently lose 69 models on launch day.
 *
 * WHY A SEPARATE GATE
 * -------------------
 * registry-chain-newest-wins.test.js covers feed-vs-feed ordering (fresher CN
 * beats stale primary, ties, both-stale-still-returns-a-feed). It never compares
 * the WINNING feed against the BUNDLED registry, which is the only comparison
 * that matters to a user who already has v5.9.18 installed.
 *
 * Note: _fetchRemote() legitimately RETURNS the stale payload — the refusal is
 * enforced one layer up in _ensureLoaded() by _bundledNewerThan(). So these gates
 * assert on the ADOPTED registry, not on the raw fetch. Asserting on the raw
 * fetch would fail on correct code.
 */
import { describe, it, expect } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { createRequire } from "module";
import { fileURLToPath } from "url";

const require_ = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const { RegistryClient } = require_(path.join(ROOT, "src/runtime/registry/RegistryClient.js"));
const BUNDLED = path.join(ROOT, "src/ai/ai-model-registry.json");

const bundledVersion = JSON.parse(fs.readFileSync(BUNDLED, "utf8")).version;

/** The exact shape nindeai.cn serves today: stale, but structurally valid. */
function feed(version, tag) {
  return JSON.stringify({
    _meta: { version, description: `feed ${tag}` },
    version: "v" + version,
    providers: { [tag]: { label: tag, models: { [`${tag}/model`]: { label: "m" } } } },
  });
}

function parseVer(v) {
  const m = String(v || "").match(/(\d+)\.(\d+)\.(\d+)/);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}
function isOlder(a, b) {
  const x = parseVer(a);
  const y = parseVer(b);
  if (!x || !y) return false;
  if (x[0] !== y[0]) return x[0] < y[0];
  if (x[1] !== y[1]) return x[1] < y[1];
  return x[2] < y[2];
}

/** primary throws (GFW / offline), cn returns whatever we hand it. */
function clientWith(feeds) {
  const client = new RegistryClient({
    cacheDir: path.join(os.tmpdir(), `yoy-cnstale-${process.pid}-${Math.random().toString(36).slice(2)}`),
  });
  client._fetchWithTimeout = async (url) => {
    const key = String(url).includes("nindeai") ? "cn" : "primary";
    const body = feeds[key];
    if (body === undefined || body === null) throw new Error("HTTP 503");
    return body;
  };
  // Force the weekly fetch path regardless of cached timestamps.
  client._shouldFetch = () => true;
  return client;
}

describe("a stale CN mirror must never downgrade the bundled registry", () => {
  it("G1 — bundled registry carries a parseable version (precondition)", () => {
    expect(bundledVersion, "bundled src/ai/ai-model-registry.json must carry a version").toBeTruthy();
    expect(parseVer(bundledVersion), `bundled version unparseable: ${bundledVersion}`).toBeTruthy();
  });

  it("G2 — GFW scenario: primary unreachable + stale CN mirror keeps the bundled registry", async () => {
    // 5.9.3 is what nindeai.cn actually serves (measured 2026-12-13).
    const client = clientWith({ primary: null, cn: feed("5.9.3", "cn") });
    await client._ensureLoaded();

    const adopted = String((await client.getVersion()) || "").replace(/^v/, "");
    expect(
      isOlder(adopted, bundledVersion),
      `Chinese users would be DOWNGRADED on launch day: adopted ${adopted} but the app bundles ` +
        `${bundledVersion}. A stale nindeai.cn mirror must never win over the shipped registry.`,
    ).toBe(false);
  }, 20000);

  it("G3 — anti-over-blocking: a CN mirror NEWER than bundled is still adopted", async () => {
    const [maj, min, pat] = parseVer(bundledVersion);
    const newer = `${maj}.${min}.${pat + 1}`;
    const client = clientWith({ primary: null, cn: feed(newer, "cn") });
    await client._ensureLoaded();

    const adopted = String((await client.getVersion()) || "").replace(/^v/, "");
    expect(
      adopted,
      `a genuinely newer CN mirror must still be adopted (got ${adopted}, expected ${newer}) — ` +
        "otherwise the no-downgrade guard has become an update blocker.",
    ).toBe(newer);
  }, 20000);
});
