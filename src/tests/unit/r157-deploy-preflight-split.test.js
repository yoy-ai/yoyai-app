/**
 * R157 â€” u255 / deploy.js preflight() split guard (8 gates).
 *
 * WHAT CHANGED
 *   scripts/chat-link-rig/deploy.js (956L / 893 non-blank) was over the 800-line
 *   monster budget. The `preflight()` segment â€” the largest self-contained block â€”
 *   was lifted BYTE-VERBATIM into scripts/chat-link-rig/deploy-preflight.js behind
 *   a wrapper+stub factory: the part exports makePreflight(scope), the host binds
 *   `const preflight = require('./deploy-preflight.js')({ ...scope });`.
 *
 * WHY EACH GATE EXISTS
 *   G1 pins the lifted zone to the pre-split source (git), so the "verbatim" claim
 *     is measurable instead of asserted in a commit message.
 *   G2 proves the part header is ASCII and names this lane (no stray prose/emoji).
 *   G3 proves the host kept no copy of the zone (a silent duplicate would let the
 *     two drift while both look fine).
 *   G4 proves the wiring is complete in BOTH directions: the part exports one
 *     factory, the host passes exactly the scope the zone closes over.
 *   G5 proves the split is a pure move: pin == head + zone + tail and
 *     host == head + stub + tail, byte-for-byte.
 *   G6 proves the require path resolves and the part is dependency-free.
 *   G7 enforces the monster budget that motivated the split.
 *   G8 proves scope hygiene: no TDZ (every dep declared before the stub) and both
 *     files parse.
 *
 * Every anchor below is derived from content at runtime (brace matching, AST-free
 * textual scans). No line numbers, no hand-copied hashes of the zone.
 */
const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");
// describe / it / expect come from vitest globals (this repo runs with globals: true)

const REPO = path.resolve(__dirname, "..", "..", "..");
const HOST = path.join(REPO, "scripts", "chat-link-rig", "deploy.js");
const PART = path.join(REPO, "scripts", "chat-link-rig", "deploy-preflight.js");
const PART_REL = "./deploy-preflight.js";

// Pre-split pin: the commit the lane branched from (stable content anchor).
const PIN_SHA = "7f8943856";
const PIN_PATH = "scripts/chat-link-rig/deploy.js";

const ZONE_START = "function preflight() {";

const read = (p) => fs.readFileSync(p, "utf8");
const nb = (s) => s.split("\n").filter((l) => l.trim() !== "").length;
const count = (hay, needle) => hay.split(needle).length - 1;

const hostSrc = read(HOST);
const partSrc = read(PART);
const hostLines = hostSrc.split("\n");

/** zone bounds inside a source string, by unique anchor + brace matching */
function zoneBounds(src) {
  const lines = src.split("\n");
  const starts = lines.filter((l) => l === ZONE_START).length;
  const start = lines.findIndex((l) => l === ZONE_START);
  let depth = 0;
  let end = -1;
  for (let i = start; i < lines.length; i++) {
    for (const ch of lines[i]) {
      if (ch === "{") depth++;
      else if (ch === "}") depth--;
    }
    if (depth === 0 && i > start) {
      end = i;
      break;
    }
  }
  return { lines, starts, start, end };
}

/** the lifted zone exactly as it was in the pre-split file */
function pinnedZone() {
  const res = spawnSync("git", ["show", `${PIN_SHA}:${PIN_PATH}`], { timeout: 120000, cwd: REPO, encoding: "utf8" });
  expect(res.status, `git show ${PIN_SHA}:${PIN_PATH} must succeed`).toBe(0);
  // PII scrub (#5495) rewrote the comment address in the live file (andy@liteco.com.au →
  // user@example.com) while the pin is git history and cannot change: apply the same
  // rewrite to the pin so the byte-for-byte move check still measures the split, not the scrub.
  const pin = res.stdout.replace(/andy@liteco\.com\.au/g, "user@example.com");
  const b = zoneBounds(pin);
  expect(b.starts, "zone anchor must be unique in the pin").toBe(1);
  expect(b.end, "zone must close by brace matching in the pin").toBeGreaterThan(b.start);
  const zone = b.lines.slice(b.start, b.end + 1).join("\n");
  return { pin, zone, start: b.start, end: b.end, lines: b.lines };
}

/** the stub block in the host: from the marker comment through the closing `});` */
function hostStub() {
  const startLine = hostLines.findIndex((l) => l.includes(PART_REL));
  expect(startLine, "host must reference the part").toBeGreaterThan(-1);
  let begin = startLine;
  while (begin > 0 && hostLines[begin - 1].trim().startsWith("//")) begin--;
  let end = startLine;
  while (end < hostLines.length && hostLines[end].trim() !== "});") end++;
  expect(end, "stub must close with `});`").toBeLessThan(hostLines.length);
  return {
    begin,
    end,
    text: hostLines.slice(begin, end + 1).join("\n"),
    head: hostLines.slice(0, begin).join("\n"),
    tail: hostLines.slice(end + 1).join("\n"),
  };
}

