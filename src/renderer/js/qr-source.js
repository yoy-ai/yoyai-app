// QR source — single owner (2026-11-25).
//
// The device-invite URL is a ONE-TIME SECRET (room + invite + exp). It must
// never be handed to a third-party service just to get a picture of it.
// The previous fallback built a public QR-service URL with `data=<invite URL>`
// appended,
// which shipped the secret off-device on every QR render failure — and the
// failure was invisible to the user because the main-process handler answered
// `success: true` with no qrDataUrl.
//
// Rule: local data URL, or an honest visible error. No network fallback ever.

function qrSourceFor(qrDataUrl) {
  if (typeof qrDataUrl === "string" && qrDataUrl.trim() !== "") {
    return { ok: true, src: qrDataUrl, error: null };
  }
  return {
    ok: false,
    src: null,
    error: "QR code could not be drawn — use Copy Link to connect this device.",
  };
}

if (typeof window !== "undefined") window.qrSourceFor = qrSourceFor;
if (typeof module !== "undefined" && module.exports) module.exports = { qrSourceFor };
