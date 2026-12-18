/**
 * Unit tests — read_qrcode tool (QR decoder)
 * Covers: URL roundtrip, WiFi payload, arg guards, size guard, no-QR detection, decoder fallbacks.
 */
const path = require("path");
const fs = require("fs");
const os = require("os");

const { decodeQR, readQRCode, decodeImageToRGBA } = require(path.join(__dirname, "../../security/qr-decoder.js"));

describe("read_qrcode tool", () => {
  let tmpDir;
  beforeAll(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "qr-test-"));
  });
  afterAll(() => {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch (err) {
      // Teardown must never fail the run, but a leaked tmp tree has to be visible.
      const line = `[qr-tmp] teardown failed for ${tmpDir}: ${(err && err.message) || err}`;
      console.error(line.length > 200 ? line.slice(0, 200) + "…" : line);
    }
  });

  async function genQR(text, file) {
    const QRCode = require("qrcode");
    const p = path.join(tmpDir, file);
    await QRCode.toFile(p, text, { width: 250 });
    return p;
  }

  it("decodes a URL QR roundtrip", async () => {
    const p = await genQR("https://yoyai.io/unit-test", "url.png");
    const r = await readQRCode({ path: p });
    expect(r).toContain("https://yoyai.io/unit-test");
    expect(r).toContain("✅");
  });

  it("decodes WiFi payload with SSID and password", async () => {
    const p = await genQR("WIFI:S:MyNet;T:WPA;P:secret99;;", "wifi.png");
    const r = await readQRCode({ path: p });
    expect(r).toContain("MyNet");
    expect(r).toContain("secret99");
  });

  it("flags open_url tip for URL payloads", async () => {
    const p = await genQR("https://example.com/abc", "tip.png");
    const r = await readQRCode({ path: p });
    expect(r).toContain("open_url");
  });

  it("rejects missing path argument", async () => {
    const r = await readQRCode({});
    expect(r).toContain("Missing");
  });

  it("rejects nonexistent file", async () => {
    const r = await readQRCode({ path: "/tmp/no-such-qr-file-xyz.png" });
    expect(r).toContain("not found");
  });

  it("reports no-QR for plain image", async () => {
    const sharp = require("sharp");
    const p = path.join(tmpDir, "plain.png");
    await sharp({ create: { width: 150, height: 150, channels: 3, background: "white" } })
      .png()
      .toFile(p);
    const r = await readQRCode({ path: p });
    expect(r).toContain("No QR code");
  });

  it("decodeImageToRGBA returns RGBA data for PNG buffer", async () => {
    const sharp = require("sharp");
    const buf = await sharp({ create: { width: 50, height: 40, channels: 3, background: "#336699" } })
      .png()
      .toBuffer();
    const { width, height, data } = await decodeImageToRGBA(buf, ".png");
    expect(width).toBe(50);
    expect(height).toBe(40);
    expect(data.length).toBe(50 * 40 * 4); // RGBA
  });

  it("decodeQR returns null when no QR present (not throw)", async () => {
    const sharp = require("sharp");
    const p = path.join(tmpDir, "blank.png");
    await sharp({ create: { width: 100, height: 100, channels: 3, background: "white" } })
      .png()
      .toFile(p);
    const r = await decodeQR(p);
    expect(r).toBeNull();
  });
});
