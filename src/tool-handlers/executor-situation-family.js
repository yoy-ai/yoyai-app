/**
 * executor-situation-family.js — situation_record tool arm (2026-12-22).
 *
 * WHY: situation-actions.js (the WRITE side of the user-situation registry)
 * shipped in PR #5421, and the prompt block tells the model:
 *   "AFTER you finish any task for this user, record it: call situation_record"
 * — but the tool was never declared in the catalog, never dispatched, and
 * never added to the enabled set. The instruction pointed at a tool that
 * did not exist: the ledger stayed empty forever.
 *
 * This family is the missing arm: situation_record → situation-actions.record().
 * Fail-open by design (record() never throws; a missing summary returns a
 * clear error the model can act on).
 */

function applySituationFamily(ToolExecutor) {
  ToolExecutor.prototype._caseSituationFamily = async function (toolName, args) {
    switch (toolName) {
      case "request_secure_login": {
        try {
          const card = require("../runtime/secure-input-card");
          const a = args || {};
          const site = typeof a.site === "string" ? a.site.trim() : "";
          if (!site) {
            return { success: false, error: "request_secure_login: site is required" };
          }
          const created = await card.createSession({
            site,
            account: typeof a.account === "string" ? a.account : "",
            url: typeof a.url === "string" ? a.url : "",
            purpose: typeof a.purpose === "string" ? a.purpose : "",
          });
          if (!created || !created.ok) {
            return { success: false, error: "request_secure_login: " + ((created && created.error) || "failed") };
          }
          const view = card.getSession(created.id);
          const built = card.buildCard(view);
          const delivered = await card.deliver(view);
          return {
            success: true,
            delivered,
            text: delivered ? "Secure input card sent to the chat." : built.text,
            expiresAt: created.expiresAt,
          };
        } catch (e) {
          return { success: false, error: "request_secure_login failed: " + ((e && e.message) || e) };
        }
      }
      case "request_secure_details": {
        try {
          const card = require("../runtime/secure-input-card");
          const a = args || {};
          const site = typeof a.site === "string" ? a.site.trim() : "";
          if (!site) {
            return { success: false, error: "request_secure_details: site is required" };
          }
          const created = await card.createSession({
            site,
            account: typeof a.account === "string" ? a.account : "",
            url: typeof a.url === "string" ? a.url : "",
            purpose: typeof a.purpose === "string" ? a.purpose : "",
            kind: "detail",
            fields: Array.isArray(a.fields) ? a.fields : undefined,
          });
          if (!created || !created.ok) {
            return { success: false, error: "request_secure_details: " + ((created && created.error) || "failed") };
          }
          const view = card.getSession(created.id);
          const built = card.buildCard(view);
          const delivered = await card.deliver(view);
          return {
            success: true,
            delivered,
            text: delivered ? "Secure details card sent to the chat." : built.text,
            expiresAt: created.expiresAt,
          };
        } catch (e) {
          return { success: false, error: "request_secure_details failed: " + ((e && e.message) || e) };
        }
      }
      case "request_secure_code": {
        try {
          const card = require("../runtime/secure-input-card");
          const a = args || {};
          const site = typeof a.site === "string" ? a.site.trim() : "";
          if (!site) {
            return { success: false, error: "request_secure_code: site is required" };
          }
          const created = await card.createSession({
            site,
            account: typeof a.account === "string" ? a.account : "",
            url: typeof a.url === "string" ? a.url : "",
            purpose: typeof a.purpose === "string" ? a.purpose : "",
            kind: "otp",
          });
          if (!created || !created.ok) {
            return { success: false, error: "request_secure_code: " + ((created && created.error) || "failed") };
          }
          const view = card.getSession(created.id);
          const built = card.buildCard(view);
          const delivered = await card.deliver(view);
          return {
            success: true,
            delivered,
            text: delivered ? "Verification-code card sent to the chat." : built.text,
            expiresAt: created.expiresAt,
          };
        } catch (e) {
          return { success: false, error: "request_secure_code failed: " + ((e && e.message) || e) };
        }
      }
      case "situation_record": {
        try {
          const actions = require("../runtime/sdk/situation-actions");
          const a = args || {};
          const summary = typeof a.summary === "string" ? a.summary.trim() : "";
          if (!summary) {
            return {
              success: false,
              error: "situation_record: summary is required (one line: what you did)",
            };
          }
          const stored = actions.record({
            type: a.type,
            site: a.site,
            account: a.account,
            summary,
            outcome: a.outcome,
            ttlDays: a.ttlDays,
          });
          if (!stored) {
            return { success: false, error: "situation_record: ledger write failed" };
          }
          return {
            success: true,
            recorded: {
              type: stored.type,
              site: stored.site,
              account: stored.account,
              summary: stored.summary,
              outcome: stored.outcome,
              count: stored.count,
            },
          };
        } catch (e) {
          return { success: false, error: `situation_record failed: ${(e && e.message) || e}` };
        }
      }
      default:
        return { success: false, error: `Tool not implemented: ${toolName}` };
    }
  };
}

module.exports = { applySituationFamily };
