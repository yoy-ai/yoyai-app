/**
 * safe-path — behaviour pins for the single containment check.
 *
 * Each test corresponds to a real escape technique, not a hypothetical: relative traversal,
 * absolute injection, prefix confusion (`/root/foobar` vs `/root/foo`), symlink escape, and NUL
 * truncation. If any of these regress, every migrated call site regresses with it.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { createRequire } from "module";

const require_ = createRequire(import.meta.url);
const { resolveWithin, isWithin, checkWithin, SafePathError } = require_("../../security/safe-path.js");

let root;
let outside;

beforeAll(() => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "safepath-"));
  root = path.join(base, "root");
  outside = path.join(base, "outside");
  fs.mkdirSync(root, { recursive: true });
  fs.mkdirSync(path.join(root, "sub"), { recursive: true });
  fs.mkdirSync(outside, { recursive: true });
  fs.writeFileSync(path.join(root, "sub", "file.txt"), "ok");
  fs.writeFileSync(path.join(outside, "secret.txt"), "no");
  // a link inside the root that points outside it — the case a string check misses
  fs.symlinkSync(outside, path.join(root, "escape-link"));
});

afterAll(() => {
  try {
    fs.rmSync(path.dirname(root), { recursive: true, force: true });
  } catch {
    /* best effort */
  }
});

describe("safe-path containment", () => {
  it("accepts a nested relative path", () => {
    expect(resolveWithin(root, "sub/file.txt")).toBe(path.join(root, "sub", "file.txt"));
  });

  it("rejects relative traversal", () => {
    expect(() => resolveWithin(root, "../../etc/passwd")).toThrow(SafePathError);
  });

  it("rejects an absolute path by default", () => {
    expect(() => resolveWithin(root, "/etc/passwd")).toThrow(SafePathError);
  });

  it("allows an absolute path only when it stays inside and the caller opts in", () => {
    const inside = path.join(root, "sub", "file.txt");
    expect(resolveWithin(root, inside, { allowAbsolute: true })).toBe(inside);
    expect(() => resolveWithin(root, "/etc/passwd", { allowAbsolute: true })).toThrow(SafePathError);
  });

  it("is not fooled by a shared prefix (root/foo vs root/foobar)", () => {
    const sibling = root + "bar";
    expect(isWithin(root, sibling)).toBe(false);
    expect(() => resolveWithin(root, "../" + path.basename(root) + "bar/x")).toThrow(SafePathError);
  });

  it("rejects a symlink that points outside the root when the target must exist", () => {
    // string-level containment says yes; realpath says no — this is the whole point
    expect(() => resolveWithin(root, "escape-link/secret.txt", { mustExist: true })).toThrow(SafePathError);
  });

  it("rejects NUL bytes", () => {
    expect(() => resolveWithin(root, "sub/file\0.txt")).toThrow(SafePathError);
  });

  it("reports a specific error code so callers can distinguish refusal from a bug", () => {
    try {
      resolveWithin(root, "../x");
      throw new Error("should have thrown");
    } catch (e) {
      expect(e).toBeInstanceOf(SafePathError);
      expect(e.code).toBe("ESAFEPATH");
    }
  });

  it("checkWithin returns a boolean instead of throwing", () => {
    expect(checkWithin(root, "sub/file.txt")).toBe(true);
    expect(checkWithin(root, "../escape")).toBe(false);
  });

  it("requires an absolute root rather than guessing the cwd", () => {
    expect(() => resolveWithin("root", "x")).toThrow(SafePathError);
  });
});
