const fs = require("fs");
const os = require("os");
const path = require("path");
const { runInternalMarkerMigration, stripStr } = require("../../runtime/internal-marker-migration");

function tmpProfile() {
  const t = fs.mkdtempSync(path.join(os.tmpdir(), "markmig-"));
  fs.mkdirSync(path.join(t, "topics", "home"), { recursive: true });
  fs.mkdirSync(path.join(t, "profile", "knowledge", "files"), { recursive: true });
  fs.mkdirSync(path.join(t, "system"), { recursive: true });
  return t;
}

describe("internal-marker-migration", () => {
  it("stripStr removes a paired block, keeps surrounding text", () => {
    const out = stripStr("hi [[INTERNAL-MEMORY-CONTEXT]]X[[/INTERNAL-MEMORY-CONTEXT]] bye");
    expect(out).toBe("hi bye");
  });

  it("stripStr leaves a bare mention untouched", () => {
    const s = "mentions [[INTERNAL-MEMORY-CONTEXT]] but no block";
    expect(stripStr(s)).toBe(s);
  });

  it("stripStr strips orphan-open only when an injection signature follows", () => {
    const withSig = "leak [[INTERNAL-MEMORY-CONTEXT]]\n📌 RELEVANT FACTS:\n• x";
    expect(stripStr(withSig)).toBe("leak ");
    const noSig = "mention [[INTERNAL-MEMORY-CONTEXT]] without block";
    expect(stripStr(noSig)).toBe(noSig);
  });

  it("cleans history + knowledge files, leaves mention-only file unchanged", () => {
    const t = tmpProfile();
    const hist = path.join(t, "topics", "home", "history.json");
    const kb = path.join(t, "profile", "knowledge", "files", "a.json");
    const mention = path.join(t, "system", "x.json");
    fs.writeFileSync(
      hist,
      JSON.stringify([
        {
          role: "user",
          text: "你好 [[INTERNAL-MEMORY-CONTEXT]]\n📌 RELEVANT FACTS:\n• j\n[[/INTERNAL-MEMORY-CONTEXT]] 之後",
          ts: 1,
        },
        { role: "assistant", text: "乾淨", ts: 2 },
      ]),
    );
    fs.writeFileSync(
      kb,
      JSON.stringify({ rawText: "doc [[INTERNAL-MEMORY-CONTEXT]]s[[/INTERNAL-MEMORY-CONTEXT]] end", summary: "ok" }),
    );
    fs.writeFileSync(mention, JSON.stringify({ note: "mentions [[INTERNAL-MEMORY-CONTEXT]] only" }));

    const r = runInternalMarkerMigration(t);
    expect(r.cleaned).toBe(2);
    expect(r.stripped).toBe(2);

    const h = JSON.parse(fs.readFileSync(hist, "utf8"));
    expect(h[0].text).toContain("你好");
    expect(h[0].text).not.toContain("[[INTERNAL-MEMORY-CONTEXT");
    expect(fs.readFileSync(kb, "utf8")).not.toContain("[[INTERNAL-MEMORY-CONTEXT");
    expect(fs.readFileSync(mention, "utf8")).toContain("[[INTERNAL-MEMORY-CONTEXT]]"); // untouched
    expect(fs.existsSync(hist + ".prectx.bak")).toBe(true);
    fs.rmSync(t, { recursive: true, force: true });
  });

  it("is idempotent — second run skips via version marker", () => {
    const t = tmpProfile();
    fs.writeFileSync(
      path.join(t, "system", "y.json"),
      JSON.stringify({ n: "x [[INTERNAL-MEMORY-CONTEXT]]📌 RELEVANT FACTS:z" }),
    );
    const r1 = runInternalMarkerMigration(t);
    expect(r1.cleaned).toBe(1);
    const r2 = runInternalMarkerMigration(t);
    expect(r2.skipped).toBe(true);
    expect(r2.cleaned).toBe(0);
    fs.rmSync(t, { recursive: true, force: true });
  });

  it("does not touch a corrupt JSON file's content semantics (skips on parse fail safely)", () => {
    const t = tmpProfile();
    const bad = path.join(t, "system", "bad.json");
    fs.writeFileSync(bad, "{not valid json [[INTERNAL-MEMORY-CONTEXT]]📌 RELEVANT FACTS:x");
    const r = runInternalMarkerMigration(t);
    // text-fallback strips the block from the raw string; file remains a string
    const after = fs.readFileSync(bad, "utf8");
    expect(after).not.toContain("📌 RELEVANT FACTS:x");
    fs.rmSync(t, { recursive: true, force: true });
  });
});
