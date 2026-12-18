// a4-av-temp-file-cleanup.test.js — row 1627 "Also open": relay leaves a yoy_av_* temp copy per send.
// Behaviour test on the exported surface (applyAttachmentAv). Real fs, real os.tmpdir(),
// whisper stubbed to record the path it was handed, so the assertion is about the file on disk.
const path = require("path");
const os = require("os");
const fs = require("fs");
const { applyAttachmentAv } = require("../../chatroom/relay-attachment-av");

const att = { name: "clip.m4a", mimeType: "audio/m4a", url: "x" };
const msg = () => ({ text: "q", attachments: [att] });

async function run(whisperImpl) {
  const handed = [];
  let existedDuringCall = null;
  const proto = {
    _callWhisper: async (p) => {
      handed.push(p);
      existedDuringCall = fs.existsSync(p);
      return whisperImpl(p);
    },
  };
  applyAttachmentAv(proto, {
    logger: { debug() {}, warn() {}, error() {} },
    readAttBuffer: async () => Buffer.from("RIFF...."),
  });
  const out = await proto._preprocessAvAttachments(msg(), []);
  return { out, handed, existedDuringCall };
}

describe("A4 av temp file cleanup (yoy_av_*)", () => {
  test("audio: temp exists while whisper runs, is gone after, transcript still delivered", async () => {
    const { out, handed, existedDuringCall } = await run(async () => "Fixtur Audio Secret #7749");
    expect(handed.length).toBe(1);
    expect(path.basename(handed[0])).toMatch(/^yoy_av_/);
    expect(existedDuringCall).toBe(true); // not removed too early
    expect(fs.existsSync(handed[0])).toBe(false); // not leaked
    expect(out.text).toContain("Fixtur Audio Secret #7749");
  });

  test("audio: temp is removed even when whisper throws (failed file recorded, no throw)", async () => {
    const failed = [];
    let p = null;
    const proto = {
      _callWhisper: async (x) => {
        p = x;
        throw new Error("engine down");
      },
    };
    applyAttachmentAv(proto, { logger: { debug() {} }, readAttBuffer: async () => Buffer.from("RIFF") });
    await expect(proto._preprocessAvAttachments(msg(), failed)).resolves.toBeUndefined();
    expect(failed.length).toBe(1);
    expect(fs.existsSync(p)).toBe(false);
  });

  test("control: no av attachments means no temp file and no whisper call", async () => {
    const before = fs.readdirSync(os.tmpdir()).filter((f) => f.startsWith("yoy_av_")).length;
    const proto = {
      _callWhisper: async () => {
        throw new Error("must not be called");
      },
    };
    applyAttachmentAv(proto, { logger: { debug() {} }, readAttBuffer: async () => Buffer.from("x") });
    await proto._preprocessAvAttachments(
      { text: "q", attachments: [{ name: "a.pdf", mimeType: "application/pdf" }] },
      [],
    );
    const after = fs.readdirSync(os.tmpdir()).filter((f) => f.startsWith("yoy_av_")).length;
    expect(after).toBe(before);
  });
});
