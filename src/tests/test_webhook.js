// Quick test: Does the webhook server start and respond?
// Exits non-zero when any check fails, so this cannot fail open.
const { WebhookServer } = require("../webhooks");

let failures = 0;
// Single owner for "show what we got": call sites pass the value they got,
// not a hand-built "got ..." string.
const preview = (value) => (typeof value === "string" ? value : JSON.stringify(value)).substring(0, 80);
const check = (name, cond, value) => {
  if (cond) {
    console.log("PASS " + name);
  } else {
    failures++;
    console.log("FAIL " + name + (value === undefined ? "" : " (got " + preview(value) + ")"));
  }
};

const server = new WebhookServer();

server.registerHandler("/whatsapp", async (body) => {
  console.log("[Test] WhatsApp webhook received:", preview(body));
  return { success: true };
});

(async () => {
  try {
    // The port must be read back from the server, never hardcoded. start() is the
    // single owner of "wait until LISTENing": it resolves on listen and rejects
    // with the explicit EADDRINUSE next step, so there is nothing to poll here.
    await server.start();
    const base = "http://127.0.0.1:" + server.port;
    console.log("[Test] Using port " + server.port);

    // Health
    const health = await fetch(base + "/health");
    const hData = await health.json();
    check("health status ok", hData.status === "ok", hData);

    // WhatsApp verification echoes the challenge
    const verify = await fetch(
      base + "/whatsapp?hub.mode=subscribe&hub.verify_token=yoy_webhook_verify&hub.challenge=test123",
    );
    const vText = await verify.text();
    check("whatsapp verification echoes challenge", vText === "test123", vText);

    // WhatsApp POST reaches the registered handler
    const post = await fetch(base + "/whatsapp", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        entry: [
          {
            changes: [
              { value: { messages: [{ from: "61400000000", text: { body: "Hello from test!" }, id: "test123" }] } },
            ],
          },
        ],
      }),
    });
    const pData = await post.json();
    check("whatsapp POST handled", pData.success === true, pData);
  } catch (e) {
    check("test error", false, e.message); // one failure-recording owner
  } finally {
    await server.stop(); // release the port before the loop drains
  }

  console.log(failures === 0 ? "RESULT: all webhook checks passed" : "RESULT: " + failures + " check(s) failed");
  // Do NOT call process.exit() while server.close() is still unwinding: on
  // Windows that trips a libuv assertion (!(handle->flags & UV_HANDLE_CLOSING))
  // and reports a bogus crash exit code. Set the code and let the loop drain.
  process.exitCode = failures === 0 ? 0 : 1;
})();
