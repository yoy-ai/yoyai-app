// p3-large-file-path-only.test.js — a big file must be attachable, or refused with a REASON.
//
// WHY (Boss report 2026-11-25): he dragged a 200MB+ file into a YOY chatroom and got
// "⚠️ Skipped <name> (empty or over 50MB)" — no way forward, no explanation. He was right to
// call it out: an AI that cannot take a real file cannot do real work.
//
// The 50MB ceiling was never a policy choice. readAsDataURL() base64s the ENTIRE file into
// renderer heap (~1.37x on disk), so a 200MB file needs ~270MB of heap plus an IPC copy before
// the first byte reaches the model — and no model context accepts 200MB of text anyway.
//
// The fix is not "raise the number". An Electron drop carries the real filesystem path, so a
// large non-image file is admitted WITHOUT reading a single byte: the main process indexes it
// from disk and the model reaches it by search. Only the unreadable case (no path, or an image
// that must be downscaled) is refused — and then the toast names the size and the next action.
//
// RED on parent 4180e08bb: any file >50MB is rejected by the single admission gate.

import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(__dirname, "..", "..", "..");
// [2026-12-10 re-anchor, Hugo — cap attachments at 30 per message, PR #5058 / A4 attach-count-cap-30]
// rich-card-dragdrop-family.js change in that PR: _ddAttachFile and its _ddTally owner now reserve a
// per-batch COUNT slot (reserveAttachmentSlot / releaseAttachmentSlot, tally.batch) before a byte is
// read, and a refused file hands its slot back. The byte admission this file pins (_DD_MAX_BYTES,
// the path-only route for a large file) is unchanged. No assertion changed here — re-anchored per
// the guard-drift union rule.
const SRC = fs.readFileSync(path.join(ROOT, "src/renderer/js/rich-card-dragdrop-family.js"), "utf8");

// Slice the admission owner: constants + _ddTally + _ddAttachFile, up to the drag-drop wiring.
const START = SRC.indexOf("const _DD_MAX_BYTES");
const END = SRC.indexOf("// -- Drag & Drop into chatroom --");
expect(START).toBeGreaterThan(-1);
expect(END).toBeGreaterThan(START);
const BLOCK = SRC.slice(START, END);

function harness({ path: filePath = null, onRead = null } = {}) {
  const state = { attachments: [], toasts: [], trails: [], reads: 0, normalized: 0 };
  class FakeFileReader {
    constructor() {
      state.reads++;
    }
    readAsDataURL() {
      if (onRead) onRead(this);
    }
  }
  const factory = new Function(
    "_ddTrail",
    "_ddSafeToast",
    "pendingAttachments",
    "showAttachmentPreview",
    "normalizeAttachmentForYOY",
    "preprocessImageClient",
    "window",
    "FileReader",
    "showToast",
    `${BLOCK}\nreturn { _ddAttachFile, _ddTally };`,
  );
  const api = factory(
    (site, code) => state.trails.push(site + ":" + code),
    (msg) => state.toasts.push(msg),
    state.attachments,
    () => {},
    async (att) => {
      state.normalized++;
      return { ...att, localPath: att.path || null };
    },
    async (u) => u,
    { YOY: { getFilePath: () => filePath } },
    FakeFileReader,
    (msg) => state.toasts.push(msg),
  );
  return { ...api, state };
}

const mb = (n) => n * 1024 * 1024;
const file = (name, size, type) => ({ name, size, type });

