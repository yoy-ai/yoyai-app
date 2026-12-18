const { normalizeAttachments } = require("../ai/asset-normalizer");
const { RoutingEngine } = require("../ai/routing-engine");
const { PreflightBudgeter } = require("../ai/preflight-budgeter");
const { buildEngineUserMessageParts } = require("../ai/engine");
const { test, assert, summary } = require("./helpers/micro-harness");
const { makeTempDocx, makeTempPdf } = require("./helpers/doc-fixture");
const { rmTmpDir } = require("./helpers/tmp-dir");

const engine = new RoutingEngine();
const budgeter = new PreflightBudgeter();

test("normalizer extracts text from local PDF attachment", async () => {
  const temp = makeTempPdf("Quarterly revenue increased strongly");
  const assets = await normalizeAttachments([
    { type: "pdf", filename: "report.pdf", mimeType: "application/pdf", localPath: temp.file },
  ]);
  assert(assets.length === 1, "Expected one asset");
  assert(assets[0].extraction.status === "ready", `Expected ready extraction, got ${assets[0].extraction.status}`);
  assert(/Quarterly revenue increased strongly/.test(assets[0].extraction.text || ""), "Expected extracted PDF text");
  rmTmpDir(temp.dir);
});

test("routing engine marks PDF as extract when extracted text is ready", async () => {
  const temp = makeTempPdf("Board pack financial summary");
  const attachment = {
    type: "pdf",
    filename: "board-pack.pdf",
    mimeType: "application/pdf",
    localPath: temp.file,
    sizeBytes: 2048,
  };
  const routePlan = await engine.routeRequest({
    provider: "anthropic",
    model: "claude-sonnet-4-20250514",
    attachments: [attachment],
    registryModel: { capabilities: { pdfIn: true } },
  });
  assert(routePlan.assetRoutes[0].mode === "extract", `Expected extract route, got ${routePlan.assetRoutes[0].mode}`);
  assert(routePlan.normalizedAssets[0].extraction.status === "ready", "Expected extracted document in route plan");
  rmTmpDir(temp.dir);
});

test("normalizer extracts text from live DOCX attachment", async () => {
  const temp = makeTempDocx(["Executive summary", "Gross margin improved by 12 percent"]);
  const assets = await normalizeAttachments([
    {
      type: "docx",
      filename: "board-note.docx",
      mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      localPath: temp.file,
    },
  ]);
  assert(assets.length === 1, "Expected one DOCX asset");
  assert(assets[0].assetType === "document", `Expected document assetType, got ${assets[0].assetType}`);
  assert(assets[0].extraction.status === "ready", `Expected ready DOCX extraction, got ${assets[0].extraction.status}`);
  assert(/Executive summary/.test(assets[0].extraction.text || ""), "Expected first DOCX paragraph");
  assert(/Gross margin improved by 12 percent/.test(assets[0].extraction.text || ""), "Expected second DOCX paragraph");
  rmTmpDir(temp.dir);
});

test("preflight accounts for extracted document text", async () => {
  const temp = makeTempPdf("Long board report with margin detail");
  const attachment = {
    type: "pdf",
    filename: "report.pdf",
    mimeType: "application/pdf",
    localPath: temp.file,
    sizeBytes: 4096,
  };
  const routePlan = await engine.routeRequest({
    provider: "anthropic",
    model: "claude-sonnet-4-20250514",
    attachments: [attachment],
    registryModel: { capabilities: { pdfIn: true } },
  });
  const preflight = budgeter.buildPreflight({
    provider: "anthropic",
    model: "claude-sonnet-4-20250514",
    userText: "Summarise this report",
    attachments: [attachment],
    routePlan,
  });
  assert(preflight.attachmentSummary.extractedDocumentsReady === 1, "Expected extracted document count");
  assert(preflight.reasons.includes("pdf-extraction-ready"), "Expected extraction-ready reason");
  rmTmpDir(temp.dir);
});

test("engine user content includes extracted PDF text for extract route", async () => {
  const temp = makeTempPdf("Net profit improved by 18 percent year on year");
  const attachment = {
    type: "pdf",
    filename: "annual.pdf",
    mimeType: "application/pdf",
    localPath: temp.file,
    sizeBytes: 4096,
  };
  const routePlan = await engine.routeRequest({
    provider: "anthropic",
    model: "claude-sonnet-4-20250514",
    attachments: [attachment],
    registryModel: { capabilities: { pdfIn: true } },
  });
  const preflight = budgeter.buildPreflight({
    provider: "anthropic",
    model: "claude-sonnet-4-20250514",
    userText: "Summarise this annual report",
    attachments: [attachment],
    routePlan,
  });
  const userParts = buildEngineUserMessageParts({
    userText: "Summarise this annual report",
    attachments: [attachment],
    routePlan,
    preflight,
  });
  assert(typeof userParts.content === "string", "Expected text content for extract route");
  assert(
    userParts.content.includes("YOY extracted PDF content from annual.pdf"),
    "Expected extracted PDF marker in content",
  );
  assert(
    userParts.content.includes("Net profit improved by 18 percent year on year"),
    "Expected extracted PDF text in content",
  );
  rmTmpDir(temp.dir);
});

summary();
