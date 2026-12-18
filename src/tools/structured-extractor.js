/**
 * structured-extractor.js — YOY Structured Data Extractor
 *
 * Extracts metadata from web pages:
 * - JSON-LD (<script type="application/ld+json">)
 * - OpenGraph meta tags (og:title, og:description, og:image, etc.)
 * - Schema.org microdata (itemprop attributes)
 * - Standard meta tags (description, author, keywords, date)
 * - Product data (price, availability, rating)
 * - Article metadata (author, publish date, reading time)
 *
 * Output: Clean Markdown block prepended to article content.
 *
 * License: MIT (YOY original)
 */

const { noteOnce } = require("../runtime/once-log");

/**
 * Parse all JSON-LD blocks from HTML.
 * @param {string} html — Raw HTML
 * @returns {array} Array of parsed JSON-LD objects
 */
function _parseJsonLd(html) {
  const results = [];
  const re = /<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let match;
  while ((match = re.exec(html)) !== null) {
    try {
      const data = JSON.parse(match[1].trim());
      if (Array.isArray(data)) {
        results.push(...data);
      } else {
        results.push(data);
      }
    } catch (e) {
      // EMPTY catch -> bounded log: malformed JSON-LD is skipped exactly as before, but the
      // first occurrence per process is now traceable instead of never visible.
      noteOnce("structured-extractor:json-ld", e);
    }
  }
  return results;
}

/**
 * Extract OpenGraph + standard meta tags.
 * @param {string} html — Raw HTML
 * @returns {object} Key-value map of metadata
 */
