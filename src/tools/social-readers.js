/**
 * social-readers.js — YOY Social Content Readers
 *
 * Extracts clean, structured content from social platforms WITHOUT API keys.
 * Works as a pre-filter: if a reader matches, it returns clean Markdown.
 * If no reader matches, returns null (falls through to Turndown pipeline).
 *
 * Zero credentials needed. Zero rate-limit risk (public endpoints only).
 * Zero new dependencies.
 *
 * License: MIT
 */

/**
 * Detects and extracts social content from a URL.
 * Returns { content: string, platform: string } or null if no social reader matches.
 */
// [LaneB 2026-11-09 S5] Transcript-stage observability. A caption fetch/parse
// blowup used to render "(No captions available)" — indistinguishable from a
// genuinely caption-less video. Fail-open is UNCHANGED (transcript="", the
// reader still returns metadata markdown); this only makes the degradation
// visible once per process + countable.
const _readerIssues = { transcriptFetchFailed: 0 };
let _warnedTranscriptFetchFailed = false;

// Single owner for the HTML-entity decode chain. Four hand-copied copies (five
// replaces each) lived at the YouTube transcript, tweet-text, RSS-description
// and XML-tag sites. NOT folded: the reddit comment tail uses `&#x27;` — a
// different escape spelling, so it keeps its own line rather than silently
// changing what this decoder emits.
function _decodeEntities(s) {
  return s
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

// Single owner: social-UA fetch envelope (null on !ok). YouTube page/caption
// fetches keep their different UAs inline (anti-bot camouflage).
async function _uaFetchOk(url, timeoutMs) {
  const resp = await fetch(url, {
    signal: AbortSignal.timeout(timeoutMs),
    headers: { "User-Agent": "Mozilla/5.0 (compatible; YOY-AI-Agent/1.6)" },
  });
  return resp.ok ? resp : null;
}

async function readSocial(url) {
  if (!url || typeof url !== "string") return null;

  try {
    // ── Reddit ──────────────────────────────────────────────────────────────
    // Reddit serves public JSON by appending .json to any thread URL
    // Works for: /comments/, /r/subreddit/, /user/
    if (/reddit\.com\/(r\/|user\/|comments\/)/i.test(url)) {
      const result = await _readReddit(url);
      if (result) return { content: result, platform: "reddit" };
    }

    // ── YouTube ─────────────────────────────────────────────────────────────
    // Extract video ID and fetch transcript via timedtext API
    if (/(youtube\.com\/watch|youtu\.be\/)/i.test(url)) {
      const result = await _readYouTube(url);
      if (result) return { content: result, platform: "youtube" };
    }

    // ── Twitter / X ─────────────────────────────────────────────────────────
    // Use embed endpoint which returns public tweet data without auth
    if (/(twitter\.com|x\.com)\/\w+\/status\/\d+/i.test(url)) {
      const result = await _readTwitter(url);
      if (result) return { content: result, platform: "twitter" };
    }

    // ── RSS / Atom feeds ────────────────────────────────────────────────────
    // Detect XML feed URLs and parse entries
    if (/\/feed\/?|\/rss\/?|\.rss$|\.xml$|\/atom\.xml/i.test(url) ||
        /medium\.com\/feed\//i.test(url)) {
      const result = await _readRSS(url);
      if (result) return { content: result, platform: "rss" };
    }

    // ── Hacker News ─────────────────────────────────────────────────────────
    // HN has a public Firebase API — no auth needed
    if (/news\.ycombinator\.com/i.test(url)) {
      const result = await _readHackerNews(url);
      if (result) return { content: result, platform: "hackernews" };
    }

    return null;
  } catch (e) {
    // Never crash the extraction pipeline — silently fall through to Turndown
    if (global.YOY_DEBUG) console.warn("[SocialReader] Error:", e.message);
    return null;
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
// Reddit Reader — public JSON API
// ═══════════════════════════════════════════════════════════════════════════════
async function _readReddit(url) {
  // Build the .json URL
  let jsonUrl = url.split("?")[0].replace(/\/$/, "");
  if (!jsonUrl.endsWith(".json")) jsonUrl += ".json";
  jsonUrl += "?limit=15&depth=2&raw_json=1";

  const resp = await _uaFetchOk(jsonUrl, 10000);
  if (!resp) return null;

  const data = await resp.json();

  // Reddit thread page: array of [post, comments]
  if (Array.isArray(data) && data.length >= 1) {
    const post = data[0]?.data?.children?.[0]?.data;
    const commentData = data[1]?.data?.children || [];

    if (!post) return null;

    let md = `## r/${post.subreddit} — ${post.title}\n\n`;
    md += `**Author:** u/${post.author}  \n`;
    md += `**Score:** ${post.score} points  \n`;
    md += `**Comments:** ${post.num_comments}  \n`;
    if (post.url && !post.url.includes("reddit.com")) {
      md += `**Link:** ${post.url}  \n`;
    }
    md += `\n`;

    if (post.selftext) {
      // Truncate very long selftext
      const text = post.selftext.substring(0, 4000);
      md += `${text}\n\n`;
    }

    // Top comments (nested 2 levels)
    const topComments = commentData
      .filter((c) => c.kind === "t1" && c.data?.body)
      .slice(0, 8);

    if (topComments.length > 0) {
      md += `---\n\n### Top Comments\n\n`;
      for (const c of topComments) {
        const score = c.data.score ?? 0;
        const author = c.data.author ?? "[deleted]";
        const body = c.data.body.substring(0, 600);
        md += `**u/${author}** (${score} pts):\n\n> ${body.replace(/\n/g, "\n> ")}\n\n`;

        // Top reply (1 level deep)
        const replies = c.data?.replies?.data?.children || [];
        const topReply = replies
          .filter((r) => r.kind === "t1" && r.data?.body)
          .slice(0, 1);
        for (const r of topReply) {
          const rBody = r.data.body.substring(0, 400);
          md += `  ↳ **u/${r.data.author ?? "[deleted]"}** (${r.data.score ?? 0} pts):\n\n  > ${rBody.replace(/\n/g, "\n  > ")}\n\n`;
        }
      }
    }

    return md;
  }

  // Subreddit listing page
  if (data?.data?.children) {
    const posts = data.data.children
      .filter((c) => c.kind === "t3")
      .slice(0, 15);

    let md = `## r/${data.data.children[0]?.data?.subreddit || "reddit"} — Hot Posts\n\n`;
    for (const p of posts) {
      const d = p.data;
      md += `- **${d.title}** (${d.score} pts, ${d.num_comments} comments) — [link](https://reddit.com${d.permalink})\n`;
    }
    return md;
  }

  return null;
}

// ═══════════════════════════════════════════════════════════════════════════════
// YouTube Reader — transcript extraction
// ═══════════════════════════════════════════════════════════════════════════════
async function _readYouTube(url) {
  // Extract video ID
  let videoId = null;
  const watchMatch = url.match(/[?&]v=([^&]+)/);
  const shortMatch = url.match(/youtu\.be\/([^?&]+)/);
  videoId = watchMatch?.[1] || shortMatch?.[1];

  if (!videoId) return null;

  // Fetch video page for metadata
  const resp = await fetch(`https://www.youtube.com/watch?v=${videoId}`, {
    signal: AbortSignal.timeout(12000),
    headers: { "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36" },
  });
  if (!resp.ok) return null;

  const html = await resp.text();

  // Extract title
  const titleMatch = html.match(/<title>([^<]+)<\/title>/i);
  const title = titleMatch ? titleMatch[1].replace(" - YouTube", "").trim() : "Unknown";

  // Extract channel name
  const channelMatch = html.match(/"author":"([^"]+)"/);
  const channel = channelMatch ? channelMatch[1] : "Unknown";

  // Extract description
  let description = "";
  const descMatch = html.match(/"shortDescription":"((?:[^"\\]|\\.)*)"/);
  if (descMatch) {
    description = descMatch[1]
      .replace(/\\n/g, "\n")
      .replace(/\\"/g, '"')
      .substring(0, 3000);
  }

  // Extract view count + publish date
  const viewMatch = html.match(/"viewCount":"(\d+)"/);
  const views = viewMatch ? parseInt(viewMatch[1], 10).toLocaleString() : "N/A";

  const dateMatch = html.match(/"publishDate":"([^"]+)"/) || html.match(/"dateText":\{"simpleText":"([^"]+)"/);
  const pubDate = dateMatch ? dateMatch[1] : "N/A";

  // Try to fetch transcript/captions
  let transcript = "";
  try {
    transcript = await _fetchYouTubeTranscript(html, videoId);
  } catch (e) {
    transcript = ""; // fail-open pinned: metadata markdown still returned
    _readerIssues.transcriptFetchFailed += 1;
    if (!_warnedTranscriptFetchFailed) {
      _warnedTranscriptFetchFailed = true;
      console.warn("[SocialReader] YouTube transcript fetch failed:", e?.message);
    }
  }

  let md = `## YouTube: ${title}\n\n`;
  md += `**Channel:** ${channel}  \n`;
  md += `**Views:** ${views}  \n`;
  md += `**Published:** ${pubDate}  \n`;
  md += `**URL:** https://youtu.be/${videoId}  \n\n`;

  if (description) {
    md += `### Description\n\n${description}\n\n`;
  }

  if (transcript) {
    md += `### Transcript\n\n${transcript}\n`;
  } else {
    md += `### Transcript\n\n*(No captions available for this video)*\n`;
  }

  return md;
}

async function _fetchYouTubeTranscript(html, videoId) {
  // Find caption track URL from the page data
  // YouTube embeds caption tracks in ytInitialPlayerResponse
  const captionMatch = html.match(/"captionTracks":(\[.*?\])/s);
  if (!captionMatch) return "";

  let tracks;
  try {
    tracks = JSON.parse(captionMatch[1]);
  } catch {
    return "";
  }
  if (!Array.isArray(tracks) || tracks.length === 0) return "";

  // Prefer English, then first available
  const englishTrack = tracks.find((t) => t.languageCode?.startsWith("en")) || tracks[0];
  const trackUrl = englishTrack.baseUrl;
  if (!trackUrl) return "";

  // Fetch caption XML
  const capResp = await fetch(trackUrl, {
    signal: AbortSignal.timeout(10000),
    headers: { "User-Agent": "Mozilla/5.0" },
  });
  if (!capResp.ok) return "";

  const xml = await capResp.text();

  // Parse XML <text start="..." dur="...">content</text>
  const segments = [];
  const textRegex = /<text\s+[^>]*>([\s\S]*?)<\/text>/g;
  let m;
  while ((m = textRegex.exec(xml)) !== null) {
    // Decode HTML entities
    const text = _decodeEntities(m[1])
      .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(parseInt(n, 10)))
      .replace(/\n/g, " ")
      .trim();
    if (text) segments.push(text);
  }

  if (segments.length === 0) return "";

  // Join segments into readable paragraphs (~200 words each)
  const words = segments.join(" ").split(/\s+/);
  let result = "";
  let count = 0;
  for (const w of words) {
    result += w + " ";
    count++;
    if (count % 200 === 0) result += "\n\n";
  }

  // Cap at 8000 chars
  return result.substring(0, 8000).trim();
}

