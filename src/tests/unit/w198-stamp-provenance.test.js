/**
 * W198 — stamp-provenance decision function.
 *
 * These tests pin the DISCIPLINE, not the network. The live measurement is in
 * evidence/W198/W198-REPORT.md; what must never regress is that:
 *   1. "cannot measure" is never a pass,
 *   2. an ambiguous marker is never a pass,
 *   3. a foreign stamp is never upgraded by agreeing siblings, and
 *   4. --allow-foreign may only touch the exit code, never the verdict.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const {
  deriveId,
  analyzeProvenance,
  classify,
  exitFor,
  auditDir,
  renderReport,
  norm,
  PLACEHOLDER,
} = require("../../../scripts/chat-link-rig/stamp-provenance.js");

// ── fixtures ────────────────────────────────────────────────────────────────
const SW_WITH = (id) => `// fake sw\nconst _BUILD_ID = '${id}';\nself.addEventListener('install',()=>{});\n`;
const CHAT = Buffer.from("// fake chat.js bundle\nconsole.log('hi');\n");
const STRINGS = Buffer.from('{"en":{"hello":"Hi"}}\n');

/** The id that stamping THIS triple would actually produce. */
function trueIdFor({ swText, chatJs = CHAT, stringsJs = STRINGS }) {
  return deriveId({ swText, chatJs, stringsJs }).derived;
}

function tmpAssetDir(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "w198-prov-"));
  for (const [name, content] of Object.entries(files)) {
    fs.writeFileSync(path.join(dir, name), content);
  }
  return dir;
}

describe("W198 stamp-provenance — deriveId()", () => {
  test("T1 derived id is 10 lowercase hex chars", () => {
    const d = deriveId({ swText: SW_WITH("0000000000"), chatJs: CHAT, stringsJs: STRINGS });
    expect(d.ok).toBe(true);
    expect(d.derived).toMatch(/^[0-9a-f]{10}$/);
  });

  test("T2 the injected marker cannot feed back into its own hash", () => {
    // Two different declared ids, identical everything else => identical derived.
    const a = deriveId({ swText: SW_WITH("aaaaaaaaaa"), chatJs: CHAT, stringsJs: STRINGS });
    const b = deriveId({ swText: SW_WITH("bbbbbbbbbb"), chatJs: CHAT, stringsJs: STRINGS });
    expect(a.derived).toBe(b.derived);
  });

  test("T3 content outside the marker DOES move the id", () => {
    const a = deriveId({ swText: SW_WITH("aaaaaaaaaa"), chatJs: CHAT, stringsJs: STRINGS });
    const b = deriveId({
      swText: SW_WITH("aaaaaaaaaa").replace("self.addEventListener", "self.addEventListener('x',()=>{});//"),
      chatJs: CHAT,
      stringsJs: STRINGS,
    });
    expect(a.derived).not.toBe(b.derived);
  });

  test("T4 chat.js / strings.js bytes both move the id", () => {
    const base = deriveId({ swText: SW_WITH("aaaaaaaaaa"), chatJs: CHAT, stringsJs: STRINGS });
    const chatMoved = deriveId({
      swText: SW_WITH("aaaaaaaaaa"),
      chatJs: Buffer.concat([CHAT, Buffer.from("//x")]),
      stringsJs: STRINGS,
    });
    const stringsMoved = deriveId({
      swText: SW_WITH("aaaaaaaaaa"),
      chatJs: CHAT,
      stringsJs: Buffer.concat([STRINGS, Buffer.from(" ")]),
    });
    expect(chatMoved.derived).not.toBe(base.derived);
    expect(stringsMoved.derived).not.toBe(base.derived);
  });

  test("T5 missing marker / missing assets => not ok, never a derived value", () => {
    expect(deriveId({ swText: "// no marker here", chatJs: CHAT, stringsJs: STRINGS })).toEqual({
      ok: false,
      derived: null,
      reason: "sw.js has no _BUILD_ID marker",
    });
    expect(deriveId({ swText: SW_WITH("aaaaaaaaaa"), chatJs: null, stringsJs: STRINGS }).ok).toBe(false);
    expect(deriveId({ swText: SW_WITH("aaaaaaaaaa"), chatJs: CHAT, stringsJs: null }).ok).toBe(false);
    expect(deriveId({ swText: "", chatJs: CHAT, stringsJs: STRINGS }).ok).toBe(false);
  });

  test("T6 two markers is AMBIGUOUS, not a pass (replace() would only blank one)", () => {
    const sw = SW_WITH("aaaaaaaaaa") + SW_WITH("bbbbbbbbbb");
    const d = deriveId({ swText: sw, chatJs: CHAT, stringsJs: STRINGS });
    expect(d.ok).toBe(false);
    expect(d.reason).toContain("2 _BUILD_ID markers");
  });

  test("T7 placeholder contract matches stamp-assets.js exactly", () => {
    expect(PLACEHOLDER).toBe("const _BUILD_ID = '__BUILD_ID__';");
  });
});

