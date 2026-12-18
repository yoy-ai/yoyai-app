/**
 * W80 — video vision channel: prove frames become WORDS.
 *
 * The regression this locks down: watch_video v1 returned frame *paths* only.
 * A path is not sight — YOY answered "how many bird species are on camera"
 * from the page title. This test proves the wiring end-to-end with a stubbed
 * vision client, so it runs in CI without any API key.
 *
 * Run: node src/tests/w80-video-vision-channel.test.js
 */
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const Module = require("module");

const SRC = path.resolve(__dirname, "../../src");
const VC_PATH = require.resolve(path.join(SRC, "tools/vision-client.js"));

// ── Stub the vision client BEFORE video-understander lazily requires it ──────
const calls = [];
const stub = {
  // Mirror the real contract: no usable key list -> no provider.
  detectVisionProvider: (apiKeys) =>
    Array.isArray(apiKeys) && apiKeys.some((k) => k && k.key)
      ? { provider: "openai", key: "sk-test", model: "gpt-4o-mini", baseUrl: "https://api.openai.com/v1" }
      : null,
  VisionClient: class {
    constructor(o) {
      this.o = o;
    }
    isConfigured() {
      return true;
    }
    getProvider() {
      return { provider: "openai", model: "gpt-4o-mini" };
    }
    async analyzeImageWithPrompt(imageSource, prompt, opts) {
      calls.push({ imageSource, prompt, mime: opts && opts.imageMime });
      return { text: "SUBJECTS: adelie penguin, giant petrel | COUNT: 2 | DETAIL: on rocks", error: null };
    }
  },
};
const origResolve = Module._resolveFilename;
Module._resolveFilename = function (request, parent, ...rest) {
  if (request === "../tools/vision-client" || request === VC_PATH) return VC_PATH;
  return origResolve.call(this, request, parent, ...rest);
};
require.cache[VC_PATH] = { id: VC_PATH, filename: VC_PATH, loaded: true, exports: stub };

const vu = require(path.join(SRC, "runtime/video-understander.js"));

function tmpFrames(n) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "w80-"));
  const frames = [];
  for (let i = 0; i < n; i++) {
    const p = path.join(dir, `f${i}.jpg`);
    fs.writeFileSync(p, Buffer.from([0xff, 0xd8, 0xff, 0xd9])); // minimal JPEG
    frames.push({ index: i, path: p, approxSec: (i + 1) * 10 });
  }
  return { dir, frames };
}

(async () => {
  let pass = 0;
  const ok = (name, cond, extra) => {
    if (!cond) {
      console.error(`FAIL  ${name}`, extra || "");
      process.exitCode = 1;
    } else {
      pass++;
      console.log(`PASS  ${name}`);
    }
  };

  // 1. visionAvailable() sees the stub
  const va = vu.visionAvailable([{ provider: "openai", key: "sk-test" }], "openai");
  ok("visionAvailable() detects a configured vision provider", va.available === true, va);

  // 2. analyzeFrames turns frame paths into observations
  const { dir, frames } = tmpFrames(3);
  const fa = await vu.analyzeFrames(frames, {
    question: "how many bird species are on camera?",
    apiKeys: [{ provider: "openai", key: "sk-test" }],
    currentProvider: "openai",
  });
  ok("analyzeFrames() reports available", fa.available === true, fa.error);
  ok("analyzeFrames() analysed every frame", fa.framesAnalysed === 3, fa.framesAnalysed);
  ok("analyzeFrames() returned observations", fa.observations === 3, fa.observations);
  ok(
    "observation text carries the vision model's answer",
    /adelie penguin/.test(fa.analyses[0].observation),
    fa.analyses[0],
  );
  ok("analysis keeps the frame timestamp", fa.analyses[1].approxSec === 20, fa.analyses[1].approxSec);

  // 3. the question actually reaches the vision prompt
  ok(
    "question is embedded in the vision prompt",
    /how many bird species/.test(calls[0].prompt),
    calls[0].prompt.slice(0, 80),
  );

  // 4. JPEG frames are sent as image/jpeg, not image/png (old bug)
  ok(
    "JPEG frames use image/jpeg MIME",
    calls.every((c) => c.mime === "image/jpeg"),
    calls.map((c) => c.mime),
  );

  // 5. missing files must be skipped, never crash
  const ghost = await vu.analyzeFrames([{ index: 0, path: "/nope/missing.jpg", approxSec: 1 }], {
    apiKeys: [{ provider: "openai", key: "sk-test" }],
  });
  ok("missing frame files are skipped safely", ghost.analyses.length === 0, ghost);

  // 6. no key -> graceful degradation, not a throw
  const noKey = await vu.analyzeFrames(frames, { apiKeys: null });
  ok("no API key degrades gracefully", noKey.available === false && /no vision-capable/.test(noKey.error), noKey);

  // 7. digest products a compact evidence block
  const digest = vu.digestObservations(fa);
  ok("digestObservations() emits one line per frame", digest.split("\n").length === 3, digest);
  ok("digestObservations() prefixes timestamps", /^10s:/.test(digest), digest.split("\n")[0]);

  // 8. focusTranscript surfaces only the relevant lines
  const focus = vu.focusTranscript(
    "The sun rose over the bay. Three Adelie penguins walked across the rocks. The boat left at noon.",
    "how many penguins?",
  );
  ok("focusTranscript() keeps the relevant sentence", /Adelie penguins/.test(focus), focus);
  ok("focusTranscript() drops the irrelevant sentence", !/boat left at noon/.test(focus), focus);

  // 9. ask() requires a question
  const bad = await vu.ask("https://example.com/x", "");
  ok("ask() rejects an empty question", bad.success === false, bad);

  fs.rmSync(dir, { recursive: true, force: true });
  console.log(`\n${pass}/15 checks passed`);
})();