describe("R157 u255 â€” deploy.js preflight() split", () => {
  // â”€â”€ G1: the zone in the part is the pin's zone, byte-for-byte â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  it("G1 part carries the pre-split zone byte-for-byte (unique anchor, brace-matched)", () => {
    const { zone } = pinnedZone();
    expect(count(partSrc, zone), "zone must appear exactly once in the part").toBe(1);
    const pb = zoneBounds(partSrc);
    expect(pb.starts, "zone anchor must be unique in the part").toBe(1);
    const partZone = pb.lines.slice(pb.start, pb.end + 1).join("\n");
    expect(partZone, "part zone must equal pin zone").toBe(zone);
  });

  // â”€â”€ G2: header is ASCII and names this lane â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  it("G2 part header: 3 ASCII lines naming u255 + R157", () => {
    const head = partSrc.split("\n").slice(0, 3);
    for (const l of head) expect(/^[\x00-\x7F]*$/.test(l), "header must be pure ASCII").toBe(true);
    const joined = head.join("\n");
    expect(joined).toContain("u255");
    expect(joined).toContain("R157");
    expect(joined).toContain("deploy.js");
  });

  // â”€â”€ G3: no copy of the zone survived in the host â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  it("G3 host kept no residue of the zone", () => {
    const { zone } = pinnedZone();
    expect(hostSrc.includes(ZONE_START), "function preflight() must not remain in the host").toBe(false);
    // the longest zone lines are the most distinctive: none may survive in the host
    const longest = zone
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l.length >= 40)
      .sort((a, b) => b.length - a.length)
      .slice(0, 5);
    expect(longest.length, "zone must contain distinctive long lines").toBeGreaterThan(0);
    for (const l of longest) expect(hostSrc.includes(l), `zone line leaked into host: ${l.slice(0, 40)}`).toBe(false);
  });

  // â”€â”€ G4: wiring complete in both directions â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  it("G4 part exports one factory; host passes exactly the scope the zone needs", () => {
    expect(count(partSrc, "module.exports = function makePreflight(scope) {")).toBe(1);
    expect(count(partSrc, "return preflight;")).toBe(1);
    expect(count(partSrc, "module.exports"), "part must not export anything else").toBe(1);
    const stub = hostStub();
    expect(count(hostSrc, `require('${PART_REL}')`), "exactly one stub binding").toBe(1);
    expect(count(hostSrc, "const preflight ="), "single preflight binding").toBe(1);
    // names handed in vs names destructured must be the same set
    const destructured = new Set(
      partSrc
        .slice(partSrc.indexOf("const {") + 7, partSrc.indexOf("} = scope;"))
        .split(/[\s,]+/)
        .filter((t) => /^[A-Za-z_$][\w$]*$/.test(t)),
    );
    const passed = new Set(
      stub.text
        .slice(stub.text.indexOf("({") + 2, stub.text.lastIndexOf("})"))
        .split(/[\s,]+/)
        .filter((t) => /^[A-Za-z_$][\w$]*$/.test(t)),
    );
    expect([...passed].sort(), "host must pass exactly what the part destructures").toEqual([...destructured].sort());
    expect(passed.size, "scope must be non-trivial").toBeGreaterThan(0);
  });

  // â”€â”€ G5: the split is a pure move â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  it("G5 pin == head + zone + tail and host == head + stub + tail (byte-for-byte)", () => {
    const { pin, zone } = pinnedZone();
    const stub = hostStub();
    expect(hostSrc, "host must be head + stub + tail").toBe(`${stub.head}\n${stub.text}\n${stub.tail}`);
    expect(zone.length, "zone must be substantial").toBeGreaterThan(0);
    const rebuiltPin = `${stub.head}\n${zone}\n${stub.tail}`;
    expect(rebuiltPin, "re-inserting the zone must reproduce the pin exactly").toBe(pin);
  });

  // â”€â”€ G6: require path resolves, part is dependency-free â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  it("G6 require path resolves on disk; the part requires nothing", () => {
    expect(fs.existsSync(path.join(path.dirname(HOST), PART_REL.replace("./", "")))).toBe(true);
    expect(partSrc.includes("require("), "the lifted part must not require anything").toBe(false);
    expect(partSrc.trimEnd().endsWith("};"), "part must end by closing the factory").toBe(true);
  });

  // â”€â”€ G7: monster budget â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  it("G7 host â‰¤800 non-blank lines, both files under 40KB", () => {
    expect(nb(hostSrc), "host non-blank budget").toBeLessThanOrEqual(800);
    expect(Buffer.byteLength(hostSrc, "utf8")).toBeLessThan(40 * 1024);
    expect(Buffer.byteLength(partSrc, "utf8")).toBeLessThan(40 * 1024);
    expect(nb(partSrc), "part must actually carry the zone").toBeGreaterThan(nb(zoneOf()));
    function zoneOf() {
      return pinnedZone().zone;
    }
  });

  // â”€â”€ G8: scope hygiene + both files parse â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  it("G8 every scope name is declared before the stub (no TDZ); both files parse", () => {
    const stub = hostStub();
    const names = stub.text
      .slice(stub.text.indexOf("({") + 2, stub.text.lastIndexOf("})"))
      .split(/[\s,]+/)
      .filter((t) => /^[A-Za-z_$][\w$]*$/.test(t));
    for (const n of names) {
      const declLine = hostLines.findIndex((l) =>
        new RegExp(`^(?:async )?(?:const|let|var|function)\\s+${n.replace(/\$/g, "\\$")}\\b`).test(l),
      );
      // destructured requires (`const { x } = require(...)`) also declare scope names
      const destructured = hostLines.findIndex((l) =>
        new RegExp(`^(?:const|let)\\s*\\{[^}]*\\b${n}\\b[^}]*\\}`).test(l),
      );
      const at = declLine >= 0 ? declLine : destructured;
      expect(at, `${n} must be declared in the host`).toBeGreaterThanOrEqual(0);
      expect(at, `${n} must be declared before the stub (TDZ)`).toBeLessThan(stub.begin);
    }
    for (const f of [HOST, PART]) {
      const res = spawnSync(process.execPath, ["--check", f], { timeout: 120000, encoding: "utf8" });
      expect(res.status, `${path.basename(f)} must parse: ${res.stderr}`).toBe(0);
    }
  });
});
