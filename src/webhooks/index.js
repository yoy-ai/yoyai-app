/**
 * YOY Webhook Server
 * Local HTTP server for receiving webhooks from WhatsApp, LINE, Messenger, etc.
 * Runs on localhost:3847, exposed via Cloudflare Tunnel at webhook.yoyai.io
 *
 * [Debt #7 2026-11-13] The port now has ONE owner: ChildLifecycle.
 * starting = binding, ready = LISTEN, stopping = unbind, EADDRINUSE = FAILED
 * immediately. The previous machinery (20×500ms same-port retry, bounded
 * relocation to port+1, silent give-up) let a dying generation and a fresh one
 * fight over the port until both crashed (Fay 2026-11-13 00:30, EADDRINUSE ×35
 * crash loop). Deleted in favour of fail-fast with an explicit next step.
 */

const http = require("http");
const logger = require("../runtime/logger.js");
const { ChildLifecycle, STATES } = require("../runtime/child-lifecycle.js");

// Single source of truth for the version reported by /health.
// Hardcoding it silently drifts from package.json (it was pinned at 1.5.129
// while the app shipped 1.6.1), so read it at load time and degrade safely.
let APP_VERSION = "unknown";
try {
  APP_VERSION = require("../../package.json").version || "unknown";
} catch (e) {
  // [W1109 §5] fail-open unchanged — but ops rely on /health "version" to spot
  // version drift, so a silent "unknown" would hide the real problem.
  console.warn('[Webhook] package.json unavailable — /health will report version "unknown":', e?.message || e);
  APP_VERSION = "unknown";
}

class WebhookServer {
  constructor(options = {}) {
    this.server = null;
    this.port = options.port || 3847; // HQ builds pass their own port; product uses default
    this.configuredPort = this.port; // the only port consumers know about
    this.handlers = new Map(); // path -> handler function

    // [Debt #7] Port lifecycle, single owner. Bind failure fails FAST — the
    // restart-overlap window (DupMainGuard retiring a stale main, ~8s) is the
    // SUPERVISOR's problem, not a reason for this server to sit in a retry
    // loop while both generations die.
    this.lifecycle = new ChildLifecycle({
      name: `webhook:${this.configuredPort}`,
      spawn: () => this._bind(),
      kill: () => this._unbind(),
      logger,
    });
  }

  // Register a webhook handler for a path
  // e.g., registerHandler('/whatsapp', whatsappHandler.handleWebhook)
  registerHandler(path, handler) {
    this.handlers.set(path, handler);
    logger.debug(`[Webhook] Registered handler: ${path}`);
  }

  /** Bind the configured port. Resolves on LISTEN, rejects on ANY error. */
  _bind() {
    return new Promise((resolve, reject) => {
      const server = this._makeServer();
      this.server = server;
      server.once("error", (e) => {
        // Fail fast, exactly once, with the code and the next step. No retry,
        // no relocation (relocation stranded every consumer on the configured
        // port — see P3-125 postmortem), no silent give-up.
        const err = new Error(
          e.code === "EADDRINUSE"
            ? `Port ${this.configuredPort} is already in use (EADDRINUSE). Another instance is holding it — free the port or let the previous generation exit fully, then restart. Not retrying.`
            : `Webhook server failed to bind port ${this.configuredPort}: ${e.message} (code ${e.code || "none"}). Not retrying.`,
        );
        err.code = e.code;
        this.server = null; // never listened — nothing to hold
        reject(err);
      });
      server.listen(this.port, "127.0.0.1", () => {
        // INFO, not debug: this is the only honest statement of where the
        // webhook lane actually lives, and it is what proves the port did not drift.
        console.log(`[Webhook] Listening on http://127.0.0.1:${this.port}`);
        resolve(server);
      });
    });
  }

  /** Unbind. Resolves when the port is actually released. */
  _unbind() {
    return new Promise((resolve) => {
      if (!this.server) return resolve();
      try {
        this.server.close(() => resolve());
      } catch (_) {
        /* cleanup: expected — close() throws ERR_SERVER_NOT_RUNNING when the
           handle never finished listening; there is nothing left to release */
        resolve();
      }
      this.server = null;
    });
  }

