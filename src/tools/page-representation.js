/**
 * page-representation.js — YOY Smart Page Representation
 *
 * Replaces the naive htmlToText() that dumps 27,000+ token raw text blobs.
 * Instead, builds a structured page representation (~3,000-5,000 tokens) that
 * contains everything the LLM needs: landmarks, headings, interactive elements,
 * forms, and content — with hash-based element IDs for click targeting.
 *
 * Inspired by: Vercel Agent Browser, Browser Use, and OpenBrowser MCP patterns.
 *
 * TOKEN SAVINGS: ~6x reduction compared to raw htmlToText()
 */

/**
 * Single owner for best-effort page-representation trails (debt beat
 * 2026-11-18 22:01). Was: 7 void `.catch(() => …)` swallows + 2 comment-only
 * empty catches — every failure now leaves a bounded trail behind
 * global.YOY_DEBUG (house style, cf. worktree-zone.js / ingestion-coordinator).
 * Never throws — these paths stay best-effort by contract.
 */
function repIssue(op, e) {
  if (global.YOY_DEBUG) console.warn('[PageRepresentation]', op, 'failed:', (e && e.message) || e);
}

/**
 * Build a structured page representation from a Playwright Page object.
 * Orchestrator only — each section lives in its own single-owner helper below
 * (was: one CC-44 monolith chaining all seven sections inline).
 * Returns a compact text format that the LLM can understand and act on.
 *
 * @param {import('playwright').Page} page
 * @param {object} opts — { maxTokens: 5000, includeForms: true, includeLinks: true }
 * @returns {Promise<{ text: string, elements: Array, tokenEstimate: number }>}
 */
async function buildPageRepresentation(page, opts = {}) {
  const maxTokens = opts.maxTokens || 5000;
  const includeForms = opts.includeForms !== false;
  const includeLinks = opts.includeLinks !== false;

  const meta = await collectMeta(page);
  const textParts = renderMeta(meta);

  const landmarks = await collectLandmarks(page);
  if (landmarks.length > 0) textParts.push('## Landmarks', ...landmarks.map((lm) => `  [${lm.label}] ${lm.text.substring(0, 150)}`), '');

  const headings = await collectHeadings(page);
  if (headings.length > 0) textParts.push(...renderHeadings(headings));

  const interactive = await collectInteractive(page);
  if (interactive.length > 0) textParts.push('## Interactive Elements', ...renderInteractive(interactive), '');

  if (includeForms) {
    const forms = await collectForms(page);
    if (forms.length > 0) textParts.push(...renderForms(forms));
  }

  const content = await collectContent(page);
  if (content) textParts.push('## Content', content, '');

  if (includeLinks) {
    const links = await collectLinks(page);
    if (links.length > 0) textParts.push('## Links', ...renderLinks(links));
  }

  return assemble(textParts, interactive, maxTokens);
}

/** Section 1 — page metadata. */
async function collectMeta(page) {
  return page.evaluate(() => {
    return {
      title: document.title || '',
      url: window.location.href,
      description: document.querySelector('meta[name="description"]')?.content || '',
      h1: document.querySelector('h1')?.textContent?.trim() || '',
    };
  }).catch((e) => {
    repIssue('meta evaluate', e);
    return { title: '', url: '', description: '', h1: '' };
  });
}

function renderMeta(meta) {
  const textParts = [];
  textParts.push(`# ${meta.title || 'Untitled Page'}`);
  textParts.push(`URL: ${meta.url}`);
  if (meta.description) textParts.push(`Description: ${meta.description}`);
  if (meta.h1 && meta.h1 !== meta.title) textParts.push(`H1: ${meta.h1}`);
  textParts.push('');
  return textParts;
}

/** Section 2 — landmarks & navigation (max 3 per type). */
async function collectLandmarks(page) {
  return page.evaluate(() => {
    const results = [];
    const landmarkSelectors = [
      ['header', 'Header'],
      ['nav', 'Navigation'],
      ['main', 'Main Content'],
      ['aside', 'Sidebar'],
      ['footer', 'Footer'],
      ['[role="banner"]', 'Banner'],
      ['[role="navigation"]', 'Nav'],
      ['[role="main"]', 'Main'],
      ['[role="contentinfo"]', 'Content Info'],
      ['[role="search"]', 'Search'],
    ];

    for (const [sel, label] of landmarkSelectors) {
      const els = document.querySelectorAll(sel);
      els.forEach((el, i) => {
        if (i < 3) { // max 3 per type
          const text = el.textContent?.trim().substring(0, 200);
          if (text) results.push({ label, text });
        }
      });
    }
    return results;
  }).catch((e) => {
    repIssue('landmarks evaluate', e);
    return [];
  });
}

