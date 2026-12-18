/**
 * FileAgent ImageWorker
 * Handles: .jpg .jpeg .png .webp .gif .bmp .tiff .heic
 *
 * Extracts:
 *   - EXIF metadata (date, GPS coordinates, camera model)
 *   - GPS → place name (reverse geocoded via nominatim, cached)
 *   - Thumbnail (base64, 300px wide) for chatroom display
 *   - Vision model analysis: scene, people, activities, visible text, mood
 */

const path = require("path");
const logger = require("../../logger.js");
const boundary = require("../../util/boundary-fs");
const { withTimeout } = require("./with-timeout");

const IMAGE_EXTENSIONS = new Set(["jpg", "jpeg", "png", "webp", "gif", "bmp", "tiff", "tif", "heic", "heif", "avif"]);

function supports(filePath) {
  return IMAGE_EXTENSIONS.has(path.extname(filePath).toLowerCase().replace(".", ""));
}

/**
 * A valid coordinate may legitimately be 0 (equator / prime meridian).
 * Truthiness checks (`!lat`) silently dropped every photo taken on those lines.
 */
function isValidCoord(v) {
  return typeof v === "number" && Number.isFinite(v);
}

// ── EXIF extraction ─────────────────────────────────────────────────────────

function extractExif(filePath) {
  try {
    const exifParser = require("exif-parser");
    const buf = boundary.read(filePath);
    const parser = exifParser.create(buf);
    parser.enableSimpleValues(true);
    const result = parser.parse();
    const tags = result.tags || {};

    // Date — try multiple EXIF fields
    let exifDate = null;
    const rawDate = tags.DateTimeOriginal || tags.DateTime || tags.DateTimeDigitized;
    if (rawDate) {
      // EXIF date format: "YYYY:MM:DD HH:MM:SS"
      const cleaned = String(rawDate).replace(/^(\d{4}):(\d{2}):(\d{2})/, "$1-$2-$3");
      const d = new Date(cleaned);
      if (!Number.isNaN(d.getTime())) exifDate = d.toISOString().split("T")[0];
    }

    // GPS
    let gpsLat = null,
      gpsLng = null;
    if (tags.GPSLatitude !== undefined && tags.GPSLongitude !== undefined) {
      gpsLat = tags.GPSLatitude;
      gpsLng = tags.GPSLongitude;
      if (tags.GPSLatitudeRef === "S") gpsLat = -Math.abs(gpsLat);
      if (tags.GPSLongitudeRef === "W") gpsLng = -Math.abs(gpsLng);
    }

    return {
      exif_date: exifDate,
      gps_lat: gpsLat,
      gps_lng: gpsLng,
      exif_camera: [tags.Make, tags.Model].filter(Boolean).join(" ") || null,
      exif_width: result.imageSize?.width || tags.PixelXDimension || null,
      exif_height: result.imageSize?.height || tags.PixelYDimension || null,
      exif_iso: tags.ISOSpeedRatings || null,
    };
  } catch (_) {
    return {};
  }
}

// ── GPS → place name (Nominatim, cached) ────────────────────────────────────

const _gpsCache = {};

async function reverseGeocode(lat, lng) {
  if (!isValidCoord(lat) || !isValidCoord(lng)) return null;
  const key = `${lat.toFixed(3)},${lng.toFixed(3)}`;
  if (_gpsCache[key]) return _gpsCache[key];

  try {
    const url = `https://nominatim.openstreetmap.org/reverse?format=json&lat=${lat}&lon=${lng}&zoom=10`;
    const res = await fetch(url, { headers: { "User-Agent": "YOY-FileAgent/1.0" }, signal: AbortSignal.timeout(5000) });
    if (!res.ok) return null;
    const data = await res.json();
    const addr = data.address || {};
    const place = [addr.city || addr.town || addr.village || addr.county, addr.state, addr.country]
      .filter(Boolean)
      .join(", ");
    if (place) _gpsCache[key] = place;
    return place || null;
  } catch (_) {
    return null;
  }
}

// ── Thumbnail generation ─────────────────────────────────────────────────────

async function generateThumbnail(filePath, thumbDir) {
  try {
    const sharp = require("sharp");
    const ext = path.extname(filePath).toLowerCase();
    const name = path.basename(filePath, ext) + "_thumb.jpg";
    const dest = path.join(thumbDir, name);

    if (!boundary.exists(dest)) {
      await sharp(filePath)
        .rotate() // auto-rotate from EXIF orientation
        .resize(300, 300, { fit: "inside", withoutEnlargement: true })
        .jpeg({ quality: 75 })
        .toFile(dest);
    }
    return dest;
  } catch (_) {
    return null;
  }
}

// ── Vision model prompt ──────────────────────────────────────────────────────