  // ── HTTP surface (unchanged behaviour) ────────────────────────────────
  _makeServer() {
    // Helper to safely end response - prevents EPIPE crashes
    const safeEnd = (res, data, statusCode = 200, contentType = "application/json") => {
      try {
        if (res.writableEnded || res.destroyed) return;
        res.writeHead(statusCode, { "Content-Type": contentType });
        res.end(data);
      } catch (e) {
        if (e.code !== "EPIPE" && e.code !== "ECONNRESET") {
          logger.debug("[Webhook] Response error:", e.code || e.message);
        }
      }
    };

    return http.createServer(async (req, res) => {
      // CORS headers
      res.setHeader("Access-Control-Allow-Origin", "*");
      res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
      res.setHeader("Access-Control-Allow-Headers", "Content-Type");

      if (req.method === "OPTIONS") {
        safeEnd(res, "", 200);
        return;
      }

      // Health check
      if (req.url === "/" || req.url === "/health") {
        safeEnd(
          res,
          JSON.stringify({ status: "ok", app: "YOY AI Agent", version: APP_VERSION }),
          200,
          "application/json",
        );
        return;
      }

      // WhatsApp webhook verification (GET request with hub.verify_token)
      if (req.method === "GET" && req.url.startsWith("/whatsapp")) {
        const url = new URL(req.url, `http://localhost:${this.port}`);
        const mode = url.searchParams.get("hub.mode");
        const token = url.searchParams.get("hub.verify_token");
        const challenge = url.searchParams.get("hub.challenge");

        if (mode === "subscribe" && token === "yoy_webhook_verify") {
          logger.debug("[Webhook] WhatsApp verification successful");
          safeEnd(res, challenge, 200, "text/plain");
          return;
        }
      }

      // Parse body for POST requests
      if (req.method === "POST") {
        let body = "";
        let bodyTooLarge = false;
        req.on("data", (chunk) => {
          body += chunk.toString();
          if (!bodyTooLarge && body.length > 1024 * 1024) {
            bodyTooLarge = true;
            safeEnd(res, JSON.stringify({ error: "Payload too large (1MB limit)" }), 413);
            req.destroy(); // stop reading — unbounded body = DoS surface
          }
        });
        req.on("end", async () => {
          if (bodyTooLarge) return;
          try {
            const parsed = JSON.parse(body);
            const path = req.url.split("?")[0]; // Strip query params

            // Find matching handler
            const handler = this.handlers.get(path);
            if (handler) {
              logger.debug(`[Webhook] ${path} received payload`);
              const result = await handler(parsed);
              safeEnd(res, JSON.stringify(result || { success: true }));
            } else {
              logger.debug(`[Webhook] No handler for ${path}`);
              safeEnd(res, JSON.stringify({ error: "No handler for " + path }), 404);
            }
          } catch (e) {
            console.error("[Webhook] Parse error:", e.message);
            safeEnd(res, JSON.stringify({ error: "Invalid JSON" }), 400);
          }
        });
        return;
      }

      // 404 for everything else
      safeEnd(res, JSON.stringify({ error: "Not found" }), 404);
    });
  }

  // ── lifecycle API ──────────────────────────────────────────────────────
  /**
   * Start (bind) the webhook server. Single-flight: concurrent callers ride
   * the SAME bind attempt (ChildLifecycle guarantee — a second `new
   * WebhookServer` on the same port gets an immediate EADDRINUSE failure, it
   * does not wait and does not relocate).
   * @returns {Promise<http.Server>} resolves when LISTENing
   * @throws {Error} immediately on bind failure, with an explicit next step
   */
  async start() {
    // [Debt #7 fix, 2026-11-13] Single-flight at the WebhookServer layer:
    // ChildLifecycle.start() during STARTING returns `this.handle` (null until
    // spawn resolves) — a concurrent second start() would see null and misreport
    // bind failure. The lifecycle single-flight contract ("returns existing
    // handle") only holds once READY. So the server rides the in-flight attempt
    // itself: the FIRST start() is the only bind, everyone else awaits the same
    // promise. No double bind, no stale-null misreport, no retry loop.
    if (!this._startPromise) {
      this._startPromise = this.lifecycle.start("webhook-bind").then((handle) => {
        if (this.lifecycle.state === STATES.FAILED) {
          // lifecycle already recorded lastError; surface it as a rejection with
          // the explicit next step so the caller's catch logs it ONCE, loudly.
          throw new Error(
            `[Webhook] ${this.lifecycle.lastError} — webhook lane is DOWN. ` +
              `Free port ${this.configuredPort} (previous generation still exiting?) and restart. Not retrying.`,
          );
        }
        return handle;
      });
      const _noteBindPlumbing = (e) =>
        logger.debug(
          `[Webhook] bind plumbing rejection (already surfaced to caller): ${String(e?.message || e).slice(0, 200)}`,
        );
      // rejection surfaces via the callers' await; these two attachments are
      // pure GC/cleanup plumbing and must never surface as unhandled rejections
      // (the .finally()-derived promise rejects with the same reason — it needs
      // its own handler or vitest/node flag it).
      this._startPromise.catch(_noteBindPlumbing);
      this._startPromise
        .finally(() => {
          this._startPromise = null; // next start() = fresh bind attempt (still no retry loop)
        })
        .catch(_noteBindPlumbing);
    }
    return this._startPromise;
  }

  /** True while LISTENing (ready/busy in lifecycle terms). */
  get running() {
    return this.lifecycle.isReady();
  }

  /** Stop (unbind). Resolves when the port is released. */
  async stop() {
    await this.lifecycle.stop("webhook-unbind");
    logger.debug("[Webhook] Server stopped");
  }
}

module.exports = { WebhookServer };
