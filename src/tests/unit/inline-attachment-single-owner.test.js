// chat:inline-attachment-lost-next-turn — CONSOLIDATION of #4575 / #4573 / #4570.
//
// WHY THIS FILE EXISTS
// ────────────────────
// Three open PRs fixed "the same thing" three different ways, and #4575 had already created a
// SECOND spill module (relay-inline-attachment-store.js). Two owners for one job is how the
// half-fixes fight each other. This test pins the consolidation:
//
//   ONE FILE:  src/chatroom/inline-attachment-spill.js
//   ONE CALLER: src/chatroom/relay-pm-history.js _pmHistoryIntake
//
// MEASURED BEFORE CHANGING ANYTHING (origin/main @772fcd445, probe on the shipped code):
//   • a 5KB inline data: URI .txt is NOT lost — it survives the follow-up turn because
//     history keeps the data: URI itself and buildRehydratedAttachmentsForFollowUp() reads
//     `transport.url`. The three PRs assumed this case was broken; it is not.
//   • the case that WAS broken is inline-only >512KB (no localPath, no fileUrl): the
//     2026-09-12 bomb guard rewrote url to null and the bytes became unreachable. #4574
//     fixed that by spilling to a durable pointer.
//   • nothing refused a PATHOLOGICAL inline blob: the guard's threshold only decided what
//     stays inline; a 30MB data: URI would still be decoded into memory.
//
// So the shipped policy stays (small stays inline for vision, oversized spills), the ONE
// owner grows the two things that were genuinely missing — an any-size persist path with no
// second module, and a decode cap that refuses bombs — and every assertion below is on a
// returned value or on real bytes read back from disk. Nothing depends on a model's output.

const fs = require("fs");
const os = require("os");
const path = require("path");

const {
  spillInlineAttachment,
  spillInlineAttachments,
  DEFAULT_MAX_INLINE_BYTES,
  DEFAULT_MAX_SPILL_BYTES,
} = require("../../chatroom/inline-attachment-spill.js");
const { applyPmHistoryMethods } = require("../../chatroom/relay-pm-history.js");
const { buildRehydratedAttachmentsForFollowUp } = require("../../chatroom/relay-followup-assets.js");

/** Real-filesystem deps: real mkdir, real write. The shipped code path, not a stub. */
function makeRealDeps(assetsDir, overrides = {}) {
  return {
    assetsDir,
    maxInlineBytes: DEFAULT_MAX_INLINE_BYTES,
    mkdirp: (p) => fs.mkdirSync(p, { recursive: true }),
    joinPath: path.join,
    writeBinary: (p, buf) => {
      fs.writeFileSync(p, buf);
      return { ok: true, path: p };
    },
    ...overrides,
  };
}

function makeTempDir(tag) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `yoy-inline-${tag}-`));
}

function makeRelay(deps) {
  const proto = {};
  applyPmHistoryMethods(proto);
  const relay = Object.create(proto);
  relay._activeTopicId = "home";
  relay._inlineSpillDeps = deps;
  relay.saved = [];
  relay.topicManager = {
    saveTopicHistory: (topicId, historyRef) => relay.saved.push({ topicId, count: historyRef.length }),
  };
  return relay;
}

function driveIntake(relay, attachments, text = "look at this") {
  const historyRef = [];
  const ctx = {
    channelName: "desktop",
    messageData: { text, attachments },
    _requestHistoryRef: historyRef,
    _requestTopicId: "home",
    _semanticContextHint: null,
  };
  relay._pmHistoryIntake(ctx);
  return historyRef[0];
}

function toAssetHandle(persisted) {
  return {
    assetId: persisted.assetId || "inline-1",
    assetType: "document",
    name: persisted.name,
    mimeType: persisted.mimeType,
    routeMode: "extract",
    extractedTextReady: true,
    transport: {
      url: persisted.url || null,
      fileUrl: persisted.fileUrl || null,
      localPath: persisted.localPath || null,
    },
  };
}

/**
 * Bytes the follow-up turn can actually reach: the on-disk pointer when the owner spilled,
 * otherwise the data: URI the history entry still carries. This is the whole contract —
 * a reference the next turn can open.
 */
