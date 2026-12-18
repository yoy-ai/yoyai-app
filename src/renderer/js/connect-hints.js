/**
 * AME Cycle 631 (2026-11-04): connect-hints.js — extracted from connect-tab.js.
 * Zone: L158-206 (49 lines) provider-hint trio:
 * updateMusicgenKeyHint / updateImagegenProviderHint / updateWeatherKeyVisibility.
 * Pure DOM hint setters — zero awaits, zero cross-file symbols; only consumers are
 * the connect-tail.js window-export riders L389-391 (loads before tail).
 * Flat classic script; loads immediately before connect-tail.js.
 * Guard: r149-connect-hints.
 */
      function updateMusicgenKeyHint() {
        const provider =
          document.getElementById("cap-musicgen-provider")?.value ||
          "elevenlabs";
        const hint = document.getElementById("cap-musicgen-keyhint");
        if (!hint) return;
        const hints = {
          elevenlabs:
            "ElevenLabs key: starts with xi-... — get it at elevenlabs.io",
          fal: "fal.ai key — get it at fal.ai/dashboard",
          suno: "Suno does not currently offer a public API. Use suno.com directly.",
        };
        hint.textContent = hints[provider] || "Paste your API key above.";
      }

      function updateImagegenProviderHint() {
        const provider =
          document.getElementById("cap-imagegen-provider")?.value || "openai";
        const hint = document.getElementById("cap-imagegen-provider-hint");
        if (!hint) return;
        const hints = {
          together:
            "🆓 Free tier — together.ai → Sign up → Settings → API Keys. No credit card needed. Supports Flux models.",
          openai:
            "platform.openai.com → API Keys → Create key. Paid per image (~$0.04).",
          fal: "🆓 Free credits on sign-up — fal.ai → Sign up → Dashboard → API Keys.",
          ideogram:
            "🆓 Free tier — ideogram.ai → Sign up → Settings → API → Get key.",
          leonardo:
            "🆓 Free tier (150 tokens/day) — app.leonardo.ai → Sign up → API Access.",
          stability:
            "platform.stability.ai → Sign up → Account → API Keys. Paid.",
          replicate:
            "🆓 Free credits on sign-up — replicate.com → Sign up → Account → API Tokens.",
          google: "Google AI Studio or Vertex AI. Paid.",
        };
        hint.textContent = hints[provider] || "";
      }

      function updateWeatherKeyVisibility() {
        const provider =
          document.getElementById("cap-weather-provider")?.value || "wttr";
        const keyGroup = document.getElementById("cap-weather-key-group");
        if (keyGroup) {
          keyGroup.style.display =
            provider === "wttr" || provider === "open-meteo" ? "none" : "block";
        }
      }

