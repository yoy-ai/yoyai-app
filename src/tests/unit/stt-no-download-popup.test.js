import { describe, expect, test } from "vitest";
import fs from "node:fs";

const source = fs.readFileSync(new URL("../../renderer/js/speech-to-text.js", import.meta.url), "utf8");

describe("STT download-popup safety", () => {
  test("voice input never opens an external FFmpeg download flow", () => {
    expect(source).not.toContain("ffmpeg.optInInstall");
    expect(source).not.toContain("Open the official download page now?");
    expect(source).toContain("no download is required");
  });
});
