// R16 pass 2 — delivery truth contract (F001/F002)
// Locks: photo API-reject → document fallback; >10MB photo → document (not skip);
// document resolve(false) must NOT set delivered flag; failure notice helper exists.
const fs = require("fs");
const path = require("path");
const os = require("os");

test("R16-F001: photo false → document fallback + delivered flag only on true success", () => {
  const src =
    fs.readFileSync(path.join(process.cwd(), "src/chatroom/relay.js"), "utf8") +
    fs.readFileSync(path.join(process.cwd(), "src/chatroom/relay-yar-delivery-wiring.js"), "utf8") +
    fs.readFileSync(
      path.join(process.cwd(), "src/chatroom/relay-richcard-persistence.js"),
      "utf8",
    ) /* AME C634 re-base: trio moved to part */; // AME C86 re-base: Telegram photo/document delivery truths migrated to part (d17 precedent)
  // The photo path must check the return value (_phOk) and fall back to document
  if (!src.includes("const _phOk = await this.telegramRef")) throw new Error("photo return-value check missing");
  if (!src.includes("falling back to document send")) throw new Error("photo→document fallback missing");
  // delivered flag must only be set inside a truthy branch, not unconditionally in .then()
  if (/\.then\(\(\)\s*=>\s*\{\s*this\._telegramFileDelivered\s*=\s*true;?\s*\}\s*\)/.test(src))
    throw new Error("fake-success .then(()=>delivered=true) pattern still present (resolve(false) runs .then too)");
});

test("R16-F002: >10MB photo sends as document instead of silently skipping", () => {
  const src =
    fs.readFileSync(path.join(process.cwd(), "src/chatroom/relay.js"), "utf8") +
    fs.readFileSync(path.join(process.cwd(), "src/chatroom/relay-yar-delivery-wiring.js"), "utf8") +
    fs.readFileSync(
      path.join(process.cwd(), "src/chatroom/relay-richcard-persistence.js"),
      "utf8",
    ) /* AME C634 re-base: trio moved to part */; // AME C86 re-base: Telegram photo/document delivery truths migrated to part (d17 precedent)
  if (!src.includes("sending as document (≤50MB)")) throw new Error(">10MB photo→document fallback missing");
  if (!src.includes("const _bigOk = await this.telegramRef")) throw new Error(">10MB path does not send document");
});

test("R16-F001b: document path checks return value before setting delivered flag", () => {
  const src =
    fs.readFileSync(path.join(process.cwd(), "src/chatroom/relay.js"), "utf8") +
    fs.readFileSync(path.join(process.cwd(), "src/chatroom/relay-yar-delivery-wiring.js"), "utf8") +
    fs.readFileSync(
      path.join(process.cwd(), "src/chatroom/relay-richcard-persistence.js"),
      "utf8",
    ) /* AME C634 re-base: trio moved to part */; // AME C86 re-base: Telegram photo/document delivery truths migrated to part (d17 precedent)
  if (!src.includes("const _docOk2 = await this.telegramRef")) throw new Error("document return-value check missing");
  if (!/if\s*\(_docOk2\)\s*this\._telegramFileDelivered\s*=\s*true;/.test(src))
    throw new Error("delivered flag not gated on truthy return");
});

test("R16: delivery-failure notice helper exists (honest status, never throws)", () => {
  const src =
    fs.readFileSync(path.join(process.cwd(), "src/chatroom/relay.js"), "utf8") +
    fs.readFileSync(path.join(process.cwd(), "src/chatroom/relay-yar-delivery-wiring.js"), "utf8") +
    fs.readFileSync(
      path.join(process.cwd(), "src/chatroom/relay-richcard-persistence.js"),
      "utf8",
    ) /* AME C634 re-base: trio moved to part */; // AME C86 re-base: Telegram photo/document delivery truths migrated to part (d17 precedent)
  if (!src.includes("_notifyDeliveryFailure")) throw new Error("failure notice helper missing");
  if (!/async function|async _notifyDeliveryFailure|prototype\._notifyDeliveryFailure\s*=\s*async function/.test(src))
    throw new Error("helper must be async");
  // Helper must reference the saved path so the user knows where the file lives
  const helperIdx = src.indexOf("_notifyDeliveryFailure = async function");
  const body = src.slice(helperIdx, helperIdx + 1200);
  if (!body.includes("saved locally at")) throw new Error("helper must tell user the local path");
  if (!body.includes("telegramRef?.send")) throw new Error("helper must attempt a Telegram text notice");
});

test("R16: relay.js parses clean (no syntax debris from patches)", () => {
  const { execSync } = require("child_process");
  execSync("node --check src/chatroom/relay.js", { cwd: process.cwd(), stdio: "pipe" });
});
