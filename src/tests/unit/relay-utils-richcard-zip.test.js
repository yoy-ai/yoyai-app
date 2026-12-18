// [pass8-deep] Behavioural regression test for _extractRichCard(.zip, buf, filePath).
// Before the fix, _fsArc was block-scoped to the "no filePath" temp-file branch, so
// supplying filePath threw ReferenceError, fell back to `unzip`, and on Windows
// (no unzip.exe) every .zip card degraded to "Unable to list archive contents."
import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { rmTmpDir } from "../helpers/tmp-dir.js";

const require = createRequire(import.meta.url);
const { _extractRichCard } = require("../../chatroom/relay-utils.js");
const { zipSync, strToU8 } = require("fflate");

describe("_extractRichCard zip listing", () => {
  it("lists real archive entries when a filePath IS supplied (no ReferenceError fallback)", async () => {
    const entries = {
      "alpha.txt": strToU8("one"),
      "nested/beta.txt": strToU8("two"),
    };
    const zipBuf = Buffer.from(zipSync(entries));

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-zipcard-"));
    const zipPath = path.join(tmpDir, "sample.zip");
    fs.writeFileSync(zipPath, zipBuf);

    try {
      const card = await _extractRichCard(".zip", zipBuf, zipPath);
      expect(card).toBeTruthy();
      expect(card.text).not.toContain("Unable to list archive");
      expect(card.text).toContain("alpha.txt");
      expect(card.text).toContain("beta.txt");
    } finally {
      rmTmpDir(tmpDir);
    }
  });

  it("still lists entries when NO filePath is supplied (temp-file staging path)", async () => {
    const zipBuf = Buffer.from(zipSync({ "gamma.txt": strToU8("x") }));
    const card = await _extractRichCard(".zip", zipBuf, "");
    expect(card).toBeTruthy();
    expect(card.text).toContain("gamma.txt");
  });
});