/** Section 3 — headings hierarchy (cap 50). Single owner of the heading
 * render shape; the regex HTML path feeds the same owner via buildPageRepresentationFromHTML. */
async function collectHeadings(page) {
  return page.evaluate(() => {
    const results = [];
    const allHeadings = document.querySelectorAll('h1, h2, h3, h4');
    allHeadings.forEach((h, i) => {
      if (i < 50) { // cap at 50 headings
        const text = h.textContent?.trim();
        if (text && text.length > 0) {
          results.push({ level: parseInt(h.tagName[1], 10), text: text.substring(0, 200) });
        }
      }
    });
    return results;
  }).catch((e) => {
    repIssue('headings evaluate', e);
    return [];
  });
}

function renderHeadings(headings) {
  const parts = ['## Headings'];
  for (const h of headings) {
    const indent = '  '.repeat(h.level - 1);
    parts.push(`${indent}H${h.level}: ${h.text}`);
  }
  parts.push('');
  return parts;
}

/** Section 4 — interactive elements (cap 60, hash-based ids for click targeting). */
async function collectInteractive(page) {
  return page.evaluate(() => {
    const results = [];
    const clickables = document.querySelectorAll(
      'a[href], button, [role="button"], [onclick], input[type="submit"], input[type="button"], [tabindex]'
    );

    clickables.forEach((el, i) => {
      if (i >= 60) return; // cap at 60 elements

      const text = (el.textContent || el.getAttribute('aria-label') || el.getAttribute('title') || '').trim();
      const href = el.getAttribute('href') || '';
      const type = el.tagName.toLowerCase();
      const role = el.getAttribute('role') || '';

      // Skip if no visible text and no aria-label
      if (!text && !href) return;
      // Skip hidden elements
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return;

      // Assign a hash-based ID for targeting
      const id = `el_${i.toString(36)}`;
      el.setAttribute('data-yoy-id', id);

      let label = text.substring(0, 80);
      if (type === 'a' && href) {
        label = label || href.substring(0, 60);
      }
      if (role === 'button') {
        label = `[button] ${label}`;
      }

      results.push({ id, type, label, href: href.substring(0, 100) });
    });

    return results;
  }).catch((e) => {
    repIssue('interactive evaluate', e);
    return [];
  });
}

function renderInteractive(interactive) {
  const out = [];
  for (const el of interactive) {
    const parts = [`  [${el.id}] ${el.label}`];
    if (el.href && el.href !== '#' && !el.href.startsWith('javascript:')) {
      parts.push(`→ ${el.href}`);
    }
    out.push(parts.join(' '));
  }
  return out;
}

/** Section 5 — forms (max 5, max 30 fields, password/hidden filtered for privacy). */
async function collectForms(page) {
  return page.evaluate(() => {
    const results = [];
    const formEls = document.querySelectorAll('form');
    formEls.forEach((form, fi) => {
      if (fi >= 5) return; // max 5 forms
      const inputs = form.querySelectorAll('input, select, textarea');
      const fields = [];
      inputs.forEach((input, ii) => {
        if (ii >= 30) return;
        const name = input.getAttribute('name') || input.getAttribute('id') || '';
        const type = input.getAttribute('type') || input.tagName.toLowerCase();
        const placeholder = input.getAttribute('placeholder') || '';
        const label = input.getAttribute('aria-label') || '';
        const required = input.hasAttribute('required') ? ' *' : '';

        // Skip password fields — privacy
        if (type === 'password' || type === 'hidden') return;

        fields.push({
          name: name.substring(0, 40),
          type,
          placeholder: placeholder.substring(0, 50),
          label: label.substring(0, 50),
          required,
        });
      });
      if (fields.length > 0) {
        results.push({ formIndex: fi, fields });
      }
    });
    return results;
  }).catch((e) => {
    repIssue('forms evaluate', e);
    return [];
  });
}

