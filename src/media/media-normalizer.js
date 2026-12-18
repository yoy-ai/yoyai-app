const crypto = require("crypto");
const path = require("path");
const { saveDataUriToManagedMedia } = require("./media-store");

function buildMediaId() {
  return "media_" + crypto.randomBytes(8).toString("hex");
}

function inferKind(mimeType = "", name = "") {
  const mime = String(mimeType || "").toLowerCase();
  const lowerName = String(name || "").toLowerCase();
  if (mime.startsWith("image/")) return "image";
  if (mime.startsWith("video/")) return "video";
  if (mime.startsWith("audio/")) return "audio";
  if (mime === "application/pdf" || lowerName.endsWith(".pdf")) return "pdf";
  return "file";
}

function buildDefaultName(source, kind, mimeType, explicitName) {
  if (explicitName) return explicitName;
  const mime = String(mimeType || "").toLowerCase();
  const ext = mime.includes("/") ? mime.split("/")[1].split(";")[0] : "bin";
  const safeExt = ext === "jpeg" ? "jpg" : ext;
  return `${source}-${kind}.${safeExt || "bin"}`;
}

function normalizeIncomingDataUri(options = {}) {
  const {
    dataDir,
    source = "upload",
    dataUri,
    name,
    mimeType,
    provider = null,
    model = null,
    originalUrl = null,
    isRemote = false,
    isSigned = false,
    prompt = null,
  } = options;

  if (!dataUri || !dataDir) {
    throw new Error("normalizeIncomingDataUri requires dataDir and dataUri");
  }

  const stored = saveDataUriToManagedMedia(dataDir, source, dataUri);
  const effectiveMimeType = mimeType || stored.mimeType;
  const kind = inferKind(effectiveMimeType, name);
  const finalName = buildDefaultName(source, kind, effectiveMimeType, name || path.basename(stored.filePath));

  return {
    id: buildMediaId(),
    kind,
    source,
    name: finalName,
    mimeType: effectiveMimeType,
    origin: {
      provider,
      model,
      isRemote,
      isSigned,
    },
    storage: {
      dataUri,
      filePath: stored.filePath,
      fileUrl: stored.fileUrl,
      originalUrl,
    },
    display: {
      preferred: kind === "image" ? "dataUri" : "fileUrl",
      safeToOpenExternally: false,
    },
    meta: {
      createdAt: new Date().toISOString(),
      width: null,
      height: null,
      prompt,
    },
  };
}

module.exports = {
  normalizeIncomingDataUri,
};
