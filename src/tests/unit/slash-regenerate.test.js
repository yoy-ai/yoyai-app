/**
 * slash-regenerate.test.js
 *
 * WHY (#83, measured 2026-11-22 on :9240 b8c95923b): a full-DOM sweep found NO Regenerate control anywhere, and no slash
 * equivalent either. A user with a wrong answer had to retype the question — which creates a new turn with the bad answer
 * still in context, so the retyped question is measured against its own failure.
 *
 * This pins the escape hatch: /regenerate (and /retry) re-run the previous user question by putting its text back on
 * messageData and returning `{ handled: false }` so the NORMAL pipeline runs it. It must never answer with a canned
 * string of its own unless there is nothing to regenerate.
 */
import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";

const nodeRequire = createRequire(import.meta.url);
const REPO = path.resolve(__dirname, "../../..");
const SRC = path.join(REPO, "src/chatroom/relay-slash-command-table.js");
const src = fs.readFileSync(SRC, "utf8");

describe("slash /regenerate", () => {
  it("is registered under both spellings", () => {
    expect(src).toMatch(/name:\s*"regenerate",\s*match:\s*\["\/regenerate",\s*"\/retry"\]/);
  });

  it("falls through to the AI pipeline instead of answering itself", () => {
    const body = src.slice(src.indexOf("_slashRegenerate = async function"));
    const fn = body.slice(0, body.indexOf("\n  };"));
    expect(fn).toMatch(/return\s*\{\s*handled:\s*false\s*\}/);
    // The happy path must not fabricate an assistant reply.
    expect(fn).not.toMatch(/_respond\(this, channelName, "✅/);
  });

  it("puts the previous user text back on the message", () => {
    const fn = src.slice(src.indexOf("_slashRegenerate = async function"));
    expect(fn.slice(0, 2000)).toMatch(/messageData\.text\s*=\s*last/);
    expect(fn.slice(0, 2000)).toMatch(/_isRegenerate\s*=\s*true/);
  });

  it("says so when there is nothing to regenerate", () => {
    const fn = src.slice(src.indexOf("_slashRegenerate = async function"));
    expect(fn.slice(0, 2500)).toMatch(/Nothing to regenerate/);
  });
});
