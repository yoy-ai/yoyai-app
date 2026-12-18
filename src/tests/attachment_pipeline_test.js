/** Attachment-only relay preprocessing regression test. */
const assert = require("assert");
const { applyAttachmentMethods } = require("../chatroom/relay-attachment-methods");

(async () => {
  const relay = {};
  applyAttachmentMethods(relay);
  const result = await relay._preprocessAttachments({
    text: "",
    attachments: [
      {
        name: "contract.pdf",
        mimeType: "application/pdf",
        assetType: "pdf",
        extractedText: "Contract total is 125000 AUD.",
      },
    ],
  });

  assert(result, "attachment-only message should be processed");
  assert(result.text.includes("Contract total is 125000 AUD."), "extracted text must reach message context");
  assert(result.text.includes("[User asks]:"), "attachment-only context must preserve an empty user ask marker");
  assert.strictEqual(result.attachmentProcessing.status, "complete");
  assert.strictEqual(result.attachmentProcessing.extractedCount, 1);
  assert.deepStrictEqual(result.attachments, [], "consumed document should not remain as raw attachment");
  console.log("✅ attachment-only message context/status pipeline passed");
})().catch((error) => {
  console.error(`❌ attachment-only message context/status pipeline failed: ${error.message}`);
  process.exitCode = 1;
});