describe("W198 stamp-provenance — classify() / exit codes", () => {
  test("T8 declared === derived => PROVENANCE_OK / exit 0", () => {
    const swText = SW_WITH("0000000000");
    const id = trueIdFor({ swText });
    const facts = analyzeProvenance({ swText: SW_WITH(id), chatJs: CHAT, stringsJs: STRINGS });
    expect(facts.verdict).toBe("PROVENANCE_OK");
    expect(facts.exitCode).toBe(0);
  });

  test("T9 declared !== derived => FOREIGN_STAMP / exit 1", () => {
    const facts = analyzeProvenance({
      swText: SW_WITH("960f8c63ae"),
      chatJs: CHAT,
      stringsJs: STRINGS,
    });
    expect(facts.verdict).toBe("FOREIGN_STAMP");
    expect(facts.exitCode).toBe(1);
    expect(facts.declared).toBe("960f8c63ae");
    expect(facts.derived).toMatch(/^[0-9a-f]{10}$/);
    expect(facts.declared).not.toBe(facts.derived);
  });

  test("T10 unmeasurable is never a pass, and never guessed as FOREIGN either", () => {
    const facts = analyzeProvenance({ swText: "// no marker", chatJs: CHAT, stringsJs: STRINGS });
    expect(facts.verdict).toBe("UNMEASURABLE");
    expect(facts.exitCode).toBe(2);
    expect(facts.declaredMatchesDerived).toBeNull();
  });

  test("T11 agreeing siblings must NOT upgrade a foreign stamp", () => {
    // shell + buildid both say 326590cb41; the SW says something else entirely.
    const facts = analyzeProvenance({
      swText: SW_WITH("960f8c63ae"),
      chatJs: CHAT,
      stringsJs: STRINGS,
      buildidText: "326590cb41\n",
      shellHtml: '<span id="hdr-build">326590cb41</span><script src="chat.js?v=326590cb41"></script>',
    });
    expect(facts.buildidId).toBe("326590cb41");
    expect(facts.shellRefId).toBe("326590cb41");
    expect(facts.verdict).toBe("FOREIGN_STAMP");
    expect(facts.exitCode).toBe(1);
  });

  test("T12 --allow-foreign changes the exit code only, never the verdict", () => {
    const facts = { measurable: true, declared: "960f8c63ae", derived: "63ca6a3dbc" };
    expect(classify(facts)).toBe("FOREIGN_STAMP");
    expect(exitFor("FOREIGN_STAMP")).toBe(1);
    expect(exitFor("FOREIGN_STAMP", { allowForeign: true })).toBe(0);
    expect(classify(facts)).toBe("FOREIGN_STAMP");
    expect(exitFor("PROVENANCE_OK", { allowForeign: true })).toBe(0);
    expect(exitFor("UNMEASURABLE", { allowForeign: true })).toBe(2); // flag cannot rescue it
  });

  test("T13 an unknown verdict never maps to 0", () => {
    expect(exitFor("SOMETHING_NEW")).toBe(2);
    expect(exitFor(undefined)).toBe(2);
  });

  test("T14 malformed / empty inputs are unmeasurable, not crashes", () => {
    expect(analyzeProvenance({}).verdict).toBe("UNMEASURABLE");
    expect(analyzeProvenance(null).verdict).toBe("UNMEASURABLE");
    expect(norm("<html>53KB of index.html</html>")).toBeNull();
    expect(norm("ABC123")).toBeNull(); // uppercase is a different id space
  });
});

