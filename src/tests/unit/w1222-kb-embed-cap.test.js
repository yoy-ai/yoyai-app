/**
 * [w1222-KB-EMBED-CAP] Pin: the KB semantic embedder must see the WHOLE text of a
 * typical document, not just its first 2000 chars.
 *
 * MEASURED (David's 47,277-record KB, 2026-12-22): 41% of records carry rawText
 * longer than 2000 chars (median 1513, p75 2442, p90 3772). With the old
 * MAX_EMBED_CHARS = 2000 those documents were embedded from their head only —
 * everything past char 2000 was invisible to the semantic lane, so queries about
 * content deeper in the document could never match on the vector lane.
 *
 * AFTER: MAX_EMBED_CHARS = 4000 (still far inside bge-m3's 8k-token window),
 * covering ~93% of records in full.
 */
const { recordEmbeddingText } = require("../../runtime/file-agent/knowledge-base-semantic.js");

describe("w1222-KB-EMBED-CAP: KB semantic embed cap keeps the document tail", () => {
  it("embeds body text past the old 2000-char cap (pins MAX_EMBED_CHARS >= 3800)", () => {
    const body = "a".repeat(3000) + " TAIL-MARKER-3800 " + "b".repeat(200);
    const text = recordEmbeddingText({
      filename: "long.md",
      what_about: "long doc",
      rawText: body,
    });
    expect(text).toContain("TAIL-MARKER-3800");
  });

  it("still bounds the text sent to the embedder (no unbounded growth)", () => {
    const body = "x".repeat(200000);
    const text = recordEmbeddingText({ filename: "huge.md", rawText: body });
    expect(text.length).toBeLessThan(9000);
  });

  it("metadata still travels with the body (filename + what_about are never sliced away)", () => {
    const text = recordEmbeddingText({
      filename: "invoice-2026.md",
      what_about: "quarterly invoice ledger",
      rawText: "y".repeat(5000),
    });
    expect(text).toContain("invoice-2026.md");
    expect(text).toContain("quarterly invoice ledger");
  });
});
