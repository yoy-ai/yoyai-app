// creative-media-stability.js — Stability AI image generator adapter
// Extracted verbatim from creative-media-image-providers.js.

function applyCreativeMediaStability(ToolExecutor) {
  // --- Stability AI (SD3, SDXL) ---
  ToolExecutor.prototype._imgGenStability = async (apiKey, model, prompt, size) => {
    const engineMap = {
      sd3: "sd3",
      "sd3-5": "sd3.5-large",
      "sd-xl": "stable-diffusion-xl-1024-v1-0",
    };
    const engine = engineMap[model] || "sd3";
    // Stability v2beta API for SD3
    const response = await fetch(`https://api.stability.ai/v2beta/stable-image/generate/sd3`, {
      signal: AbortSignal.timeout(120000),
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        Accept: "application/json",
      },
      body: (() => {
        const f = new FormData();
        f.append("prompt", prompt);
        f.append("model", engine);
        f.append("output_format", "png");
        return f;
      })(),
    });
    if (!response.ok) {
      const e = await response.json().catch(() => ({}));
      return {
        success: false,
        error: e.message || `Stability API error: ${response.status}`,
      };
    }
    const data = await response.json();
    const b64 = data.image;
    if (b64)
      return {
        success: true,
        imageUrl: `data:image/png;base64,${b64}`,
        message: `![Generated Image](data:image/png;base64,${b64.substring(0, 50)}...)\n\nImage generated with Stability AI ${model}!`,
      };
    return { success: false, error: "No image in Stability response" };
  };
}

module.exports = { applyCreativeMediaStability };
