// yoy-link-room-token.js - [W310 u2] HMAC-derived room tokens
// Created 2026-11-02. Why a module: same lesson as W306 output-delivery-registry —
// security-critical derivation belongs in a pure, independently-testable unit,
// not inline in the ~987-line handler (which is also partially byte-pinned).
//
// What this changes: relay room tokens used to be bare crypto.randomBytes(9) —
// unstructured, unverifiable, unrevocable. Now every NEW room token is
// HMAC-SHA256(masterSecret, seq), so the desktop can (a) verify any token it
// minted (tamper-evident), and (b) kill every HMAC room at once by rotating
// the master secret (the unit3 "Revoke all invites" hook). Legacy random
// tokens (no ".") stay valid and verify as {legacy:true} — zero breaking
// change: phones and the relay treat the token as an opaque string either way.
//
// Token shape:  y<seq-b36>.<tag-32hex>   e.g. ymcmxxxxx.9f86d081884c7d65...
//   seq = Date.now().toString(36) + per-process counter → unique even when
//         two invites mint in the same millisecond
//   tag = first 32 hex chars of HMAC-SHA256(secret, seq) — 128-bit tag,
//         ample against room-name forgery, URL-safe (the relay uses the token
//         as a URL path segment)

const crypto = require("crypto");

const SECRET_RE = /^[0-9a-f]{64}$/;

/** Mint a fresh 256-bit master secret (hex). One per desktop install. */
function mintSecret() {
  return crypto.randomBytes(32).toString("hex");
}

let _counter = 0;

/** Derive a new verifiable room token from the master secret. */
function deriveRoomToken(secret) {
  if (typeof secret !== "string" || !SECRET_RE.test(secret)) {
    throw new Error("deriveRoomToken: secret must be 64-char hex");
  }
  const seq = Date.now().toString(36) + (_counter++).toString(36);
  const tag = crypto
    .createHmac("sha256", secret)
    .update(seq, "utf8")
    .digest("hex")
    .slice(0, 32);
  return `y${seq}.${tag}`;
}

/**
 * Verify a room token against the master secret.
 *   {legacy: true}          — pre-W310 bare-random token (no "."): valid, not verifiable
 *   {valid: false}          — malformed or HMAC mismatch (tampered / rotated secret)
 *   {valid: true, seq}      — minted by this secret, unmodified
 * timingSafeEqual (length-guarded) so a tampered tag can never throw.
 */
function verifyRoomToken(secret, token) {
  const t = String(token || "");
  const dot = t.indexOf(".");
  if (dot === -1) return { legacy: true };
  if (t.charCodeAt(0) !== 121 /* 'y' */) return { valid: false };
  const seq = t.slice(1, dot);
  const tag = t.slice(dot + 1);
  if (!seq || !/^[0-9a-f]{32}$/.test(tag)) return { valid: false };
  const expected = crypto
    .createHmac("sha256", secret)
    .update(seq, "utf8")
    .digest("hex")
    .slice(0, 32);
  const a = Buffer.from(tag, "hex");
  const b = Buffer.from(expected, "hex");
  const valid = a.length === b.length && crypto.timingSafeEqual(a, b);
  return { valid, seq };
}

/**
 * Rotate the master secret. Every HMAC token derived from the old secret
 * instantly stops verifying — one switch revokes the whole estate of
 * HMAC rooms (unit3 "Revoke all invites" button calls this).
 */
function rotateSecret() {
  return { secret: mintSecret() };
}

module.exports = { mintSecret, deriveRoomToken, verifyRoomToken, rotateSecret, SECRET_RE };