function _parseMeta(html) {
  const meta = {};

  // OpenGraph tags
  const ogRe =
    /<meta\s+(?:property|name)=["'](og:|article:|product:|twitter:)?([^"']+)["']\s+content=["']([^"']*)["']/gi;
  let match;
  while ((match = ogRe.exec(html)) !== null) {
    const prefix = match[1] || "";
    const key = (prefix + match[2]).toLowerCase().replace(/[:-]/g, "_");
    const value = match[3].trim();
    if (value && !meta[key]) {
      meta[key] = value;
    }
  }

  // Standard meta tags (description, author, keywords)
  const stdRe =
    /<meta\s+name=["'](description|author|keywords|date|revised|language|robots)["']\s+content=["']([^"']*)["']/gi;
  while ((match = stdRe.exec(html)) !== null) {
    const key = match[1].toLowerCase();
    const value = match[2].trim();
    if (value && !meta[key]) {
      meta[key] = value;
    }
  }

  // Canonical URL
  const canonMatch = html.match(/<link\s+rel=["']canonical["']\s+href=["']([^"']+)["']/i);
  if (canonMatch) meta.canonical_url = canonMatch[1].trim();

  // Published/Modified dates from meta
  if (!meta.article_published_time) {
    const dateRe =
      /<meta\s+(?:property|name)=["'](?:article:|date:)?(published_time|modified_time|published|updated)["']\s+content=["']([^"']+)["']/i;
    const dateMatch = html.match(dateRe);
    if (dateMatch) meta.article_published_time = dateMatch[2].trim();
  }

  return meta;
}

/**
 * Extract product data from JSON-LD + common patterns.
 * @param {array} jsonLd — Parsed JSON-LD objects
 * @param {object} meta — Meta tag data
 * @returns {object|null} Product info or null
 */
/** Coerce a JSON-LD @type into a lowercase list (single owner; was inlined 3x). */
function _typeList(item) {
  const t = item["@type"];
  return (Array.isArray(t) ? t : [t || ""]).map((x) => x.toLowerCase());
}

/** schema.org availability URL -> "In Stock" style label. */
function _availabilityLabel(v) {
  return v
    .replace(/^https?:\/\/schema\.org\//, "")
    .replace(/([A-Z])/g, " $1")
    .trim();
}

/** Last-wins price/currency/availability across one offer or a list. */
function _offerFields(offers) {
  const f = { price: "", currency: "", availability: "" };
  if (!offers) return f;
  for (const offer of Array.isArray(offers) ? offers : [offers]) {
    if (offer.price) f.price = String(offer.price);
    else if (offer.lowPrice) f.price = `${offer.lowPrice}${offer.highPrice ? `–${offer.highPrice}` : ""}`;
    if (offer.priceCurrency) f.currency = offer.priceCurrency;
    if (offer.availability) f.availability = _availabilityLabel(offer.availability);
  }
  return f;
}

/** Product row from a JSON-LD Product item. */
function _productFromItem(item) {
  const { price, currency, availability } = _offerFields(item.offers);
  const ar = item.aggregateRating;
  return {
    name: item.name || "",
    brand: item.brand?.name || (typeof item.brand === "string" ? item.brand : ""),
    price: price ? `${currency === "USD" ? "$" : currency + " "}${price}` : "",
    rating: ar?.ratingValue ? `${ar.ratingValue}/5` : "",
    reviews: ar?.reviewCount || ar?.ratingCount ? `${ar?.reviewCount || ar?.ratingCount} reviews` : "",
    availability,
    description: item.description || "",
    image: item.image || "",
  };
}

function _extractProduct(jsonLd, meta) {
  for (const item of jsonLd) {
    if (_typeList(item).includes("product")) return _productFromItem(item);
  }

  // Fallback: OpenGraph product data
  if (meta.product_price_amount || meta.og_price_amount) {
    return {
      name: meta.og_title || "",
      price: meta.product_price_amount || meta.og_price_amount || "",
      currency: meta.product_price_currency || meta.og_price_currency || "",
      availability: meta.product_availability || "",
    };
  }

  return null;
}

/**
 * Extract article metadata (news, blog posts).
 * @param {array} jsonLd — Parsed JSON-LD objects
 * @param {object} meta — Meta tag data
 * @returns {object|null} Article info or null
 */
function _extractArticle(jsonLd, meta) {
  for (const item of jsonLd) {
    const isArticle = _typeList(item).some((tl) =>
      ["newsarticle", "article", "blogposting", "techarticle", "scholarlyarticle"].includes(tl),
    );

    if (isArticle) {
      return {
        type: "Article",
        headline: item.headline || item.name || "",
        author: typeof item.author === "string" ? item.author : item.author?.name || "",
        datePublished: item.datePublished || "",
        dateModified: item.dateModified || "",
        publisher: typeof item.publisher === "string" ? item.publisher : item.publisher?.name || "",
        section: item.articleSection || "",
        wordCount: item.wordCount || "",
        image: item.image?.url || (typeof item.image === "string" ? item.image : ""),
      };
    }
  }

  // Fallback: OpenGraph article data
  if (meta.og_type === "article" || meta.article_published_time) {
    return {
      type: "Article",
      headline: meta.og_title || "",
      author: meta.article_author || meta.author || "",
      datePublished: meta.article_published_time || "",
      publisher: meta.og_site_name || "",
    };
  }

  return null;
}

/**
 * Extract event data (from JSON-LD).
 * @param {array} jsonLd — Parsed JSON-LD objects
 * @returns {object|null} Event info or null
 */
function _extractEvent(jsonLd) {
  for (const item of jsonLd) {
    if (_typeList(item).includes("event")) {
      return {
        type: "Event",
        name: item.name || "",
        startDate: item.startDate || "",
        endDate: item.endDate || "",
        location:
          typeof item.location === "string" ? item.location : item.location?.name || item.location?.address || "",
        organizer: typeof item.organizer === "string" ? item.organizer : item.organizer?.name || "",
        virtual: item.eventStatus?.includes("Online") || item.location?.["@type"] === "VirtualLocation" || false,
      };
    }
  }
  return null;
}

/**
 * Build a clean Markdown metadata block from extracted data.
 * @param {object} data — Structured data object
 * @returns {string} Markdown block (or empty string if nothing extracted)
 */
/**
 * Section specs: [data key, heading, [label, field]] — one row per schema
 * entity. The special field "@virtual" emits a fixed Online/Virtual format
 * line when the flag is truthy (event-only). Kept as data so label drift
 * between the three catalogues is impossible by construction.
 */
const _SECTION_SPECS = [
  [
    "product",
    "**📋 Product Info**",
    [
      ["Name", "name"],
      ["Brand", "brand"],
      ["Price", "price"],
      ["Rating", "rating"],
      ["Reviews", "reviews"],
      ["Availability", "availability"],
    ],
  ],
  [
    "article",
    "**📰 Article Info**",
    [
      ["Headline", "headline"],
      ["Author", "author"],
      ["Published", "datePublished"],
      ["Publisher", "publisher"],
      ["Section", "section"],
    ],
  ],
  [
    "event",
    "**📅 Event Info**",
    [
      ["Event", "name"],
      ["Start", "startDate"],
      ["End", "endDate"],
      ["Location", "location"],
      ["Organizer", "organizer"],
      ["Format", "@virtual"],
    ],
  ],
];

/**
 * Render the FIRST matching entity section (product > article > event),
 * mirroring the original else-if chain exactly.
 * @param {object} data — Structured data object
 * @returns {array} Markdown lines for the matched section (or [])
 */
function _renderSection(data) {
  for (const [key, title, fields] of _SECTION_SPECS) {
    const entity = data[key];
    if (!entity) continue;
    const lines = [title];
    for (const [label, field] of fields) {
      if (field === "@virtual") {
        if (entity.virtual) lines.push(`- **Format:** Online/Virtual`);
      } else if (entity[field]) {
        lines.push(`- **${label}:** ${entity[field]}`);
      }
    }
    return lines;
  }
  return [];
}

/**
 * Render general meta lines (site name + summary), deduped against the
 * already-rendered section lines — same semantics as the original inline block.
 * @param {object} data — Structured data object
 * @param {array} lines — Section lines rendered so far
 * @returns {array} Meta markdown lines
 */
function _renderMetaLines(data, lines) {
  const metaLines = [];
  if (data.meta?.og_site_name && !lines.some((l) => l.includes(data.meta.og_site_name))) {
    metaLines.push(`- **Site:** ${data.meta.og_site_name}`);
  }
  if (data.meta?.description && !lines.some((l) => l.includes("Description"))) {
    const desc = data.meta.description.substring(0, 150);
    metaLines.push(`- **Summary:** ${desc}${data.meta.description.length > 150 ? "..." : ""}`);
  }
  return metaLines;
}

/**
 * Build a clean Markdown metadata block from extracted data.
 * @param {object} data — Structured data object
 * @returns {string} Markdown block (or empty string if nothing extracted)
 */
function _toMarkdownBlock(data) {
  const lines = _renderSection(data);
  const metaLines = _renderMetaLines(data, lines);

  if (lines.length === 0 && metaLines.length === 0) return "";

  if (metaLines.length > 0) {
    if (lines.length > 0) lines.push("");
    lines.push(...metaLines);
  }

  return `---

${lines.join("\n")}

---\n\n`;
}

/**
 * Main entry: Extract all structured data from HTML.
 *
 * @param {string} html — Raw HTML string
 * @param {string} url — Source URL (for resolving relative links)
 * @returns {{ block: string, data: object }} Markdown metadata block + raw data
 */
function extract(html, url) {
  if (!html || html.length < 50) {
    return { block: "", data: {} };
  }

  try {
    const jsonLd = _parseJsonLd(html);
    const meta = _parseMeta(html);

    const data = {
      product: null,
      article: null,
      event: null,
      meta: meta,
      jsonLd: jsonLd.length > 0,
    };

    // Extract specific types (priority: product > article > event)
    data.product = _extractProduct(jsonLd, meta);
    if (!data.product) {
      data.article = _extractArticle(jsonLd, meta);
    }
    if (!data.product && !data.article) {
      data.event = _extractEvent(jsonLd);
    }

    const block = _toMarkdownBlock(data);
    return { block, data };
  } catch (e) {
    return { block: "", data: {}, error: e.message };
  }
}

module.exports = {
  extract,
  // Export internals for testing
};
