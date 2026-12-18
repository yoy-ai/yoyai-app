// login-is-not-a-dead-end.test.js — a local user must never be trapped on the sign-in page.
//
// WHY (2026-11-27): Boss's decision — "唔 login 都可以用到 chat room 暫時咁定先". The page carried
// the comment "Skip removed: all users must create account for tracking", so anyone who landed on
// login.html had NO way back to the chat. Two live fleet instances (Fay, Eric) sat on exactly this
// page for hours with no #message-input in the DOM — the wall is real, not theoretical.
//
// YOY runs on the user's own machine, so the account is an optional extra (sync/billing later), never
// a prerequisite to talk to your own agent. This pins one clickable route back to index.html.

import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(__dirname, "..", "..", "..");
const LOGIN = fs.readFileSync(path.join(ROOT, "src/renderer/login.html"), "utf8");

describe("sign-in page is optional, not a wall", () => {
  it("offers a route back to the chat", () => {
    expect(LOGIN).toMatch(/id="continue-without-account"/);
    const at = LOGIN.indexOf('id="continue-without-account"');
    const tag = LOGIN.slice(at, LOGIN.indexOf(">", at) + 1);
    expect(tag).toContain("index.html");
  });

  it("says why it is safe, in plain words (no 'must create account')", () => {
    expect(LOGIN).not.toMatch(/all users must create account/i);
    const at = LOGIN.indexOf('id="continue-without-account"');
    const block = LOGIN.slice(at, at + 400);
    expect(block).toMatch(/without an account/i);
  });

  it("the skip path is visible, not hidden behind display:none", () => {
    const at = LOGIN.indexOf('id="continue-without-account"');
    const tag = LOGIN.slice(at, LOGIN.indexOf(">", at) + 1);
    expect(tag).not.toMatch(/display:\s*none/i);
  });
});
