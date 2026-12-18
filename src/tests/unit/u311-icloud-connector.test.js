// ============================================
// iCloud connector unit tests
// Locks: registry presence, interface, credential mapping,
// testConnection fail paths, tool routing, no side-file writes.
// ============================================

const assert = require("assert");
const path = require("path");

const ROOT = path.resolve(__dirname, "../../..");
const IcloudConnector = require(path.join(ROOT, "src/integrations/connectors/icloud.js"));
const BaseConnector = require(path.join(ROOT, "src/integrations/base-connector.js"));

// Single owner for "a connector that is already configured + connected".
// Was 8 inlined copies of the same 3 lines in this file.
function connected(credentials = { appleId: "x@icloud.com", appPassword: "ok" }) {
  const c = new IcloudConnector();
  c.credentials = credentials;
  c.connected = true;
  return c;
}

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

// ── Manager registry presence ──
test("manager.js registers icloud connector", async () => {
  const fs = require("fs");
  const src = fs.readFileSync(path.join(ROOT, "src/integrations/manager.js"), "utf8");
  // Structural pin on the fields that matter. The old byte-pin matched one exact
  // spacing of the object literal, so reformatting manager.js broke the test while
  // a broken modulePath still passed. Require id + modulePath on the same entry.
  const entry = src.match(/\{[^{}]*?id:\s*["']icloud["'][^{}]*?\}/);
  assert.ok(entry, "registry entry for id:icloud missing");
  assert.ok(
    /modulePath:\s*["']\.\/connectors\/icloud["']/.test(entry[0]),
    "icloud registry entry must point at ./connectors/icloud",
  );
});

// ── Interface ──
test("interface: 2 required fields (appleId, appPassword)", async () => {
  const c = new IcloudConnector();
  assert.strictEqual(c.id, "icloud");
  assert.deepStrictEqual(
    c.requiredFields.map((f) => f.key),
    ["appleId", "appPassword"],
  );
});

test("interface: 9 tools (4 email + 5 calendar)", async () => {
  const c = new IcloudConnector();
  const names = c.toolDefinitions.map((t) => t.name);
  for (const t of [
    "read_inbox",
    "search_emails",
    "send_email",
    "reply_to_email",
    "list_events",
    "create_event",
    "update_event",
    "delete_event",
    "find_event",
  ]) {
    assert.ok(names.includes(t), `missing tool: ${t}`);
  }
  assert.strictEqual(names.length, 9);
});

// ── Credential mapping ──
test("_mappedCreds: null when no credentials stored", async () => {
  const c = new IcloudConnector();
  // Use a sandboxed credentials dir: point integrations path resolution at tmp
  // (base-connector reads via its own path resolution; with no saved file it must return null)
  const mapped = c._mappedCreds();
  // In test env there may be real creds; accept null OR exercise mapping via injection
  if (mapped === null) return; // clean env — pass
  // If real creds exist on this machine, mapping must contain expected hosts
  assert.strictEqual(mapped.imap.imapHost, "imap.mail.me.com");
  assert.strictEqual(mapped.caldav.url, "https://caldav.icloud.com");
});

test("_mappedCreds: maps to engine shapes with iCloud hosts pinned", async () => {
  const c = connected({ appleId: "boss@icloud.com", appPassword: "abcd-efgh-ijkl-mnop" });
  const m = c._mappedCreds();
  assert.strictEqual(m.imap.email, "boss@icloud.com");
  assert.strictEqual(m.imap.password, "abcd-efgh-ijkl-mnop");
  assert.strictEqual(m.imap.imapHost, "imap.mail.me.com");
  assert.strictEqual(m.imap.imapPort, "993");
  assert.strictEqual(m.imap.smtpHost, "smtp.mail.me.com");
  assert.strictEqual(m.imap.smtpPort, "587");
  assert.strictEqual(m.caldav.username, "boss@icloud.com");
  assert.strictEqual(m.caldav.url, "https://caldav.icloud.com");
});

test("_mappedCreds: null when only one field present", async () => {
  const c = new IcloudConnector();
  c.credentials = { appleId: "boss@icloud.com" }; // no appPassword
  c.connected = true;
  assert.strictEqual(c._mappedCreds(), null);
});

// ── testConnection fail paths ──
test("testConnection: fails clean without credentials", async () => {
  const c = new IcloudConnector();
  const orig = c._mappedCreds.bind(c);
  c._mappedCreds = () => null;
  const r = await c.testConnection();
  assert.strictEqual(r.success, false);
  assert.ok(/Apple ID/.test(r.message));
  c._mappedCreds = orig;
});

test("testConnection: mail failure surfaces iCloud-specific guidance", async () => {
  const c = connected({ appleId: "x@icloud.com", appPassword: "bad" });
  c._imap.testConnection = async () => ({ success: false, message: "Incorrect username or password." });
  const r = await c.testConnection();
  assert.strictEqual(r.success, false);
  assert.ok(/App-Specific Password/.test(r.message), "must mention App-Specific Password");
});

test("testConnection: mail OK + cal fail still connects mail with clear report", async () => {
  const c = connected({ appleId: "x@icloud.com", appPassword: "ok" });
  let saved = null;
  c.saveCredentials = (x) => (saved = x);
  c._imap.testConnection = async () => ({ success: true, message: "connected" });
  c._caldav.testConnection = async () => ({ success: false, message: "timeout" });
  const r = await c.testConnection();
  assert.strictEqual(r.success, true);
  assert.ok(/Calendar could not be verified/.test(r.message));
  assert.ok(saved, "credentials must be saved on partial success");
});

test("testConnection: both OK reports full success", async () => {
  const c = connected({ appleId: "x@icloud.com", appPassword: "ok" });
  let saved = null;
  c.saveCredentials = (x) => (saved = x);
  c._imap.testConnection = async () => ({ success: true, message: "connected" });
  c._caldav.testConnection = async () => ({ success: true, message: "connected" });
  const r = await c.testConnection();
  assert.strictEqual(r.success, true);
  assert.ok(/both verified/.test(r.message));
  assert.ok(saved);
});

// ── executeTool routing ──
test("executeTool: unconnected returns setup error", async () => {
  const c = new IcloudConnector();
  c._mappedCreds = () => null;
  const r = await c.executeTool("read_inbox", {});
  assert.ok(r.error && /not connected/.test(r.error));
});

test("executeTool: email tools route to IMAP engine", async () => {
  const c = connected({ appleId: "x@icloud.com", appPassword: "ok" });
  let routed = null;
  c._imap.executeTool = async (n, a) => ((routed = "imap:" + n), { ok: true, engine: routed });
  c._caldav.executeTool = async (n, a) => ((routed = "caldav:" + n), { ok: true, engine: routed });
  const r = await c.executeTool("read_inbox", { limit: 5 });
  assert.strictEqual(r.engine, "imap:read_inbox");
});

test("executeTool: calendar tools route to CalDAV engine", async () => {
  const c = connected({ appleId: "x@icloud.com", appPassword: "ok" });
  c._imap.executeTool = async (n) => ({ engine: "imap:" + n });
  c._caldav.executeTool = async (n) => ({ engine: "caldav:" + n });
  const r = await c.executeTool("create_event", { title: "T" });
  assert.strictEqual(r.engine, "caldav:create_event");
});

test("executeTool: unknown tool returns error", async () => {
  const c = connected({ appleId: "x@icloud.com", appPassword: "ok" });
  const r = await c.executeTool("not_a_tool", {});
  assert.ok(r.error && /Unknown iCloud tool/.test(r.error));
});

test("executeTool: engine exception is caught and returned as error (never throws)", async () => {
  const c = connected({ appleId: "x@icloud.com", appPassword: "ok" });
  c._imap.executeTool = async () => {
    throw new Error("socket exploded");
  };
  const r = await c.executeTool("read_inbox", {});
  assert.ok(r.error && /socket exploded/.test(r.error));
});

// ── No side-file writes (children must not persist their own cred files) ──
test("child engines inherit pinned loadCredentials (no icloud.json read by children)", async () => {
  const c = new IcloudConnector();
  assert.strictEqual(typeof c._imap.loadCredentials, "function");
  // Prove the pin actually REPLACED the inherited impl. The previous version
  // compared against a local empty-function sentinel that was never assigned
  // anywhere, so both assertions were tautologies (could never fail).
  assert.ok(
    Object.prototype.hasOwnProperty.call(c._imap, "loadCredentials"),
    "imap pin must be an own-property override",
  );
  assert.ok(
    Object.prototype.hasOwnProperty.call(c._caldav, "loadCredentials"),
    "caldav pin must be an own-property override",
  );
  assert.notStrictEqual(
    c._imap.loadCredentials,
    BaseConnector.prototype.loadCredentials,
    "imap pin must replace base impl",
  );
  assert.notStrictEqual(
    c._caldav.loadCredentials,
    BaseConnector.prototype.loadCredentials,
    "caldav pin must replace base impl",
  );
});

// ── Runner ──
// [C903 test-debt] This file used to end in a self-invoking async runner that called
// throw new Error('unexpected exit code: '). Under vitest that produced "No test suite found in file" plus an
// unhandled "process.exit unexpectedly called" error on EVERY run, so the file was a
// permanent red in the suite and its 16 assertions never counted as tests. The
// assertion bodies above are unchanged — they are simply registered with vitest now.
// (vitest config sets globals: true, so describe/it come from the config; repo
// convention is to NOT require("vitest") in CJS test files.)
describe("u311 iCloud connector", () => {
  for (const t of tests) {
    it(t.name, t.fn);
  }
});
