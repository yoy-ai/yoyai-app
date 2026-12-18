const path = require("path");
const qt = require(path.join(__dirname, "../../ai/quantity-takeoff.js"));

// Build a minimal DXF with INSERT + ATTRIB width/height runs
function dxfWithAttrib() {
  const pairs = [];
  const push = (c, v) => {
    pairs.push(String(c));
    pairs.push(String(v));
  };
  push(0, "LINE");
  push(8, "WALLS");
  push(10, 0);
  push(20, 0);
  push(11, 5);
  push(21, 0);
  push(0, "INSERT");
  push(8, "DOORS");
  push(2, "DOOR_SINGLE");
  push(10, 1);
  push(20, 2);
  push(0, "ATTRIB");
  push(2, "WIDTH");
  push(1, "0.9");
  push(0, "ATTRIB");
  push(2, "HEIGHT");
  push(1, "2.1");
  push(0, "SEQEND");
  push(0, "INSERT");
  push(8, "DOORS");
  push(2, "DOOR_SINGLE");
  push(10, 3);
  push(20, 2);
  push(0, "ATTRIB");
  push(2, "WIDTH");
  push(1, "1.2");
  push(0, "SEQEND");
  push(0, "LINE");
  push(8, "WALLS");
  push(10, 5);
  push(20, 0);
  push(11, 10);
  push(21, 0);
  return Buffer.from(pairs.join("\n") + "\n", "latin1");
}

describe("DXF block attribute expansion (QTO)", () => {
  const q = qt.summarizeDxfQuantities(dxfWithAttrib());

  it("counts wall lines and total length", () => {
    const walls = q.layers.find((l) => l.layer === "WALLS");
    expect(walls.lines).toBe(2);
    expect(walls.lineLength_m).toBe(10);
  });

  it("counts door block occurrences", () => {
    expect(q.blockCounts.find((b) => b.name === "DOOR_SINGLE").count).toBe(2);
  });

  it("extracts width median from ATTRIB (0.9, 1.2 → 1.05)", () => {
    const d = q.blockSizes.find((s) => s.name === "DOOR_SINGLE");
    expect(d.width_m).toBe(1.05);
    expect(d.height_m).toBe(2.1);
  });

  it("closes ATTRIB window at SEQEND — later entities parse normally", () => {
    // The trailing LINE parsed fine (covered above); blockSizes has only blocks with attribs
    expect(q.blockSizes.every((s) => s.samples > 0)).toBe(true);
  });

  it("card surfaces block sizes line", () => {
    const card = qt.formatDxfQtoCard(q);
    expect(card).toMatch(/Block sizes \(from ATTRIB\)/);
    expect(card).toMatch(/DOOR_SINGLE: 1\.05m wide/);
  });

  it("does not crash on INSERT without ATTRIB", () => {
    const pairs = [];
    const push = (c, v) => {
      pairs.push(String(c));
      pairs.push(String(v));
    };
    push(0, "INSERT");
    push(8, "MISC");
    push(2, "PLAIN_BLOCK");
    push(10, 0);
    push(20, 0);
    push(0, "SEQEND");
    const buf = Buffer.from(pairs.join("\n") + "\n", "latin1");
    const q2 = qt.summarizeDxfQuantities(buf);
    expect(q2.blockCounts.find((b) => b.name === "PLAIN_BLOCK").count).toBe(1);
    expect(q2.blockSizes.find((s) => s.name === "PLAIN_BLOCK")).toBeUndefined();
  });
});
