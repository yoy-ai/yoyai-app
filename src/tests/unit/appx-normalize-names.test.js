/**
 * appx-normalize-names.test.js
 *
 * Guards the fix for the Wine-makeappx URI-encoding defect: entry names and
 * [Content_Types].xml PartNames containing '%40' (from '@') or '%20' (from ' ')
 * must be decoded, and every AppxBlockMap <File> LfhSize must be recomputed to
 * 30 + decoded name length so Windows accepts the package.
 */
const { describe, it, expect } = global;
const { execFileSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const zlib = require("zlib");

const norm = require("../../../scripts/appx-normalize-names.js");

const SCRIPT = path.resolve(__dirname, "../../../scripts/appx-normalize-names.js");

function makeFakeAppx(outPath, encoded, decoded) {
  // One "binary" file whose name contains '@' -> gets encoded to '%40'.
  const payload = zlib.deflateRawSync(Buffer.from("NATIVE-BINARY-PAYLOAD"));
  const usz = Buffer.byteLength("NATIVE-BINARY-PAYLOAD");
  const crc = norm.crc32(Buffer.from("NATIVE-BINARY-PAYLOAD"));

  const blockMap =
    '<?xml version="1.0" encoding="UTF-8"?>' +
    '<BlockMap xmlns="http://schemas.microsoft.com/appx/2010/blockmap" ' +
    'HashMethod="http://www.w3.org/2001/04/xmlenc#sha256">' +
    `<File Name="${decoded.replace(/\//g, "\\")}" Size="${usz}" LfhSize="${
      30 + Buffer.byteLength(encoded, "utf8")
    }"><Block Hash="AAAA"/></File></BlockMap>`;

  const contentTypes =
    '<?xml version="1.0" encoding="UTF-8"?>' +
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    `<Override PartName="/${encoded}" ContentType="application/octet-stream" /></Types>`;

  const entries = [
    {
      name: "AppxManifest.xml",
      decoded: "AppxManifest.xml",
      method: 8,
      crc: norm.crc32(Buffer.from("<Package/>")),
      payload: zlib.deflateRawSync(Buffer.from("<Package/>")),
    },
    {
      name: "AppxBlockMap.xml",
      decoded: "AppxBlockMap.xml",
      method: 8,
      crc: norm.crc32(Buffer.from(blockMap)),
      payload: zlib.deflateRawSync(Buffer.from(blockMap)),
    },
    {
      name: "[Content_Types].xml",
      decoded: "[Content_Types].xml",
      method: 8,
      crc: norm.crc32(Buffer.from(contentTypes)),
      payload: zlib.deflateRawSync(Buffer.from(contentTypes)),
    },
    // writeZip writes e.decoded as the on-disk entry name. To fabricate a
    // Wine-makeappx-style input whose entry name is literally percent-encoded,
    // decoded must BE the encoded string so it lands on disk verbatim.
    { name: encoded, decoded: encoded, method: 8, crc, payload },
  ];
  for (const e of entries) {
    e.csize = e.payload.length;
    e.usize = zlib.inflateRawSync(e.payload).length;
    e.extAttr = 0;
  }
  fs.writeFileSync(outPath, norm.writeZip(entries));
}

describe("appx-normalize-names", () => {
  it("decodes %40/%20 names and rewrites LfhSize so the block map agrees", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "appxnorm-"));
    const input = path.join(dir, "in.appx");
    const output = path.join(dir, "out.appx");

    const encoded = "app/resources/app.asar.unpacked/node_modules/%40nut-tree/native.node";
    const decoded = "app/resources/app.asar.unpacked/node_modules/@nut-tree/native.node";
    makeFakeAppx(input, encoded, decoded);

    execFileSync(process.execPath, [SCRIPT, input, output], { timeout: 120000, encoding: "utf8" });

    const entries = norm.readZip(fs.readFileSync(output));
    const names = entries.map((e) => e.name);

    expect(names).toContain(decoded);
    expect(names.some((n) => /%[0-9A-Fa-f]{2}/.test(n))).toBe(false);

    const ct = zlib.inflateRawSync(entries.find((e) => e.name === "[Content_Types].xml").payload).toString("utf8");
    expect(ct).toContain(`PartName="/${decoded}"`);

    const bm = zlib.inflateRawSync(entries.find((e) => e.name === "AppxBlockMap.xml").payload).toString("utf8");
    const m = bm.match(/LfhSize="(\d+)"/);
    expect(Number(m[1])).toBe(30 + Buffer.byteLength(decoded, "utf8"));

    // Payload bytes must survive untouched.
    const native = entries.find((e) => e.name === decoded);
    expect(zlib.inflateRawSync(native.payload).toString("utf8")).toBe("NATIVE-BINARY-PAYLOAD");

    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("is a no-op when entry names are already clean", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "appxnorm-"));
    const input = path.join(dir, "in.appx");
    const output = path.join(dir, "out.appx");

    const clean = "app/resources/app.asar.unpacked/node_modules/@nut-tree/native.node";
    makeFakeAppx(input, clean, clean);

    const stdout = execFileSync(process.execPath, [SCRIPT, input, output], {
      timeout: 120000,
      encoding: "utf8",
    });
    expect(stdout).toMatch(/nothing to fix/);
    expect(fs.existsSync(output)).toBe(true);

    fs.rmSync(dir, { recursive: true, force: true });
  });
});
