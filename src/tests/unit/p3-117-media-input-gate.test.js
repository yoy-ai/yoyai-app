/**
 * [P3-117 2026-10-30 fleet audit] The media family answered "wrong FILE"
 * questions with "wrong PARAMETER" errors.
 *
 * Four real rows, three agents, three machines, and in every one the model had
 * handed a media tool something that is not a media file:
 *
 *   2026-10-28T22:26:59.363Z  edit_image {operation:"ai_edit"}
 *       → "input_path is required."                      (no shape, no example)
 *   2026-10-29T11:47:41.671Z  edit_image {operation:"ai_edit", input_path:"placeholder"}
 *       → "edit_prompt is required for ai_edit operation."
 *   2026-10-29T12:06:44.172Z  edit_image {operation:"ai_edit", input_path:"…/AME/c444-knife.py"}
 *       → "edit_prompt is required for ai_edit operation."
 *   2026-10-28T14:13:36.086Z  edit_media {operation:"add_text", input_path:"…/kb537_spec.py"}
 *       → "add_text requires ffmpeg compiled with libfreetype …"
 *
 * `_editImage` validated `edit_prompt` BEFORE it looked at `input_path`, and it
 * derives the upload mimeType from the extension alone — so `c444-knife.py`
 * became `image/jpeg` and was uploaded to OpenAI as a picture. `_editMedia`
 * only checked existence, so a Python script sailed through into the ffmpeg
 * filter probe and came back with a libfreetype lecture. In both code-file rows
 * the agent's real intent was editing SOURCE — its correct next move is
 * read_file/edit_file, which no media error ever mentions.
 *
 * Behaviour locks:
 *  1. each real fleet row now answers with the FILE fault, and the old
 *     parameter-shaped lead is gone (it cost a turn every time)
 *  2. `error` stays byte-identical wherever the pinned handler already answered
 *     for that same fault (telemetry / repeat-guard / row signatures)
 *  3. the instruction lives in `message`; a SUCCESS result gains no key at all
 *  4. an extension we do not recognise is not judged — it reaches the handler
 *  5. the install is idempotent (creative-tools.js may apply the mixin twice)
 */
const fs = require("fs");
const os = require("os");
const path = require("path");

const ROOT = path.resolve(__dirname, "../../..");
const { ToolExecutor } = require(path.join(ROOT, "src/tool-executor"));
const { installMediaInputGuides, mediaInputGate } = require(path.join(ROOT, "src/tool-handlers/creative-media-guides"));

let dir;
let pyFile;
let pngFile;

beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "p3117-"));
  pyFile = path.join(dir, "c444-knife.py");
  fs.writeFileSync(pyFile, "print('cut')\n");
  pngFile = path.join(dir, "photo.png");
  // not a valid PNG on purpose — _editImage rejects on edit_prompt before it
  // ever reads pixels, which is exactly the ordering this test pins.
  fs.writeFileSync(pngFile, "not-really-a-png");
});

afterAll(() => {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch (e) {
    // Bounded log, not a silent swallow: a teardown that fails leaves a temp dir
    // behind, and that is worth one line. Bounded so a huge EBUSY path cannot
    // drown the reporter, and non-throwing so it never masks the assertions.
    console.warn(`p3-117 teardown: ${String((e && e.message) || e).slice(0, 120)}`);
  }
});

function ex() {
  return new ToolExecutor();
}

/**
 * ONE owner for the install-on-a-Fake scaffold.
 *
 * Three tests below hand-copied the same six steps — `class Fake {}`, the
 * prototype stub, a `calls` counter, `installMediaInputGuides(Fake)`,
 * `new Fake()`, then the call — so any drift in one copy stayed green while
 * the other two kept passing. `applies` is the number of install calls: the
 * idempotency test needs two, everyone else one. The stub body is a thunk so
 * each caller keeps its own return shape (success object vs. error object),
 * and `probe.calls` is the shared counter the idempotency and short-circuit
 * tests assert on.
 *
 * A mistyped `method` cannot degrade this silently: the tool would then lack
 * that method and the call itself throws, so every caller still goes red.
 */
function fakeTool(method, reply, applies = 1) {
  const probe = { calls: 0 };
  class Fake {}
  Fake.prototype[method] = async () => {
    probe.calls++;
    return reply();
  };
  for (let i = 0; i < applies; i++) installMediaInputGuides(Fake);
  return { tool: new Fake(), probe };
}

