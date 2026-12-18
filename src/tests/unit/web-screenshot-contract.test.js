// #984 parity — screenshot contract. Behavioural: exercise materializeScreenshot directly.
// The helpers are module-private; slice them out of web-tools.js without booting Electron.
import { describe, it, expect } from "vitest";
const path = require("path");
const fs = require("fs");
const os = require("os");

const SRC = path.join(process.cwd(), "src/tool-handlers/web-tools.js");

function loadHelpers() {
  const src = fs.readFileSync(SRC, "utf8");
  const start = src.indexOf("function resolveScreenshotPath");
  const end = src.indexOf("const socialReader = require(", start);
  expect(start).toBeGreaterThan(0);
  expect(end).toBeGreaterThan(start);
  const block = src.slice(start, end);
  const factory = new Function(
    "process",
    "require",
    block + "; return { resolveScreenshotPath, materializeScreenshot };",
  );
  return factory(process, require);
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "shot-contract-"));
const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex").toString("base64");

describe("web_screenshot contract (#984 parity)", () => {
  it("S1: asking for a path writes the file and reports where it went", () => {
    const { materializeScreenshot } = loadHelpers();
    const target = path.join(tmp, "nested", "shot.png");
    const out = materializeScreenshot({ ok: true, screenshot: PNG, mimeType: "image/png" }, { path: target });
    expect(out.ok).toBe(true);
    expect(out.saved).toBe(true);
    expect(out.path).toBe(target);
    expect(fs.existsSync(target)).toBe(true);
    expect(fs.statSync(target).size).toBe(Buffer.from(PNG, "base64").length);
    expect(out.screenshot).toBe(undefined);
  });

  it("S2: no path means inline behaviour is unchanged", () => {
    const { materializeScreenshot } = loadHelpers();
    const out = materializeScreenshot({ ok: true, screenshot: PNG }, {});
    expect(out.screenshot).toBe(PNG);
    expect(out.path).toBe(undefined);
  });

  it("S3: a lane that returns no image data is an honest failure, never a fake success", () => {
    const { materializeScreenshot } = loadHelpers();
    const out = materializeScreenshot({ ok: true, method: "cdp" }, { path: path.join(tmp, "none.png") });
    expect(out.ok).toBe(false);
    expect(out.error).toMatch(/no image data/);
    expect(fs.existsSync(path.join(tmp, "none.png"))).toBe(false);
  });

  it("S4: an unwritable destination fails loudly instead of claiming success", () => {
    const { materializeScreenshot } = loadHelpers();
    const bogus = path.join(tmp, "shot.png", "impossible.png");
    fs.writeFileSync(path.join(tmp, "shot.png"), "x");
    const out = materializeScreenshot({ ok: true, screenshot: PNG }, { path: bogus });
    expect(out.ok).toBe(false);
    expect(out.error).toMatch(/not saved/);
  });

  it("S5: an already-failed result is passed through untouched", () => {
    const { materializeScreenshot } = loadHelpers();
    const failed = { ok: false, error: "No page loaded" };
    expect(materializeScreenshot(failed, { path: path.join(tmp, "x.png") })).toEqual(failed);
  });

  it("S6: relative paths resolve under the data root, not the process cwd", () => {
    const { resolveScreenshotPath } = loadHelpers();
    const prev = process.env.YOY_DATA_ROOT;
    process.env.YOY_DATA_ROOT = path.join(tmp, "root");
    try {
      expect(resolveScreenshotPath("shots/a.png")).toBe(path.join(tmp, "root", "shots", "a.png"));
    } finally {
      if (prev === undefined) delete process.env.YOY_DATA_ROOT;
      else process.env.YOY_DATA_ROOT = prev;
    }
  });
});