// ═══════════════════════════════════════════════════════════════════════════════
// Twitter / X Reader — embed endpoint (no auth)
// ═══════════════════════════════════════════════════════════════════════════════
async function _readTwitter(url) {
  // Extract tweet ID
  const idMatch = url.match(/status\/(\d+)/);
  if (!idMatch) return null;
  const tweetId = idMatch[1];

  // Use Twitter's oEmbed API — public, no auth needed
  const oembedUrl = `https://publish.twitter.com/oembed?url=https://twitter.com/i/web/status/${tweetId}&omit_script=true`;

  const resp = await _uaFetchOk(oembedUrl, 10000);
  if (!resp) return null;

  const data = await resp.json();
  if (!data.html) return null;

  // Extract text from the embed HTML
  const html = data.html;

  // Pull author from the embed
  const authorMatch = html.match(/— ([^<]+)\s*\(@/);
  const author = authorMatch ? authorMatch[1].trim() : "Unknown";

  // Extract tweet text — between blockquote tags
  const textMatch = html.match(/<blockquote[^>]*>([\s\S]*?)<\/blockquote>/);
  let text = "";
  if (textMatch) {
    text = _decodeEntities(textMatch[1]
      .replace(/<p[^>]*>/g, "")
      .replace(/<\/p>/g, "\n")
      .replace(/<a[^>]*href="([^"]*)"[^>]*>([^<]*)<\/a>/g, "[$2]($1)")
      .replace(/<br\s*\/?>/g, "\n")
      .replace(/<[^>]+>/g, ""))
      .trim();
  }

  let md = `## Tweet by ${author}\n\n`;
  md += `${text}\n\n`;
  md += `**URL:** ${url}\n`;

  return md;
}