describe("W198 stamp-provenance — real files on disk", () => {
  test("T15 a self-consistent asset dir audits clean", () => {
    const swText = SW_WITH("0000000000");
    const id = trueIdFor({ swText });
    const dir = tmpAssetDir({
      "sw.js": SW_WITH(id),
      "chat.js": CHAT,
      "strings.js": STRINGS,
      "buildid.txt": id + "\n",
    });
    const facts = auditDir(dir);
    expect(facts.missing).toEqual([]);
    expect(facts.verdict).toBe("PROVENANCE_OK");
    expect(facts.exitCode).toBe(0);
    expect(facts.buildidId).toBe(id);
  });

  test("T16 a foreign stamp on disk is FOREIGN_STAMP even when buildid.txt agrees with the shell", () => {
    const dir = tmpAssetDir({
      "sw.js": SW_WITH("960f8c63ae"),
      "chat.js": CHAT,
      "strings.js": STRINGS,
      "buildid.txt": "326590cb41\n",
      "index.html": '<span id="hdr-build">326590cb41</span><script src="chat.js?v=326590cb41"></script>',
    });
    const facts = auditDir(dir);
    expect(facts.verdict).toBe("FOREIGN_STAMP");
    expect(facts.exitCode).toBe(1);
    // the actionable number: what a correct re-stamp of THESE bytes yields
    expect(facts.derived).toMatch(/^[0-9a-f]{10}$/);
    expect(renderReport(facts, { dir })).toContain("FOREIGN_STAMP");
  });

  test("T17 a missing required asset is UNMEASURABLE and names the file", () => {
    const dir = tmpAssetDir({ "sw.js": SW_WITH("960f8c63ae"), "chat.js": CHAT });
    const facts = auditDir(dir);
    expect(facts.verdict).toBe("UNMEASURABLE");
    expect(facts.exitCode).toBe(2);
    expect(facts.missing).toContain("strings.js");
    expect(facts.reason).toContain("strings.js");
  });

  test("T18 the live W198 observation is pinned as a regression case", () => {
    // Real numbers captured from https://chat.yoyai.io at 2026-10-27T03:29Z:
    // sw.js said 960f8c63ae, buildid.txt and the shell said 326590cb41, and the
    // SHA-256 derivation over the served bytes said 63ca6a3dbc. Nobody served
    // 63ca6a3dbc — that is what makes the live SW an import, not a product.
    const h = crypto.createHash("sha256");
    h.update("chat.js bytes");
    h.update("strings.js bytes");
    h.update(SW_WITH("960f8c63ae").replace(/const _BUILD_ID = '[0-9a-f]{6,40}';/g, PLACEHOLDER));
    const derived = h.digest("hex").slice(0, 10);

    const facts = analyzeProvenance({
      swText: SW_WITH("960f8c63ae"),
      chatJs: Buffer.from("chat.js bytes"),
      stringsJs: Buffer.from("strings.js bytes"),
      buildidText: "326590cb41\n",
      shellHtml: '<span id="hdr-build">326590cb41</span>',
    });
    expect(facts.derived).toBe(derived);
    expect(facts.declared).toBe("960f8c63ae");
    expect(facts.verdict).toBe("FOREIGN_STAMP");
    expect(facts.verdict).not.toBe("PROVENANCE_OK");
  });
});
