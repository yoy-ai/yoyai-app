// creative-media-image-specialists-family.js — xAI Grok Imagine / Ideogram / Leonardo adapters
// Extracted verbatim from creative-media-image-providers.js (AME C645).
// Specialist per-provider image services; user-keyed, no module-scope deps (fetch + params only).

function applyCreativeImageSpecialistFamily(ToolExecutor) {
  // --- xAI Grok Imagine — /v1/images/generations (same shape as OpenAI) ---
ToolExecutor.prototype._imgGenXAI = async (apiKey, model, prompt, size) => {
    // CRITICAL FIX: Ignore cross-provider models (e.g. dall-e-3 from global default)
    const m = (model && (model.startsWith("grok") || model.includes("aurora"))) ? model : "grok-imagine-image-2.0";
    const sizeMap = {
      "1024x1024": "1:1",
      "1792x1024": "16:9",
      "1024x1792": "9:16",
    };
    const response = await fetch("https://api.x.ai/v1/images/generations", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({ model: m, prompt, n: 1 }),
      signal: AbortSignal.timeout(60_000),
    });
    const data = await response.json();
    if (!response.ok)
      return {
        success: false,
        error: data.error?.message || `xAI image error ${response.status}`,
      };
    const url = data.data?.[0]?.url;
    if (!url) return { success: false, error: "No image URL in xAI response" };
    return {
      success: true,
      imageUrl: url,
      message: `![Generated Image](${url})\n\nGenerated via xAI Grok Imagine`,
    };
  }

  // --- Ideogram (text-in-image specialist) ---
ToolExecutor.prototype._imgGenIdeogram = async (apiKey, model, prompt, size) => {
    const response = await fetch("https://api.ideogram.ai/generate", {
      signal: AbortSignal.timeout(120000),
      method: "POST",
      headers: { "Content-Type": "application/json", "Api-Key": apiKey },
      body: JSON.stringify({
        image_request: {
          prompt,
          model: (model?.startsWith("V_"))
            ? model
            : model === "ideogram-4"
              ? "V_4"
              : model === "ideogram-3"
                ? "V_3"
                : "V_2",
          magic_prompt_option: "AUTO",
        },
      }),
    });
    const data = await response.json();
    if (!response.ok)
      return {
        success: false,
        error: data.message || `Ideogram error: ${response.status}`,
      };
    const imageUrl = data.data?.[0]?.url;
    if (!imageUrl)
      return { success: false, error: "No image in Ideogram response" };
    return {
      success: true,
      imageUrl,
      message: `![Generated Image](${imageUrl})\n\nImage generated with Ideogram ${model}!`,
    };
  }

  // --- Leonardo AI ---
ToolExecutor.prototype._imgGenLeonardo = async (apiKey, model, prompt, size) => {
    // Start generation
    const response = await fetch(
      "https://cloud.leonardo.ai/api/rest/v1/generations",
      {
        signal: AbortSignal.timeout(300000),
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          prompt,
          modelId: (model?.match(/^[0-9a-f]{8}-/)) ? model : "b75e9bc3-03e4-4d15-8e0f-745b0e40f5b5",
          width: 1024,
          height: 1024,
          num_images: 1,
        }),
      },
    );
    const data = await response.json();
    if (!response.ok)
      return {
        success: false,
        error: data.error || `Leonardo error: ${response.status}`,
      };
    const genId = data.sdGenerationJob?.generationId;
    if (!genId)
      return { success: false, error: "No generation ID from Leonardo" };
    // Poll for result
    for (let i = 0; i < 30; i++) {
      await new Promise((r) => setTimeout(r, 2000));
      const poll = await fetch(
        `https://cloud.leonardo.ai/api/rest/v1/generations/${genId}`,
        {
          signal: AbortSignal.timeout(300000),
          headers: { Authorization: `Bearer ${apiKey}` },
        },
      );
      const status = await poll.json();
      if (status.generations_by_pk?.status === "COMPLETE") {
        const imageUrl = status.generations_by_pk.generated_images?.[0]?.url;
        if (imageUrl)
          return {
            success: true,
            imageUrl,
            message: `![Generated Image](${imageUrl})\n\nImage generated with Leonardo AI!`,
          };
      }
    }
    return { success: false, error: "Leonardo generation timed out (60s)" };
  }
}

module.exports = { applyCreativeImageSpecialistFamily };
