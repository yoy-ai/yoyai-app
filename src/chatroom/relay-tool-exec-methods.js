// relay-tool-exec-methods.js — tool-call execution batch extracted from relay-ai-methods.js
// Band: for(tc) batch inside callAIWithTools (pre-C638 L518-615, host blob 0873cbbd)
// Applied as prototype mixin to ChatroomRelay class (AME C638, house style C34/C36/C634)

const logger = require("../runtime/logger");

function applyToolExecMethods(proto) {
  // try/rethrow keeps the band's deep-clone JSON.parse visibly PROTECTED for
  // scripts/audit-json-parse.cjs (W51 ratchet); errors propagate to the host
  // round-loop catch exactly as before the extraction.
  proto._executeToolCallBatch = async function(toolCalls, { messages, _fileToolsCalled, round }) {
    try {
          // Execute each tool call
          for (const tc of toolCalls) {
            const fnName = tc.function?.name;
            // Layer 3: Track file-creation tools
            if (
              [
                "create_document",
                "create_diagram",
                "create_spreadsheet",
                "create_pdf",
                "generate_image",
                "create_svg",
                "create_diagram_drawio",
              ].includes(fnName)
            )
              _fileToolsCalled.push(fnName);
            let fnArgs = {};
            let fnArgsBad = false;
            try {
              fnArgs = JSON.parse(tc.function?.arguments || "{}");
            } catch (e) {
              /* intentional, non-fatal: bad JSON args set fnArgsBad and are surfaced below via logger.warn + a visible "tool_arguments_truncated" retry error returned to the LLM, not swallowed */
              fnArgsBad = true;
            }

            logger.debug(`[Tools] Executing: ${fnName}(${JSON.stringify(fnArgs).substring(0, 100)})`);

            // Tool execution is silent - no UI notification (just console log)
            // Users see "Thinking..." until AI responds with final result
            logger.debug(`[Tools] Running: ${fnName}`);

            // Execute via ToolExecutor (security gate inside)
            let toolResult = { error: "Tool executor not available" };
            if (fnArgsBad) {
              // Truncated tool-call args (stream cut mid-JSON): report back to the
              // LLM for retry instead of silently executing with empty args.
              logger.warn('[Tools] Truncated tool arguments for ' + fnName + ' — reporting error for retry.');
              toolResult = {
                error: "tool_arguments_truncated",
                message: "The tool call arguments arrived incomplete (stream truncated). Retry the same tool call with complete arguments.",
                tool: fnName,
              };
            } else if (this.toolExecutor) {
              try {
                // Wrap in timeout to prevent hanging forever
                // No timeout — tools run until complete (per Boss directive)
                toolResult = await this.toolExecutor.executeTool(fnName, fnArgs);
              } catch (toolErr) {
                console.error(`[Tools] Execution error for ${fnName}:`, toolErr.message);
                toolResult = { success: false, error: toolErr.message || "Tool execution failed" };
              }
            }

            const modelSafeToolResult =
              fnName === "generate_image" && toolResult && typeof toolResult === "object"
                ? (() => {
                    const safe = JSON.parse(JSON.stringify(toolResult));
                    const hadImageUrl = typeof safe.imageUrl === "string" && safe.imageUrl.length > 0;
                    const fileRef = safe.filePath || safe.fileUrl || safe.localPath || null;
                    if (safe.message && typeof safe.message === "string") {
                      safe.message = safe.message
                        .replace(/!\[Generated Image\]\([^)]*\)/g, "[Generated image attached in YOY chat]")
                        .slice(0, 500);
                    } else {
                      safe.message = "Generated image attached in YOY chat.";
                    }
                    // Inject edit hint so AI knows the file path for subsequent edit_image calls
                    if (fileRef && safe.success) {
                      safe.message += ` [Generated image saved at: "${fileRef}". If user asks to edit/modify this image, use edit_image tool with input_path="${fileRef}". Use operation "ai_edit" with edit_prompt for AI content changes, or local ops (resize, crop, rotate, text_overlay, convert, adjust) for geometric/colour transforms. To turn this image into a VIDEO, use generate_video tool with imageUrl="${fileRef}" and describe the motion in the prompt (image-to-video).]`;
                    }
                    delete safe.imageUrl;
                    safe.modelSafeSummary = {
                      generated: !!safe.success,
                      deliveredInChat: hadImageUrl,
                      fileRef,
                    };
                    return safe;
                  })()
                : toolResult;

            logger.debug(`[Tools] Result: ${JSON.stringify(modelSafeToolResult).substring(0, 200)}`);

            // v1.5.86: Track image URLs from tool results for injection safeguard
            if (toolResult?.imageUrl) {
              if (!this._lastToolImages) this._lastToolImages = [];
              // Track both data URI (for desktop) and remote HTTPS URL (for phone delivery)
              this._lastToolImages.push({
                dataUri: toolResult.imageUrl,
                remoteUrl: toolResult.imageUrlRemote || null,
              });
            }

            // Add tool result to conversation
            messages.push({
              role: "tool",
              tool_call_id: tc.id,
              content: JSON.stringify(modelSafeToolResult),
            });
          }
    } catch (e) { throw e; }
  };
}

module.exports = { applyToolExecMethods };