function reachableBytes(attachment) {
  const p = attachment.localPath || attachment.path;
  if (p) {
    try {
      return fs.readFileSync(p);
    } catch (_e) {
      return null;
    }
  }
  const u = String(attachment.url || "");
  if (u.startsWith("data:")) {
    const commaAt = u.indexOf(",");
    if (commaAt === -1) return null;
    return Buffer.from(u.slice(commaAt + 1), "base64");
  }
  return null;
}

const SMALL_TEXT = "GRACE-SMALL-INLINE-MARKER-5KB\n" + "small-inline-body\n".repeat(250);
const BIG_TEXT = "GRACE-BIG-INLINE-MARKER-600KB\n" + "big-inline-body\n".repeat(40000);

function dataUri(mime, text) {
  return `data:${mime};base64,${Buffer.from(text, "utf8").toString("base64")}`;
}

describe("chat:inline-attachment-lost-next-turn — ONE owner, both sizes", () => {
  test("(a) small 5KB inline .txt -> next turn's rehydrated attachment carries the REAL bytes", () => {
    const dir = makeTempDir("small");
    const relay = makeRelay(makeRealDeps(dir));
    const original = Buffer.from(SMALL_TEXT, "utf8");
    expect(original.length).toBeLessThan(DEFAULT_MAX_INLINE_BYTES);

    const entry = driveIntake(relay, [
      { name: "notes.txt", mimeType: "text/plain", type: "file", url: dataUri("text/plain", SMALL_TEXT) },
    ]);
    const persisted = entry._attachments[0];

    const rehydrated = buildRehydratedAttachmentsForFollowUp("summarise that file for me please", [
      toAssetHandle(persisted),
    ]);
    expect(rehydrated).toHaveLength(1);
    expect(rehydrated[0].name).toBe("notes.txt");

    const bytes = reachableBytes(rehydrated[0]);
    expect(bytes).not.toBeNull();
    expect(bytes.equals(original)).toBe(true);
    expect(bytes.toString("utf8").includes("GRACE-SMALL-INLINE-MARKER-5KB")).toBe(true);

    fs.rmSync(dir, { recursive: true, force: true });
  });

  test("(a2) the SAME owner persists an under-threshold inline when persistAnySize is asked for", () => {
    const dir = makeTempDir("anysize");
    const deps = makeRealDeps(dir, { persistAnySize: true });
    const original = Buffer.from(SMALL_TEXT, "utf8");

    const out = spillInlineAttachment(
      { name: "notes.txt", mimeType: "text/plain", type: "file", url: dataUri("text/plain", SMALL_TEXT) },
      deps,
    );

    // ONE function, no second module: a real durable pointer for a small blob too.
    expect(typeof out.localPath).toBe("string");
    expect(out.url).toBe(out.localPath);
    expect(out._inlinePersisted).toBe(true);
    expect(String(out.url).startsWith("data:")).toBe(false);

    const onDisk = fs.readFileSync(out.localPath);
    expect(onDisk.equals(original)).toBe(true);

    // Still rehydratable through the real reader.
    const rehydrated = buildRehydratedAttachmentsForFollowUp("summarise that file for me please", [toAssetHandle(out)]);
    expect(rehydrated).toHaveLength(1);
    expect(reachableBytes(rehydrated[0]).equals(original)).toBe(true);

    fs.rmSync(dir, { recursive: true, force: true });
  });

  test("(b) >512KB inline still spills: bounded history, every byte on disk", () => {
    const dir = makeTempDir("big");
    const relay = makeRelay(makeRealDeps(dir));
    const original = Buffer.from(BIG_TEXT, "utf8");
    const uri = dataUri("text/plain", BIG_TEXT);
    expect(uri.length).toBeGreaterThan(DEFAULT_MAX_INLINE_BYTES);

    const entry = driveIntake(relay, [{ name: "big.txt", mimeType: "text/plain", type: "file", url: uri }]);
    const persisted = entry._attachments[0];

    // 2026-09-12 ATTACHMENT-BOMB GUARD still holds: no base64 payload reaches history.
    expect(typeof persisted.url === "string" ? persisted.url.startsWith("data:") : false).toBe(false);
    expect(persisted.url).toBe(persisted.localPath);
    expect(JSON.stringify(entry).length).toBeLessThan(uri.length);

    const onDisk = fs.readFileSync(persisted.localPath);
    expect(onDisk.length).toBe(original.length);
    expect(onDisk.equals(original)).toBe(true);

    const rehydrated = buildRehydratedAttachmentsForFollowUp("summarise that file for me please", [
      toAssetHandle(persisted),
    ]);
    expect(rehydrated).toHaveLength(1);
    expect(reachableBytes(rehydrated[0]).equals(original)).toBe(true);

    fs.rmSync(dir, { recursive: true, force: true });
  });

  test("(b2) pathological blob beyond the spill cap is REFUSED, never decoded, never thrown", () => {
    const dir = makeTempDir("bomb");
    // Exercise the cap branch with a low cap instead of allocating 30MB.
    const deps = makeRealDeps(dir, { maxSpillBytes: 1024, persistAnySize: true });
    const attachment = {
      name: "bomb.txt",
      mimeType: "text/plain",
      type: "file",
      url: dataUri("text/plain", "x".repeat(4096)),
    };

    let out;
    expect(() => {
      out = spillInlineAttachment(attachment, deps);
    }).not.toThrow();

    // Fail-safe shape: no pointer invented, payload not kept, refusal flagged.
    expect(out.url).toBe(null);
    expect(out._inlineSpillRefused).toBe(true);
    expect(out._inlineSpillRefusedBytes).toBeGreaterThan(1024);
    expect(fs.existsSync(deps.assetsDir) ? fs.readdirSync(deps.assetsDir).length : 0).toBe(0);

    fs.rmSync(dir, { recursive: true, force: true });
  });

  test("(c) the durable pointer survives a simulated restart (re-read through the reader)", () => {
    const dir = makeTempDir("restart");
    const relay = makeRelay(makeRealDeps(dir));
    const original = Buffer.from(BIG_TEXT, "utf8");

    const entry = driveIntake(relay, [
      { name: "big.txt", mimeType: "text/plain", type: "file", url: dataUri("text/plain", BIG_TEXT) },
    ]);

    // Simulated restart: history.json is text on disk. Nothing else survives in memory.
    const persistedJson = JSON.parse(JSON.stringify(entry));

    // Fresh process: drop the reader's module cache, require it again.
    delete require.cache[require.resolve("../../chatroom/relay-followup-assets.js")];
    const fresh = require("../../chatroom/relay-followup-assets.js");

    const rehydrated = fresh.buildRehydratedAttachmentsForFollowUp("read that file again please", [
      toAssetHandle(persistedJson._attachments[0]),
    ]);
    expect(rehydrated).toHaveLength(1);

    const bytes = reachableBytes(rehydrated[0]);
    expect(bytes).not.toBeNull();
    expect(bytes.equals(original)).toBe(true);

    fs.rmSync(dir, { recursive: true, force: true });
  });

  test("zero change: an attachment that already has localPath/fileUrl is untouched", () => {
    const dir = makeTempDir("existing");
    const deps = makeRealDeps(dir);
    const out = spillInlineAttachment(
      {
        name: "already.png",
        mimeType: "image/png",
        url: "data:image/png;base64," + "A".repeat(1024),
        localPath: "/already/on/disk.png",
      },
      deps,
    );
    expect(out.localPath).toBe("/already/on/disk.png");
    expect(fs.existsSync(deps.assetsDir) ? fs.readdirSync(deps.assetsDir).length : 0).toBe(0);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test("list contract: non-array -> [], and an unspilled list is returned as-is", () => {
    const dir = makeTempDir("noop");
    expect(spillInlineAttachments(null, makeRealDeps(dir))).toEqual([]);
    const small = { name: "t.png", mimeType: "image/png", url: "data:image/png;base64,AAAA" };
    expect(spillInlineAttachments([small], makeRealDeps(dir))[0]).toBe(small);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test("cap constant is exported and sane (25MB, above the 512KB inline threshold)", () => {
    expect(DEFAULT_MAX_SPILL_BYTES).toBe(25 * 1024 * 1024);
    expect(DEFAULT_MAX_SPILL_BYTES).toBeGreaterThan(DEFAULT_MAX_INLINE_BYTES);
  });
});
