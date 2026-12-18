/**
 * The remote feed chain must pick the NEWEST reachable registry — not the first
 * one that happens to answer.
 *
 * INCIDENT (2026-12-13): `_fetchRemote()` looped the chain
 * [REGISTRY_SOURCE_URL, REGISTRY_CHINA_MIRROR_URL] and returned on the first
 * payload carrying a `providers` field, with no version comparison. So a
 * reachable-but-STALE primary feed won over a fresher CN mirror. Downstream,
 * `_ensureLoaded()` then compared that stale payload against the bundled
 * registry, correctly refused the downgrade — and called
 * `_updateFetchTimestamp()`, which suppresses the next fetch for a full week.
 * Net effect: one stale primary feed froze remote registry updates for 7 days
 * while the fresh feed sat one URL away in the same chain.
 *
 * This is the same doctrine already enforced everywhere else in this file:
 * "newest version wins" for bundled sources (deep-audit-registry-source-newest)
 * and for cache writes (deep-audit-registry-cache-no-downgrade). The chain was
 * the one place that still decided by ORDER.
 *
 * The network is stubbed at `_fetchWithTimeout`, so these assertions exercise
 * the real selection logic, not a regex over the source text.
 */
import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";

const require_ = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const { RegistryClient } = require_(path.join(ROOT, "src/runtime/registry/RegistryClient.js"));

/** A minimal registry feed shaped like the real published one (has `providers`). */
function feed(version, tag) {
  return JSON.stringify({
    _meta: { version, description: `test feed ${tag}` },
    version: "v" + version,
    providers: { [tag]: { label: tag, models: [`${tag}/model`] } },
  });
}

const stale = (tag) => feed("5.9.6", tag);
const fresh = (tag) => feed("5.10.0", tag);

function versionOf(raw) {
  // _fetchRemote hands back a PARSED feed (buildFromSource reads .providers off it),
  // so the helper must accept both shapes — otherwise the helper fails on a correct
  // return value and the RED looks like the ordering bug when it is only the type.
  const j = typeof raw === "string" ? JSON.parse(raw) : raw;
  if (!j || typeof j !== "object") throw new Error(`feed is not an object: ${typeof raw}`);
  return (j._meta && j._meta.version) || j.version || null;
}

/**
 * @param {{primary?: string|null, cn?: string|null}} feeds
 *   null/undefined => that URL throws (unreachable / non-200).
 */
function clientWith(feeds) {
  const client = new RegistryClient({ cacheDir: path.join(os.tmpdir(), `yoy-regchain-${process.pid}`) });
  client._fetchWithTimeout = async (url) => {
    const key = String(url).includes("nindeai") ? "cn" : "primary";
    const body = feeds[key];
    if (body === undefined || body === null) throw new Error("HTTP 503");
    return body;
  };
  return client;
}

describe("registry remote chain: newest reachable feed wins", () => {
  it("a fresher CN mirror beats a reachable-but-stale primary (the 7-day freeze)", async () => {
    const client = clientWith({ primary: stale("primary"), cn: fresh("cn") });
    const raw = await client._fetchRemote();
    expect(raw, "chain returned nothing").toBeTruthy();
    expect(versionOf(raw)).toBe("5.10.0");
  }, 15000);

  it("primary still wins when it is the newest (no regression)", async () => {
    const client = clientWith({ primary: feed("5.10.2", "primary"), cn: feed("5.10.0", "cn") });
    const raw = await client._fetchRemote();
    expect(versionOf(raw)).toBe("5.10.2");
  }, 15000);

  it("a tie keeps the earlier (primary) feed — deterministic, no needless churn", async () => {
    const client = clientWith({ primary: feed("5.10.0", "primary"), cn: feed("5.10.0", "cn") });
    const raw = await client._fetchRemote();
    expect(versionOf(raw)).toBe("5.10.0");
    const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
    expect(parsed.providers, "tie must not switch source").toHaveProperty("primary");
  }, 15000);

  it("both older than each other? still returns a feed, never null", async () => {
    const client = clientWith({ primary: feed("5.9.6", "primary"), cn: feed("5.9.7", "cn") });
    const raw = await client._fetchRemote();
    expect(versionOf(raw)).toBe("5.9.7");
  }, 15000);

  it("a payload without `providers` is still skipped, and a valid sibling is used", async () => {
    const client = clientWith({
      primary: JSON.stringify({ _meta: { version: "5.99.0" }, models: [] }),
      cn: fresh("cn"),
    });
    const raw = await client._fetchRemote();
    expect(raw).toBeTruthy();
    expect(versionOf(raw)).toBe("5.10.0");
  }, 15000);

  it("no reachable feed returns null (caller falls back to cache/bundled)", async () => {
    const client = clientWith({ primary: null, cn: null });
    expect(await client._fetchRemote()).toBeNull();
  }, 15000);
});
