/**
 * vision-payload-invariants.test.js — the three separable causes behind row 65, each as one assertion.
 *
 * HISTORY THAT MATTERS: this defect was captured FOUR times today (11:24, 12:07, 15:44, 16:04) and every capture pointed
 * at a different place — "PNG re-encoded", "bytes truncated 8119→5432", "metadata only". Reading the code separated them
 * into three independent things, so this file tests them separately instead of pretending they are one bug:
 *
 *   1. HYBRID DROP — when forceHybridImages / preflightWantsCompression / imageIsLarge fires, _buildVisionContent pushes
 *      a TEXT placeholder and never sends the picture. Silent: the user is not told their image was not looked at.
 *   2. DETAIL LOW (not tested here — it is a deliberate size trade-off, not a defect; recorded in row 65 as a product
 *      decision that must be stated, not a bug to fix).
 *   3. SAVE-TIME RE-ENCODE — a file on disk after save differs in size from the file attached (David: 8119→5432). Needs a
 *      byte comparison at the media store, which is a separate harness.
 *
 * This file pins (1): a normal-size image must reach the provider as an image_url, and if the hybrid branch has to fire,
 * the reason must be visible in the content the user's turn carries.
 *
 * Run: node src/tests/unit/vision-payload-invariants.test.js
 */
const test = require("node:test");
const assert = require("node:assert");

const MOD = require("../../ai/engine-helpers.js");
const build = MOD.buildEngineUserMessageParts;

const SMALL_PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAAHHRFWHRDb21tZW50AEFUVEFDSC1TRU5USU5FTC03Nzg4H0aqpAAAAA5JREFUeJxjMEYCDMRxAPjUCZEiJvWNAAAAAElFTkSuQmCC";

function assetOf(url) {
  return {
    id: "asset_1",
    assetType: "image",
    name: "sentinel.png",
    mimeType: "image/png",
    transport: { url, localPath: null, hasInlineData: true },
  };
}

function parts({ url = SMALL_PNG, preflight = null } = {}) {
  const asset = assetOf(url);
  return build({
    userText: "what is in this image?",
    attachments: [asset],
    routePlan: { normalizedAssets: [asset], assetRoutes: [{ assetId: "asset_1", mode: "raw" }] },
    preflight,
  });
}

const imageParts = (out) => (out.content || []).filter((c) => c.type === "image_url");
const textOf = (out) => (out.content || []).filter((c) => c.type === "text").map((c) => c.text).join("\n");

test("V1: a normal-size image reaches the provider as image_url (the hybrid branch must NOT fire silently)", () => {
  const out = parts();
  const imgs = imageParts(out);
  assert.equal(imgs.length, 1, "the model must receive the picture — got no image_url part");
  assert.match(imgs[0].image_url.url, /^data:image\/png;base64,/, "the inline bytes must survive as a data URI");
});

test("V2: when compression is requested, the turn SAYS the image was reduced", () => {
  const out = parts({ preflight: { actions: ["compress-or-extract-images"] } });
  const text = textOf(out);
  const imgs = imageParts(out);
  if (imgs.length === 0) {
    assert.match(
      text,
      /reduced\/placeholder vision input/i,
      "if the picture is withheld, the user's own turn must carry the reason — silence here is the defect in row 65",
    );
  } else {
    // Compression that keeps the image is fine; then there is nothing to disclose.
    assert.ok(true);
  }
});

test("V3: the payload never claims an image was read when none was sent", () => {
  const out = parts({ preflight: { actions: ["compress-or-extract-images"] } });
  const imgs = imageParts(out);
  const text = textOf(out);
  const claimsAttached = /\[Attached image:/i.test(text);
  if (!claimsAttached) return; // nothing claimed, nothing to check
  assert.ok(
    imgs.length > 0 || /reduced\/placeholder/i.test(text),
    "content says an image is attached but carries neither the image nor an explanation",
  );
});