describe("large file admission (drag & drop)", () => {
  it("admits a 200MB non-image drop as PATH-ONLY — zero bytes read, zero base64", () => {
    const h = harness({ path: "/Users/andyliteco.com.au/big/jack-and-job.csv" });
    const ok = h._ddAttachFile(file("jack-and-job.csv", mb(203), "text/csv"), "drop", { settle: () => {} });

    expect(ok).toBe(true);
    expect(h.state.reads).toBe(0); // FileReader never constructed
    expect(h.state.normalized).toBe(0); // no mediaNormalize → no dataUri
    expect(h.state.attachments).toHaveLength(1);

    const att = h.state.attachments[0];
    expect(att.pathOnly).toBe(true);
    expect(att.url).toBeNull();
    expect(att.localPath).toBe("/Users/andyliteco.com.au/big/jack-and-job.csv");
    expect(att.size).toBe(mb(203));
    expect(att.name).toBe("jack-and-job.csv");
  });

  it("settles the tally as landed (no false 'skipped' bookkeeping)", () => {
    const h = harness({ path: "/tmp/x.bin" });
    const calls = [];
    h._ddAttachFile(file("x.bin", mb(80), ""), "drop", { settle: (ok) => calls.push(ok) });
    expect(calls).toEqual([true]);
  });

  it("refuses a >50MB drop with NO path — and says the size and what to do instead", () => {
    const h = harness({ path: null });
    const ok = h._ddAttachFile(file("huge.zip", mb(300), "application/zip"), "drop", {
      settle: () => {},
    });

    expect(ok).toBe(false);
    expect(h.state.attachments).toHaveLength(0);
    const msg = h.state.toasts.join(" | ");
    expect(msg).toContain("300MB"); // names the real size
    expect(msg).toContain("drag it in from Finder"); // names the next action
    expect(msg).not.toContain("over 50MB"); // the old dead-end wording is gone
  });

  it("still refuses a >50MB IMAGE with no path (nothing durable to downscale from)", () => {
    const h = harness({ path: null });
    const ok = h._ddAttachFile(file("huge.png", mb(70), "image/png"), "drop", {
      settle: () => {},
    });

    expect(ok).toBe(false);
    expect(h.state.toasts.join(" ")).toContain("drag it in from Finder");
  });

  it("admits a 4GB file with a path — there is no size ceiling on admission", () => {
    const h = harness({ path: "/Users/andyliteco.com.au/BIG/clip.mov" });
    const ok = h._ddAttachFile(file("clip.mov", 4096 * 1024 * 1024, "video/quicktime"), "drop", {
      settle: () => {},
    });
    expect(ok).toBe(true);
    expect(h.state.reads).toBe(0);
    expect(h.state.attachments).toHaveLength(1);
    expect(h.state.attachments[0].pathOnly).toBe(true);
    expect(h.state.attachments[0].localPath).toBe("/Users/andyliteco.com.au/BIG/clip.mov");
  });

  it("admits a >50MB IMAGE too, flagged for a vision-size derivative (no rejection)", () => {
    const h = harness({ path: "/tmp/huge.heic" });
    const ok = h._ddAttachFile(file("huge.heic", mb(70), "image/heic"), "drop", {
      settle: () => {},
    });

    expect(ok).toBe(true);
    expect(h.state.reads).toBe(0); // never base64'd in the renderer
    expect(h.state.attachments[0].pathOnly).toBe(true);
    expect(h.state.attachments[0].needsDerivative).toBe(true);
  });

  it("refuses only when there are no durable bytes at all (paste/upload), and says what to do", () => {
    const h = harness({ path: null });
    const ok = h._ddAttachFile(file("huge.zip", mb(300), "application/zip"), "drop", {
      settle: () => {},
    });

    expect(ok).toBe(false);
    expect(h.state.attachments).toHaveLength(0);
    const msg = h.state.toasts.join(" | ");
    expect(msg).toContain("300MB");
    expect(msg).toContain("drag it in from Finder");
    expect(msg).not.toContain("2GB"); // no arbitrary ceiling in the wording
    expect(msg).not.toContain("over 50MB");
  });

  it("empty file says 'file is empty' instead of blaming size", () => {
    const h = harness({ path: "/tmp/empty.txt" });
    const ok = h._ddAttachFile(file("empty.txt", 0, "text/plain"), "drop", { settle: () => {} });
    expect(ok).toBe(false);
    expect(h.state.toasts.join(" ")).toContain("file is empty");
  });

  it("keeps the normal path intact: a 5MB drop still reads through FileReader", async () => {
    const h = harness({
      path: "/tmp/small.pdf",
      onRead: (r) => {
        r.onload?.({ target: { result: "data:application/pdf;base64,AAA" } });
      },
    });
    const ok = h._ddAttachFile(file("small.pdf", mb(5), "application/pdf"), "drop", {
      settle: () => {},
    });

    expect(ok).toBe(true);
    expect(h.state.reads).toBe(1); // unchanged path
    await new Promise((r) => setTimeout(r, 0)); // onload is async — let it settle
    expect(h.state.attachments).toHaveLength(1);
    expect(h.state.attachments[0].pathOnly).toBeUndefined();
  });
});
