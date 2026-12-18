/**
 * a2-keys-mask-single-owner.test.js
 *
 * WHY (ledger A2 settings:key-list-shows-masked-tail, sealed FAIL 2026-11-23T04:21):
 * /keys advertises "Show API keys (masked)" (index-inline-1.js:555), but the debt 7.5
 * byte-verbatim lift of _slashKeys resurrected the PRE-2026-10-29 mask
 * `substring(0,8) + "..." + substring(len-4)` — leaking the first 8 chars of every
 * configured key into chat output (transcripts persist locally and may bridge to
 * Telegram). _slashNextkey already used the hardened "•••• (configured)" form, so two
 * implementations of the same mechanism diverged.
 *
 * This pin enforces the single-owner fix:
 *   1. exactly ONE mask owner (maskKey) exists in the slash table;
 *   2. both /keys and /nextkey route through it;
 *   3. no substring key-masking expression survives anywhere in the file
 *      (a future re-lift cannot resurrect the leak without turning this red).
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(__dirname, "../../..");
const SRC = path.join(REPO, "src/chatroom/relay-slash-command-table.js");
const src = fs.readFileSync(SRC, "utf8");

// proto-method body: ends at "\n  };" (two-space close)
const fnBody = (marker) => {
  const at = src.indexOf(marker);
  if (at < 0) return "";
  const body = src.slice(at);
  const end = body.indexOf("\n  };");
  return end < 0 ? body : body.slice(0, end);
};

// top-level function body: ends at "\n}" (column-0 close)
const fnBodyTop = (marker) => {
  const at = src.indexOf(marker);
  if (at < 0) return "";
  const body = src.slice(at);
  const end = body.indexOf("\n}");
  return end < 0 ? body : body.slice(0, end);
};

describe("keys mask single owner (A2 key-list-shows-masked-tail)", () => {
  it("has exactly one maskKey owner and it never emits key material", () => {
    expect(src.match(/function maskKey\(/g)?.length).toBe(1);
    const owner = fnBodyTop("function maskKey(");
    expect(owner).toMatch(/"•••• \(configured\)"/);
    expect(owner).not.toMatch(/substring|slice/);
  });

  it("/keys routes through maskKey and leaks no head/tail", () => {
    const keys = fnBody("proto._slashKeys = async function");
    expect(keys).toMatch(/maskKey\(/);
    expect(keys).not.toMatch(/\.substring\(/);
  });

  it("/nextkey routes through the same owner", () => {
    const next = fnBody("proto._slashNextkey = async function");
    expect(next).toMatch(/maskKey\(/);
    // no inline duplicate mask literal at a call-site
    expect(next).not.toMatch(/=\s*k\.key\s*\?/);
  });

  it("no substring mask expression survives anywhere in the table", () => {
    expect(src).not.toMatch(/key\.substring\(0,\s*8\)/);
    expect(src).not.toMatch(/apiKey\.substring\(0,\s*8\)/);
  });
});
