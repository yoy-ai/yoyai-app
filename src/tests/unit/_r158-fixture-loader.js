// r158 loader — replace runtime git with fixture (David r54 pattern)
const fs = require("fs");
const path = require("path");
const { createHash } = require("crypto");
const FIXTURE_PATH = path.join(__dirname, "..", "fixtures", "r158-r205-lineage-fixture.json");
const _sha = (s) => createHash("sha256").update(s, "utf8").digest("hex");
let _F;
try {
  _F = JSON.parse(fs.readFileSync(FIXTURE_PATH, "utf8"));
} catch (e) {
  throw new Error(
    "r158/r205 lineage fixture missing/corrupt — regenerate with scripts/gen-r158-r205-fixture.cjs (" +
      String((e && e.message) || e) +
      ")",
  );
}
const _blob = _F.blobs.find((b) => b.key === "r158-engine-base");
if (!_blob)
  throw new Error("r158-engine-base blob missing from fixture — regenerate with scripts/gen-r158-r205-fixture.cjs");
if (_sha(_blob.text) !== _blob.sha256)
  throw new Error(
    "r158 lineage fixture blob sha mismatch " + _blob.id + " — regenerate with scripts/gen-r158-r205-fixture.cjs",
  );
module.exports = { orig: _blob.text, hunks: _F.hunks };
