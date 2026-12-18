// w1116-relay-doc-extract-adapter.test.js
// Closes the standing zero-coverage gap on src/chatroom/relay-doc-extract-adapter.js.
// Pins the adapter's degraded-trail contract: which branch owns which input, and that
// every fallback swallows-and-continues (returns null) instead of rejecting the relay turn.
const fflate = require("fflate");
const { _extractDocument } = require("../../chatroom/relay-doc-extract-adapter.js");

const buf = (s) => Buffer.from(s, "utf8");

// Minimal but real PDF: parser only needs a text literal inside BT/ET.
const MINIMAL_PDF = `%PDF-1.4
1 0 obj<</Type/Catalog>>endobj
trailer<</Root 1 0 R>>
BT (Hello PDF World) Tj ET
%%EOF`;

function makeZip(entries) {
  const data = {};
  for (const [name, content] of Object.entries(entries)) {
    data[name] = new TextEncoder().encode(content);
  }
  return Buffer.from(fflate.zipSync(data));
}

describe("relay-doc-extract-adapter — plain text / code branch (single owner)", () => {
  test.each([
    ["notes.txt", "plain text body"],
    ["app.js", "const x = 1;"],
    ["data.csv", "a,b\n1,2"],
    ["README.md", "# heading"],
    ["conf.yaml", "key: value"],
  ])("%s is read directly as kind=text", async (name, body) => {
    const out = await _extractDocument(buf(body), name);
    expect(out).toEqual({ text: body, kind: "text" });
  });

  test("extension match is case-insensitive", async () => {
    const out = await _extractDocument(buf("UPPER"), "REPORT.TXT");
    expect(out).toEqual({ text: "UPPER", kind: "text" });
  });

  test("whitespace-only text does not claim a successful extraction", async () => {
    await expect(_extractDocument(buf("   \n\t "), "blank.txt")).resolves.toBeNull();
  });
});

describe("relay-doc-extract-adapter — document branch", () => {
  test("pdf route returns kind=pdf and the decoded text", async () => {
    const out = await _extractDocument(buf(MINIMAL_PDF), "doc.pdf");
    expect(out.kind).toBe("pdf");
    expect(out.text).toContain("Hello PDF World");
  });

  test("pdf with no recoverable text degrades without throwing", async () => {
    // No BT/ET literal at all -> extractPdfTextFromBuffer yields nothing.
    const out = await _extractDocument(buf("%PDF-1.4\ntrailer<</Root 1 0 R>>\n%%EOF"), "empty.pdf");
    expect(out === null || typeof out.text === "string").toBe(true);
  });
});

describe("relay-doc-extract-adapter — archive / CAD route owns non-text containers", () => {
  test("zip is routed through archive-extractor", async () => {
    const zip = makeZip({ "readme.txt": "zip inside hello" });
    const out = await _extractDocument(zip, "pack.zip");
    expect(out).not.toBeNull();
    expect(typeof out.text).toBe("string");
    expect(out.text).toContain("readme.txt");
  });

  test("corrupt archive degrades to null instead of rejecting the turn", async () => {
    const junk = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0xff, 0xfe, 0x11]);
    await expect(_extractDocument(junk, "broken.zip")).resolves.toBeNull();
  });
});

describe("relay-doc-extract-adapter — hostile input never rejects", () => {
  test("unsupported binary returns null", async () => {
    await expect(_extractDocument(Buffer.from([0, 1, 2, 3]), "blob.bin")).resolves.toBeNull();
  });

  test("missing / non-string name is coerced, not thrown on", async () => {
    await expect(_extractDocument(buf("body"), undefined)).resolves.toBeNull();
    await expect(_extractDocument(buf("body"), null)).resolves.toBeNull();
  });

  test("empty buffer returns null", async () => {
    await expect(_extractDocument(Buffer.alloc(0), "nothing.txt")).resolves.toBeNull();
  });
});
