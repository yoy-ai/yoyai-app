// ============================================
// YOYAI Integrations Index
// Re-exports for convenient access
// ============================================

const IntegrationManager = require("./manager");
const GmailConnector = require("./connectors/gmail");
const GoogleCalendarConnector = require("./connectors/google-calendar");

module.exports = {
  IntegrationManager,
  Gmail: GmailConnector,
  Calendar: GoogleCalendarConnector,
};