function renderForms(forms) {
  const textParts = ['## Forms'];
  for (const form of forms) {
    textParts.push(`  Form #${form.formIndex}:`);
    for (const f of form.fields) {
      const parts = [`    [${f.type}] ${f.name || f.label || f.placeholder || 'unnamed'}`];
      if (f.placeholder) parts.push(`(placeholder: "${f.placeholder}")`);
      if (f.label) parts.push(`(label: "${f.label}")`);
      parts.push(f.required);
      textParts.push(parts.join(' '));
    }
  }
  textParts.push('');
  return textParts;
}

/** Section 6 — main content text (compact, cap ~1,500 tokens). */
async function collectContent(page) {
  return page.evaluate(() => {
    // Get text from main content areas, skip nav/footer/script
    const main = document.querySelector('main, [role="main"], article, .content, .main-content') || document.body;
    if (!main) return '';

    // Clone and remove noise
    const clone = main.cloneNode(true);
    clone.querySelectorAll('script, style, nav, footer, header, .ad, .sidebar, .menu').forEach(e => e.remove());

    // Get text with structure
    const walker = document.createTreeWalker(clone, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        const text = node.textContent?.trim();
        if (!text || text.length < 2) return NodeFilter.FILTER_REJECT;
        // Skip if parent is a script/style
        const parent = node.parentElement;
        if (!parent) return NodeFilter.FILTER_REJECT;
        const tag = parent.tagName.toLowerCase();
        if (['script', 'style', 'noscript'].includes(tag)) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      },
    });

    const lines = [];
    let node;
    let totalChars = 0;
    const MAX_CHARS = 6000; // ~1,500 tokens
    while ((node = walker.nextNode()) && totalChars < MAX_CHARS) {
      const text = node.textContent.trim();
      if (text.length > 0) {
        lines.push(text);
        totalChars += text.length + 1;
      }
    }
    return lines.join('\n');
  }).catch((e) => {
    repIssue('content evaluate', e);
    return '';
  });
}

/** Section 7 — links summary (compact, deduped, cap 20). */
async function collectLinks(page) {
  return page.evaluate(() => {
    const results = [];
    const anchors = document.querySelectorAll('a[href]');
    const seen = new Set();
    anchors.forEach((a) => {
      const href = a.getAttribute('href');
      if (!href || href.startsWith('#') || href.startsWith('javascript:')) return;
      try {
        const url = new URL(href, window.location.href).toString();
        if (seen.has(url)) return;
        seen.add(url);
        const text = (a.textContent || '').trim().substring(0, 60);
        results.push({ text, url });
      } catch (_) {
        // was comment-only empty catch — malformed/unresolvable href must never
        // kill the whole links summary (browser-context, best-effort), but it
        // now leaves a bounded trail instead of vanishing.
        repIssue('per-link href parse', _);
      }
    });
    return results.slice(0, 20);
  }).catch((e) => {
    repIssue('links evaluate', e);
    return [];
  });
}

function renderLinks(links) {
  const out = [];
  for (const link of links) {
    out.push(`  ${link.text || '(unnamed)'} → ${link.url.substring(0, 80)}`);
  }
  return out;
}

/** Assemble final text with token budget (truncate from the end, keep metadata + headings + interactive). */
function assemble(textParts, interactive, maxTokens) {
  const text = textParts.join('\n');
  const tokenEstimate = Math.ceil(text.length / 4); // ~4 chars per token

  let finalText = text;
  if (tokenEstimate > maxTokens) {
    const maxChars = maxTokens * 4;
    finalText = text.substring(0, maxChars) + '\n[... page content truncated ...]';
  }

  return {
    text: finalText,
    elements: interactive,
    tokenEstimate: Math.ceil(finalText.length / 4),
  };
}

function htmlHeadingParts(html) {
  const headings = [];
  const hRe = /<h([1-4])[^>]*>(.*?)<\/h\1>/gi;
  let m;
  while ((m = hRe.exec(html)) !== null && headings.length < 30) {
    const text = m[2].replace(/<[^>]+>/g, '').trim();
    if (text) headings.push({ level: parseInt(m[1], 10), text: text.substring(0, 150) });
  }
  return renderHeadings(headings); // single owner of the heading render shape (was: duplicated block)
}