function buildVisionPrompt(record) {
  return `Analyse this image and extract structured metadata. Return ONLY valid JSON.

FILE: ${record.filename}
FILE DATE: ${record.exif_date || record.file_date || "unknown"}
${record.exif_camera ? `CAMERA: ${record.exif_camera}` : ""}
${record.gps_location ? `GPS LOCATION: ${record.gps_location}` : ""}

Return this exact JSON structure:
{
  "what_about": "one sentence describing what this image shows",
  "scene": "detailed scene description — setting, environment, what's happening",
  "season": "winter | summer | spring | autumn | indoor | unknown",
  "setting": "outdoor | indoor | both",
  "people_count": 0,
  "activities": ["list of activities visible e.g. skiing, swimming, eating"],
  "locations": ["specific places visible or inferable e.g. 'Verbier', 'Sydney Opera House'"],
  "people_names": ["only if name tags, captions, or clearly identifiable context present"],
  "company_names": ["brands, logos, business names visible"],
  "visible_text": ["any readable text in the image — signs, labels, captions"],
  "document_dates": ["any dates visible in the image YYYY-MM-DD format"],
  "mood": "joyful | serious | casual | celebratory | work | travel | unknown",
  "colours": ["2-3 dominant colours"],
  "tags": ["5-8 descriptive tags: lowercase, specific — e.g. skiing, snow, mountains, vacation"]
}

Rules:
- people_count is a number (integer)
- Only include information actually present in the image
- Be specific about locations if visible (resort name, city, country)
- tags must be searchable keywords a user would actually type`;
}

// ── Main extract ─────────────────────────────────────────────────────────────

async function extract(filePath, baseRecord, opts = {}) {
  const { thumbDir, selectModel, config } = opts;

  // 1. EXIF
  const exif = extractExif(filePath);

  // 2. GPS reverse geocode
  let gpsLocation = null;
  if (isValidCoord(exif.gps_lat) && isValidCoord(exif.gps_lng)) {
    gpsLocation = await reverseGeocode(exif.gps_lat, exif.gps_lng);
  }

  // 3. Thumbnail
  let thumbnailPath = null;
  if (thumbDir) {
    thumbnailPath = await generateThumbnail(filePath, thumbDir);
  }

  // 4. Build image record (pre-vision)
  const record = {
    ...baseRecord,
    workerType: "image",
    exif_date: exif.exif_date,
    file_date: exif.exif_date || baseRecord.file_date, // prefer EXIF date
    gps_lat: exif.gps_lat,
    gps_lng: exif.gps_lng,
    gps_location: gpsLocation,
    exif_camera: exif.exif_camera,
    exif_width: exif.exif_width,
    exif_height: exif.exif_height,
    thumbnail_path: thumbnailPath,
    // Pre-fill locations from GPS if available
    locations: gpsLocation ? [gpsLocation] : [],
  };

  // 5. Vision model analysis (if model available)
  if (selectModel && config) {
    try {
      const selected = selectModel(config);
      if (selected) {
        const { generateText } = require("ai");

        // Read image as base64 for vision
        const imgBuf = boundary.read(filePath);
        const mimeTypes = {
          jpg: "image/jpeg",
          jpeg: "image/jpeg",
          png: "image/png",
          webp: "image/webp",
          gif: "image/gif",
        };
        const ext = path.extname(filePath).toLowerCase().replace(".", "");
        const mimeType = mimeTypes[ext] || "image/jpeg";
        const base64 = imgBuf.toString("base64");

        const result = await withTimeout(
          generateText({
            model: selected.model,
            messages: [
              {
                role: "user",
                content: [
                  { type: "image", image: `data:${mimeType};base64,${base64}` },
                  { type: "text", text: buildVisionPrompt(record) },
                ],
              },
            ],
            maxOutputTokens: 600,
          }),
          45000,
          "vision timeout",
        );

        const text = result.text || "";
        const jsonMatch = text.match(/\{[\s\S]*\}/);
        if (jsonMatch) {
          const vision = JSON.parse(jsonMatch[0]);

          // Merge vision results into record (GPS location takes priority over inferred)
          return {
            ...record,
            what_about: vision.what_about || record.what_about,
            summary: vision.scene || "",
            scene: vision.scene || "",
            season: vision.season || "unknown",
            setting: vision.setting || "unknown",
            people_count: typeof vision.people_count === "number" ? vision.people_count : 0,
            activities: vision.activities || [],
            locations: vision.locations?.length ? vision.locations : record.locations,
            people_names: vision.people_names || [],
            company_names: vision.company_names || [],
            visible_text: vision.visible_text || [],
            document_dates: vision.document_dates || [],
            mood: vision.mood || "unknown",
            colours: vision.colours || [],
            tags: vision.tags || ["image", ext],
          };
        }
      }
    } catch (e) {
      logger.debug(`[ImageWorker] Vision skipped for ${path.basename(filePath)}: ${e.message}`);
    }
  }

  // No vision — return EXIF-only record with minimal tags
  return {
    ...record,
    what_about: gpsLocation
      ? `Photo taken at ${gpsLocation}${exif.exif_date ? ` on ${exif.exif_date}` : ""}`
      : `Photo: ${baseRecord.filename}${exif.exif_date ? ` (${exif.exif_date})` : ""}`,
    tags: [
      "image",
      path.extname(filePath).replace(".", ""),
      ...(gpsLocation ? [gpsLocation.split(",")[0].trim().toLowerCase()] : []),
    ],
  };
}

module.exports = { supports, extract };
