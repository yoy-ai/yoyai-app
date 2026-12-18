// security-gate.js — extracted from src/main.js L506-518 by AME C231 knife-G @ b5dd1ead.
// checkSecurity body VERBATIM; closure dep loadConfig injected via factory (config-store(configCtx) product — C230 recon).
// SECURITY GATE HELPER - checks permission before tool execution
module.exports = ({ loadConfig }) => ({
  checkSecurity(permission) {
    const config = loadConfig();
    const sec = config.security || { lockedMode: true };
    // Locked mode = ALL blocked
    if (sec.lockedMode) return false;
    // Power mode unlocked/headless = ALL allowed
    if (sec.powerMode === "unlocked" || sec.powerMode === "headless") return true;
    // Check specific permission
    return !!sec[permission];
  },
});
