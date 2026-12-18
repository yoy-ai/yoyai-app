/**
 * Single owner for the timer-leak-safe race (W1109 timer-leak sweep).
 * A bare `Promise.race([p, new Promise((_, r) => setTimeout(...))])` never
 * clears the timer, so the pending setTimeout kept the Node event loop alive
 * for the full timeout after the work had already finished.
 * Hand-copied in audio.js / image.js / video.js before this module existed.
 */
function withTimeout(promise, ms, message) {
  let timer = null;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

module.exports = { withTimeout };