// ═══════════════════════════════════════════════════════════════════════════════
// RSS / Atom Feed Reader
// ═══════════════════════════════════════════════════════════════════════════════
async function _readRSS(url) {
  const resp = await _uaFetchOk(url, 12000);
  if (!resp) return null;

  const xml = await resp.text();
  const contentType = resp.headers.get("content-type") || "";

  // Verify this is actually an XML feed (not HTML pretending)
  if (!xml.includes("<?xml") && !xml.includes("<rss") && !xml.includes("<feed") && !xml.includes("<rdf")) {
    return null;
  }

  // Parse RSS items (regex-based — no XML parser dependency)
  const items = [];
  const itemRegex = /<item[\s\S]*?<\/item>/gi;
  let m;
  while ((m = itemRegex.exec(xml)) !== null && items.length < 20) {
    const item = m[0];
    const title = _extractXMLTag(item, "title");
    const link = _extractXMLTag(item, "link") || _extractCDATA(item, "link");
    const pubDate = _extractXMLTag(item, "pubDate") || _extractXMLTag(item, "published");
    const desc = _extractXMLTag(item, "description") || _extractXMLTag(item, "summary") || _extractXMLTag(item, "content");
    const creator = _extractXMLTag(item, "dc:creator") || _extractXMLTag(item, "author");

    items.push({ title, link, pubDate, desc, creator });
  }

  // Try Atom format if no RSS items found
  if (items.length === 0) {
    const entryRegex = /<entry[\s\S]*?<\/entry>/gi;
    while ((m = entryRegex.exec(xml)) !== null && items.length < 20) {
      const entry = m[0];
      const title = _extractXMLTag(entry, "title");
      const link = entry.match(/<link[^>]*href="([^"]+)"/i)?.[1] || "";
      const pubDate = _extractXMLTag(entry, "published") || _extractXMLTag(entry, "updated");
      const desc = _extractXMLTag(entry, "summary") || _extractXMLTag(entry, "content");
      const creator = _extractXMLTag(entry, "name") || _extractXMLTag(entry, "author");

      items.push({ title, link, pubDate, desc, creator });
    }
  }

  if (items.length === 0) return null;

  // Extract feed title
  const feedTitle = _extractXMLTag(xml, "title") || "RSS Feed";

  let md = `## 📰 ${feedTitle}\n\n`;
  md += `**Source:** ${url}\n`;
  md += `**Entries:** ${items.length}\n\n---\n\n`;

  for (const item of items) {
    if (item.title) md += `### ${item.title}\n\n`;
    if (item.creator) md += `**By:** ${item.creator}  \n`;
    if (item.pubDate) md += `**Date:** ${item.pubDate}  \n`;
    if (item.link) md += `**Link:** ${item.link}  \n`;
    if (item.desc) {
      // Strip HTML from description, cap length
      const cleanDesc = _decodeEntities(item.desc.replace(/<[^>]+>/g, ""))
        .trim()
        .substring(0, 300);
      if (cleanDesc) md += `${cleanDesc}...\n\n`;
    }
    md += `\n`;
  }

  return md;
}

