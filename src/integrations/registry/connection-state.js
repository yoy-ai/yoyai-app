function normalizeConnectionState(connector) {
  if (!connector) {
    return {
      status: "disconnected",
      connectedAccountLabel: null,
      lastValidatedAt: null,
      errorMessage: null,
      activeScopes: [],
    };
  }

  const connected = !!connector.connected;
  const errorMessage = connector.lastError || null;
  const activeScopes = Array.isArray(connector.scopes) ? connector.scopes : [];
  const connectedAccountLabel = connector.accountEmail || connector.accountLabel || connector.username || null;

  return {
    status: connected ? "connected" : errorMessage ? "error" : "disconnected",
    connectedAccountLabel,
    lastValidatedAt: connector.lastValidatedAt || null,
    errorMessage,
    activeScopes,
  };
}

module.exports = {
  normalizeConnectionState,
};
