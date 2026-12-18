/**
 * _relay-image-roundtrip-electron-main.cjs — Electron main-process entry that MEASURES the relay encoder.
 *
 * Design note (why this is not a test runner): the first version of this harness called node:test's run()
 * inside the Electron main process and awaited its "end" event. Electron printed its banner and then sat
 * there forever (two orphaned Electron processes had to be killed). node:test's runner does not complete
 * inside an Electron main process, so this file does the measurement itself and exits explicitly.
 *
 * Flow: app ready -> call the REAL preprocessImage() with real nativeImage -> print one MEASURE line per
 * case -> app.exit(0 when the product meets the contract, 1 when it does not, 2 on a harness error).
 */
const { app, nativeImage } = require("electron");
const path = require("path");

if (!app || !nativeImage) {
  console.error("[roundtrip-main] Electron API missing — not running inside Electron");
  process.exit(2);
}

app.disableHardwareAcceleration();

const PNG_SENTINEL = "ATTACH-SENTINEL-7788";

function crc32(buf) {
  let c = ~0;
  for (const b of buf) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (~c) >>> 0;
}

function buildPngWithSentinel(sentinel, W, H) {
  const zlib = require("zlib");
  const raw = Buffer.concat(Array.from({ length: H }, () => Buffer.concat([Buffer.from([0]), Buffer.alloc(W * 3, 0x33)])));
  const chunk = (tag, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(tag, "ascii"), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32 ? zlib.crc32(body) : crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(W, 0);
  ihdr.writeUInt32BE(H, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("tEXt", Buffer.from("Comment\x00" + sentinel, "latin1")),
    chunk("IDAT", zlib.deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

function describe(dataUri, label, inputBuf) {
  const buf = Buffer.from(String(dataUri).split(",")[1] || "", "base64");
  const size = nativeImage.createFromBuffer(buf).getSize();
  return (
    "MEASURE " + label +
    " | mime=" + String(dataUri).slice(5).split(";")[0] +
    " | inBytes=" + inputBuf.length + " outBytes=" + buf.length +
    " | outSize=" + size.width + "x" + size.height +
    " | identicalBytes=" + buf.equals(inputBuf) +
    " | sentinelSurvives=" + buf.includes(Buffer.from(PNG_SENTINEL, "latin1"))
  );
}

async function measure() {
  const results = [];
  const { preprocessImage } = require(path.join(__dirname, "../src/chatroom/relay-asset-helpers"));

  // M1: a PNG under any sane ceiling must come back byte-for-byte.
  const smallPng = buildPngWithSentinel(PNG_SENTINEL, 64, 64);
  const m1 = await preprocessImage("data:image/png;base64," + smallPng.toString("base64"));
  console.log(describe(m1, "M1 png 64x64", smallPng));
  results.push(["R1 small PNG unchanged", m1 === "data:image/png;base64," + smallPng.toString("base64")]);

  // M2: a real JPEG under any sane ceiling must keep its bytes.
  const smallJpeg = nativeImage.createFromBuffer(smallPng).toJPEG(92);
  const m2 = await preprocessImage("data:image/jpeg;base64," + smallJpeg.toString("base64"));
  console.log(describe(m2, "M2 jpeg 64x64", smallJpeg));
  results.push(["R1b small JPEG unchanged", m2 === "data:image/jpeg;base64," + smallJpeg.toString("base64")]);

  // M3: an oversized PNG may be downscaled, but to 1568 on the long edge, not 512.
  const bigPng = nativeImage.createFromBuffer(buildPngWithSentinel(PNG_SENTINEL, 2400, 1200)).toPNG();
  const m3 = await preprocessImage("data:image/png;base64," + bigPng.toString("base64"));
  console.log(describe(m3, "M3 png 2400x1200", bigPng));
  const m3size = nativeImage.createFromBuffer(Buffer.from(m3.split(",")[1], "base64")).getSize();
  results.push(["R2 oversized PNG -> long edge 1568", m3size.width === 1568 && m3size.height === 784]);
  results.push(["R3 oversized PNG stays PNG", /^data:image\/png;base64,/.test(m3)]);

  return results;
}

// A watchdog so a stuck measurement can never leave an Electron process behind again.
const watchdog = setTimeout(() => {
  console.log("MEASURE watchdog | fired=1 | harness did not finish in 40s");
  app.exit(2);
}, 40000);

app.whenReady().then(async () => {
  console.log("[roundtrip-main] electron " + process.versions.electron + " nativeImage=" + typeof nativeImage);
  let code = 2;
  try {
    const results = await measure();
    let failed = 0;
    for (const [name, ok] of results) {
      if (!ok) failed++;
      console.log((ok ? "PASS " : "FAIL ") + name);
    }
    console.log("SUMMARY pass=" + (results.length - failed) + " fail=" + failed);
    code = failed === 0 ? 0 : 1;
  } catch (e) {
    console.error("[roundtrip-main] measurement threw:", e && e.stack ? e.stack.split("\n").slice(0, 3).join(" | ") : e);
    code = 2;
  }
  clearTimeout(watchdog);
  app.exit(code);
});