function htmlLinkParts(html, url) {
  const parts = [];
  const seen = new Set();
  const linkRe = /<a[^>]+href=["']([^"']+)["'][^>]*>(.*?)<\/a>/gi;
  let m;
  while ((m = linkRe.exec(html)) !== null && parts.length < 20) {
    const href = m[1];
    const text = m[2].replace(/<[^>]+>/g, '').trim();
    if (!href || href.startsWith('#') || href.startsWith('javascript:') || !text) continue;
    try {
      const fullUrl = new URL(href, url).toString();
      if (!seen.has(fullUrl)) {
        seen.add(fullUrl);
        parts.push(`  ${text.substring(0, 60)} → ${fullUrl.substring(0, 80)}`);
      }
    } catch (_) {
      // was comment-only empty catch — malformed/unresolvable href is a per-link
      // skip, but the swallow now leaves a bounded trail (same owner as DOM path).
      repIssue('per-link href parse (html)', _);
    }
  }
  return parts.length > 0 ? ['## Links', ...parts, ''] : [];
}

function htmlFormParts(html) {
  const parts = [];
  const formRe = /<form[^>]*>([\s\S]*?)<\/form>/gi;
  let formMatch;
  let formIdx = 0;
  while ((formMatch = formRe.exec(html)) !== null && formIdx < 3) {
    const inputs = [];
    const inputRe = /<input\b([^>]*)>/gi;
    let im;
    while ((im = inputRe.exec(formMatch[1])) !== null && inputs.length < 15) {
      // type= must come from the full attribute set so name/id listed first cannot mask type="password" (privacy filter bypass)
      const ctrlType = (im[1].match(/\btype\s*=\s*["']([^"']*)["']/i) || [])[1]?.toLowerCase() || '';
      if (ctrlType === 'password' || ctrlType === 'hidden') continue;
      const val = (im[1].match(/\b(?:name|id|placeholder)\s*=\s*["']([^"']*)["']/i) || [])[1] || '';
      if (val) inputs.push(val.substring(0, 40));
    }
    if (inputs.length > 0) parts.push(`## Form #${formIdx}`, `  Fields: ${inputs.join(', ')}`, '');
    formIdx++;
  }
  return parts;
}

function cleanHtmlContent(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<nav[\s\S]*?<\/nav>/gi, '')
    .replace(/<footer[\s\S]*?<\/footer>/gi, '')
    .replace(/<header[\s\S]*?<\/header>/gi, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim()
    .substring(0, 4000); // ~1,000 tokens max for content
}

/**
 * Build a page representation from raw HTML (for node-fetch path — no Playwright).
 * Uses regex-based parsing — less accurate but still much better than htmlToText().
 *
 * @param {string} html
 * @param {string} url
 * @returns {{ text: string, tokenEstimate: number }}
 */
function buildPageRepresentationFromHTML(html, url) {
  if (!html) return { text: '', tokenEstimate: 0 };

  const parts = [];

  // Title
  const titleMatch = html.match(/<title[^>]*>(.*?)<\/title>/i);
  const title = titleMatch ? titleMatch[1].trim() : 'Untitled';
  parts.push(`# ${title}`);
  parts.push(`URL: ${url || 'unknown'}`);

  // Meta description
  const descMatch = html.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)["']/i);
  if (descMatch) parts.push(`Description: ${descMatch[1]}`);

  parts.push('');

  parts.push(...htmlHeadingParts(html), ...htmlLinkParts(html, url), ...htmlFormParts(html));

  // Content text (clean)
  const content = cleanHtmlContent(html);

  if (content) {
    parts.push('## Content');
    parts.push(content);
  }

  const text = parts.join('\n');
  return {
    text,
    tokenEstimate: Math.ceil(text.length / 4),
  };
}

/**
 * Find an element by its data-yoy-id attribute and return a CSS selector for it.
 * Used after buildPageRepresentation to click elements the LLM references.
 *
 * @param {import('playwright').Page} page
 * @param {string} yoyId — e.g. "el_0", "el_1a"
 * @returns {Promise<string|null>} CSS selector string, or null if not found
 */
async function resolveElementSelector(page, yoyId) {
  if (!yoyId) return null;
  // yoyId comes from LLM output. Constrain it to the charset YOY actually
  // generates (base36 id with a type prefix) before interpolating it into a
  // CSS selector, so a crafted id cannot break out of the attribute selector.
  if (!/^[A-Za-z0-9_-]+$/.test(yoyId)) return null;
  const selector = `[data-yoy-id="${yoyId}"]`;
  const exists = await page.$(selector).catch(() => null);
  return exists ? selector : null;
}

module.exports = {
  buildPageRepresentation,
  buildPageRepresentationFromHTML,
  resolveElementSelector,
};