function _extractXMLTag(xml, tag) {
  const regex = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, "i");
  const m = xml.match(regex);
  if (!m) return "";
  return _decodeEntities(m[1]
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1"))
    .trim();
}

function _extractCDATA(xml, tag) {
  const regex = new RegExp(`<${tag}[^>]*>\\s*<!\\[CDATA\\[([\\s\\S]*?)\\]\\]><\\/${tag}>`, "i");
  const m = xml.match(regex);
  return m ? m[1].trim() : "";
}

// ═══════════════════════════════════════════════════════════════════════════════
// Hacker News Reader — Firebase public API
// ═══════════════════════════════════════════════════════════════════════════════
async function _readHackerNews(url) {
  // Extract story ID from URL
  const idMatch = url.match(/item\?id=(\d+)/);
  if (!idMatch) return null;

  const storyId = idMatch[1];
  const resp = await _uaFetchOk(`https://hacker-news.firebaseio.com/v0/item/${storyId}.json`, 10000);
  if (!resp) return null;

  const story = await resp.json();
  if (!story) return null;

  let md = `## Hacker News: ${story.title || "Unknown"}\n\n`;
  md += `**By:** ${story.by || "N/A"}  \n`;
  md += `**Score:** ${story.score || 0} points  \n`;
  md += `**Comments:** ${story.descendants || 0}  \n`;
  if (story.url) md += `**Link:** ${story.url}  \n`;
  if (story.time) {
    const date = new Date(story.time * 1000).toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" });
    md += `**Date:** ${date}  \n`;
  }
  md += `\n`;

  // Fetch top comments
  if (story.kids && story.kids.length > 0) {
    md += `---\n\n### Top Comments\n\n`;
    const commentIds = story.kids.slice(0, 8);

    // Batch fetch comments
    const commentPromises = commentIds.map(async (cid) => {
      try {
        const cResp = await fetch(`https://hacker-news.firebaseio.com/v0/item/${cid}.json`, {
          signal: AbortSignal.timeout(8000),
        });
        if (!cResp.ok) return null;
        return cResp.json();
      } catch {
        return null;
      }
    });

    const comments = (await Promise.all(commentPromises)).filter(Boolean);

    for (const c of comments) {
      const author = c.by || "[deleted]";
      const score = `(${c.points || 0} pts)`;
      const text = (c.text || "")
        .replace(/<[^>]+>/g, "")
        .replace(/&amp;/g, "&")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&quot;/g, '"')
        .replace(/&#x27;/g, "'")
        .trim()
        .substring(0, 600);
      if (text) {
        md += `**${author}** ${score}:\n\n> ${text.replace(/\n/g, "\n> ")}\n\n`;
      }
    }
  }

  return md;
}

// ═════════════════════════════════════════════════════                          ═
// Exports
// ═══════════════════════════════════════════════════════════════════════════════
module.exports = { readSocial, __laneBCounters: _readerIssues };
