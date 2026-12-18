// chat:inline-attachment-lost-next-turn — RED-first.
//
// DEFECT (current origin/main): relay-pm-history.js _pmHistoryIntake strips any inline
// data: URI >512KB by rewriting `url` to `a.localPath || a.fileUrl || null`. For an
// INLINE-ONLY attachment (desktop paste / Telegram inline upload — no localPath, no
// fileUrl) that makes url === null, so the history entry keeps a name and a mimeType but
// no reachable bytes. On the FOLLOW-UP turn buildRehydratedAttachmentsForFollowUp() gates
// on `transport.localPath || transport.fileUrl || transport.url`, sees nothing, and
// returns []. The attachment silently disappears on turn 2.
//
// The strip is correct in INTENT (a 15MB base64 blob bloated a topic file to 15MB and
// burned an ONNX embedder for 46h). It is wrong in MECHANISM: it drops the pointer along
// with the payload. The fix must keep history.json small AND keep one durable reference.
//
// This test drives _pmHistoryIntake directly with a fake spill sink (no real FS), then
// feeds the resulting history entry into the REAL follow-up rehydration owner.

const path = require("path");
const { applyPmHistoryMethods } = require("../../chatroom/relay-pm-history.js");
const { buildRehydratedAttachmentsForFollowUp } = require("../../chatroom/relay-followup-assets.js");

/** Build a fake spill sink: records every write, never touches disk. */
function makeFakeSink() {
  const files = new Map();
  return {
    files,
    deps: {
      assetsDir: "/fake/yoy-assets",
      maxInlineBytes: 512 * 1024,
      mkdirp: () => {},
      joinPath: path.posix.join,
      writeBinary: (p, buf) => {
        files.set(p, buf);
        return { ok: true, path: p };
      },
    },
  };
}

/** Build a relay-shaped object with the intake mixin applied. */
function makeRelay(sink) {
  const proto = {};
  applyPmHistoryMethods(proto);
  const relay = Object.create(proto);
  relay._activeTopicId = "home";
  relay._inlineSpillDeps = sink.deps; // the seam under test
  relay.saved = [];
  relay.topicManager = {
    saveTopicHistory: (topicId, historyRef) => {
      relay.saved.push({ topicId, count: historyRef.length });
    },
  };
  return relay;
}

/** A 600KB inline-only attachment: base64 data URI, no localPath, no fileUrl. */
function makeInlineOnlyAttachment() {
  const payload = Buffer.alloc(600 * 1024, 0x41); // 600KB of 'A'
  return {
    name: "huge-paste.png",
    mimeType: "image/png",
    type: "image",
    url: `data:image/png;base64,${payload.toString("base64")}`,
  };
}

/** Drive the intake exactly the way relay.js does, return the pushed history entry. */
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
  return { entry: historyRef[0], historyRef, ctx };
}

/** Project a persisted history attachment into the asset-handle shape the follow-up owner reads. */
function toAssetHandle(persistedAttachment) {
  return {
    assetId: persistedAttachment.assetId || "inline-1",
    assetType: "document",
    name: persistedAttachment.name,
    mimeType: persistedAttachment.mimeType,
    routeMode: "extract",
    extractedTextReady: true,
    transport: {
      url: persistedAttachment.url || null,
      fileUrl: persistedAttachment.fileUrl || null,
      localPath: persistedAttachment.localPath || null,
    },
  };
}

describe("chat:inline-attachment-lost-next-turn", () => {
  test("inline-only >512KB attachment keeps ONE durable reference (no data: URI, no null url)", () => {
    const sink = makeFakeSink();
    const relay = makeRelay(sink);
    const { entry } = driveIntake(relay, [makeInlineOnlyAttachment()]);

    expect(entry._attachments).toHaveLength(1);
    const persisted = entry._attachments[0];

    // 1. no inline payload leaks into history
    expect(typeof persisted.url === "string" ? persisted.url.startsWith("data:") : false).toBe(false);

    // 2. THE DEFECT: an inline-only attachment must not end up with nothing at all.
    const durableRef = persisted.localPath || persisted.fileUrl || persisted.url;
    expect(durableRef).toBeTruthy();
    expect(typeof durableRef).toBe("string");

    // 3. the sink actually received the bytes (payload preserved, not discarded)
    expect(sink.files.size).toBe(1);
    const written = [...sink.files.values()][0];
    expect(written.length).toBe(600 * 1024);
  });

  test("history.json does not bloat: persisted entry is small next to the 800KB source URI", () => {
    const sink = makeFakeSink();
    const relay = makeRelay(sink);
    const attachment = makeInlineOnlyAttachment();
    const sourceBytes = attachment.url.length;

    const { entry } = driveIntake(relay, [attachment]);
    const persistedBytes = JSON.stringify(entry).length;

    expect(persistedBytes).toBeLessThan(8 * 1024); // bounded metadata, not base64
    expect(persistedBytes).toBeLessThan(sourceBytes / 50);
  });

  test("FOLLOW-UP TURN: the attachment still rehydrates (this is the user-visible loss)", () => {
    const sink = makeFakeSink();
    const relay = makeRelay(sink);
    const { entry } = driveIntake(relay, [makeInlineOnlyAttachment()]);

    const rehydrated = buildRehydratedAttachmentsForFollowUp("summarise that file for me please", [
      toAssetHandle(entry._attachments[0]),
    ]);

    expect(rehydrated).toHaveLength(1);
    expect(rehydrated[0].localPath || rehydrated[0].fileUrl || rehydrated[0].url).toBeTruthy();
    expect(rehydrated[0].name).toBe("huge-paste.png");
  });

  test("zero change: an attachment that ALREADY has a localPath is untouched by the spill", () => {
    const sink = makeFakeSink();
    const relay = makeRelay(sink);
    const payload = Buffer.alloc(600 * 1024, 0x42);
    const attachment = {
      name: "already-on-disk.pdf",
      mimeType: "application/pdf",
      type: "file",
      localPath: "/real/path/already-on-disk.pdf",
      url: `data:application/pdf;base64,${payload.toString("base64")}`,
    };

    const { entry } = driveIntake(relay, [attachment]);
    const persisted = entry._attachments[0];

    expect(persisted.localPath).toBe("/real/path/already-on-disk.pdf");
    expect(persisted.url).toBe("/real/path/already-on-disk.pdf");
    expect(sink.files.size).toBe(0); // no redundant spill
  });

  test("zero change: small inline blob (<512KB) is still kept inline for vision follow-ups", () => {
    const sink = makeFakeSink();
    const relay = makeRelay(sink);
    const small = {
      name: "thumb.png",
      mimeType: "image/png",
      type: "image",
      url: `data:image/png;base64,${Buffer.alloc(64 * 1024, 0x43).toString("base64")}`,
    };

    const { entry } = driveIntake(relay, [small]);
    expect(entry._attachments[0].url.startsWith("data:")).toBe(true);
    expect(sink.files.size).toBe(0);
  });
});