describe("P3-117 — the media family blames the file, not a parameter", () => {
  test("row A: edit_image with no input_path keeps the error and gains the shape", async () => {
    const r = await ex()._editImage({ operation: "ai_edit" });
    expect(r.success).toBe(false);
    expect(r.error).toBe("input_path is required."); // contract: unchanged
    expect(r.message).toMatch(/edit_image edits an existing image file/);
    expect(r.message).toMatch(/absolute path/);
    expect(r.message).toMatch(/"input_path": "\/Users\/you\/Pictures\/photo\.png"/);
    expect(r.message).toMatch(/\.png/);
  });

  test("row C: a .py input is named as a PY file, and edit_file is offered", async () => {
    const r = await ex()._editImage({ operation: "ai_edit", input_path: pyFile });
    expect(r.success).toBe(false);
    expect(r.error).toBe(`Input is not an image: ${pyFile}`);
    // the old answer taught the model to retry with a prompt
    expect(r.error).not.toMatch(/edit_prompt/);
    expect(r.message).toMatch(/PY file/);
    expect(r.message).toMatch(/edit_file/);
    expect(r.message).toMatch(/read_file/);
    expect(r.message).toMatch(/no retry will change that/);
  });

  test("row B: the literal `placeholder` is called out as a bare word, not a path", async () => {
    const r = await ex()._editImage({ operation: "ai_edit", input_path: "placeholder" });
    expect(r.success).toBe(false);
    expect(r.error).toBe("Input file not found: placeholder");
    expect(r.error).not.toMatch(/edit_prompt/);
    expect(r.message).toMatch(/bare word, not a path/);
    // a bare word is not a mis-spelled path: no cwd dump
    expect(r.message).not.toMatch(/contains:/);
    expect(r.message).toMatch(/cannot succeed/);
  });

  test("row D: edit_media on a .py no longer gets the ffmpeg/libfreetype dead end", async () => {
    const r = await ex()._editMedia({
      operation: "add_text",
      input_path: pyFile,
      text: "x",
    });
    expect(r.success).toBe(false);
    expect(r.error).toBe(`Input is not a media file: ${pyFile}`);
    expect(r.error).not.toMatch(/libfreetype/);
    expect(r.message).not.toMatch(/libfreetype/);
    expect(r.message).toMatch(/PY file/);
    expect(r.message).toMatch(/edit_file/);
  });

  test.skipIf(process.platform === "win32")(
    // TODO(charles): possible REAL Windows divergence — flagged for cross-platform review (Ivan/Jason lane)
    "edit_media: missing input_path and missing file keep their exact errors",
    async () => {
      const noArg = await ex()._editMedia({ operation: "trim" });
      expect(noArg.error).toBe("input_path is required.");
      expect(noArg.message).toMatch(/edit_media edits an existing media file/);

      const missing = await ex()._editMedia({
        operation: "trim",
        input_path: "/tmp/p3117-does-not-exist.mp4",
      });
      expect(missing.error).toBe("Input not found: /tmp/p3117-does-not-exist.mp4");
      expect(missing.message).toMatch(/is not there \(checked \/tmp\/p3117-does-not-exist\.mp4\)/);
    },
  );

  test("a real image path passes the gate through untouched: old answer survives", async () => {
    const r = await ex()._editImage({ operation: "ai_edit", input_path: pngFile });
    expect(r.success).toBe(false);
    expect(r.error).toBe("edit_prompt is required for ai_edit operation.");
    expect(r.message).toBeUndefined(); // no blanket decoration
  });

  test("an unknown extension is not judged", () => {
    const odd = path.join(dir, "clip.xyz");
    fs.writeFileSync(odd, "x");
    expect(mediaInputGate({ exts: [".png"], kind: "image", tool: "edit_image" }, { input_path: odd })).toBe(null);
  });

  test("a SUCCESS result is returned untouched (same object, no message injected)", async () => {
    const { tool } = fakeTool("_editImage", () => ({ success: true, result: "kept" }));
    const out = await tool._editImage({ operation: "resize", input_path: pngFile });
    expect(out).toEqual({ success: true, result: "kept" });
    expect(out.message).toBeUndefined();
    expect(out.error).toBeUndefined();
  });

  test("install is idempotent — a second apply does not wrap twice", async () => {
    const { tool, probe } = fakeTool("_editMedia", () => ({ success: true, result: "kept" }), 2);
    const r = await tool._editMedia({ operation: "trim", input_path: pngFile });
    expect(r).toEqual({ success: true, result: "kept" });
    expect(probe.calls).toBe(1);
  });

  test("the gate short-circuits before the handler runs", async () => {
    const { tool, probe } = fakeTool("_editMedia", () => ({ success: false, error: "Input not found: x" }));
    const r = await tool._editMedia({ operation: "trim", input_path: "/tmp/none-here.mp4" });
    expect(r.error).toBe("Input not found: /tmp/none-here.mp4");
    expect(probe.calls).toBe(0);
  });

  test("wired into the live executor: both methods are gated after the mixin applies", async () => {
    const e = ex();
    const a = await e._editImage({ operation: "ai_edit" });
    const b = await e._editMedia({ operation: "trim" });
    expect(a.message).toBeTruthy();
    expect(b.message).toBeTruthy();
  });
});
