/**
 * Browser-context content extraction.
 *
 * IMPORTANT: This function is serialized and executed inside the headless
 * browser via Playwright's `page.evaluate`. It must be fully self-contained —
 * it may NOT reference anything from the Node module scope.
 *
 * It walks the *rendered* DOM and produces a flat, ordered list of
 * "content blocks" that are completely decoupled from the source HTML/DOM
 * shape, so two structurally-different pages with the same text can still be
 * recognised as equivalent (BRD FR-06..FR-10, §7.3).
 */
export function extractContent(options) {
  const opts = options || {};
  const includeHidden = opts.includeHidden !== false; // default: capture collapsed content

  const BLOCK_TAGS = {
    H1: 'heading', H2: 'heading', H3: 'heading',
    H4: 'heading', H5: 'heading', H6: 'heading',
    P: 'paragraph',
    LI: 'listitem',
    BLOCKQUOTE: 'quote',
    TD: 'tablecell', TH: 'tablecell',
    BUTTON: 'button',
    A: 'link',
    LABEL: 'label',
    FIGCAPTION: 'text', DT: 'text', DD: 'text', CAPTION: 'text', SUMMARY: 'text'
  };

  // Nodes whose content is explicitly excluded (BRD FR-08).
  const SKIP_TAGS = new Set([
    'SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'IMG', 'SVG', 'PICTURE',
    'VIDEO', 'AUDIO', 'CANVAS', 'IFRAME', 'OBJECT', 'EMBED', 'MAP', 'AREA'
  ]);

  function normalize(s) {
    return (s || '')
      .replace(/[\u200B-\u200D\uFEFF\u00AD]/g, '') // zero-width / soft hyphen
      .replace(/\s+/g, ' ')
      .trim();
  }

  function isHidden(el) {
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') {
      return true;
    }
    if (el.getAttribute && el.getAttribute('aria-hidden') === 'true') return true;
    return false;
  }

  // Overlay dialogs (Bootstrap-style modals, lightboxes, pop-ups) are shown
  // only after an explicit user gesture and cover the whole page. Their text
  // is not part of the linear, on-load page content and is frequently present
  // in one environment but lazy-loaded (or absent) in another, so it must not
  // be compared as page content. Inline accordions / tabs / <details> are NOT
  // matched here (they are not positioned overlays), so they still get captured.
  function isModalRoot(el) {
    if (!el.getAttribute) return false;
    const role = el.getAttribute('role');
    if (role === 'dialog' || role === 'alertdialog') return true;
    if (el.getAttribute('aria-modal') === 'true') return true;
    const cls = el.className && el.className.toString ? el.className.toString() : '';
    if (/(^|[\s_-])(modal|lightbox|popup|overlay)([\s_-]|$)/i.test(cls)) {
      const pos = window.getComputedStyle(el).position;
      if (pos === 'fixed' || pos === 'absolute') return true;
    }
    return false;
  }

  const blocks = [];
  let order = 0;
  const blockSelector = Object.keys(BLOCK_TAGS).join(',');

  function rectOf(el) {
    const r = el.getBoundingClientRect();
    return {
      x: Math.round(r.left + window.scrollX),
      y: Math.round(r.top + window.scrollY),
      w: Math.round(r.width),
      h: Math.round(r.height)
    };
  }

  function push(type, level, text, el, hidden) {
    const norm = normalize(text);
    if (!norm) return;
    blocks.push({
      type,
      level: level || null,
      text: norm,
      order: order++,
      path: cssPath(el),
      rect: rectOf(el),
      hidden: !!hidden
    });
  }

  function cssPath(el) {
    const parts = [];
    let node = el;
    let depth = 0;
    while (node && node.nodeType === 1 && depth < 6) {
      let selector = node.tagName.toLowerCase();
      if (node.id) {
        selector += '#' + node.id;
        parts.unshift(selector);
        break;
      }
      const parent = node.parentElement;
      if (parent) {
        const sameTag = Array.from(parent.children).filter(c => c.tagName === node.tagName);
        if (sameTag.length > 1) {
          selector += ':nth-of-type(' + (sameTag.indexOf(node) + 1) + ')';
        }
      }
      parts.unshift(selector);
      node = node.parentElement;
      depth++;
    }
    return parts.join(' > ');
  }

  function walk(el, hiddenAncestor) {
    if (!el || el.nodeType !== 1) return;
    if (SKIP_TAGS.has(el.tagName)) return;
    // Skip overlay dialog / modal / pop-up subtrees entirely (see isModalRoot).
    if (isModalRoot(el)) return;

    // Track hidden state so collapsed/interactive content (accordions, tabs,
    // <details>, "read more") is still captured when includeHidden is on.
    const hidden = hiddenAncestor || isHidden(el);
    if (hidden && !includeHidden) return;

    // display:none elements report empty innerText (it is layout-aware), so
    // fall back to textContent for hidden content.
    const textOf = node => (hidden ? node.textContent : (node.innerText || node.textContent));

    const type = BLOCK_TAGS[el.tagName];
    if (type) {
      const level = /^H[1-6]$/.test(el.tagName) ? Number(el.tagName[1]) : null;
      // Capture this element's text as a single block and do NOT descend,
      // which avoids double-counting nested inline elements.
      push(type, level, textOf(el), el, hidden);
      return;
    }

    // Not a recognised block tag. If it directly carries text and contains no
    // block-level descendants, treat the whole element as one text block
    // (handles div/span text carriers — BRD FR-07). Otherwise descend.
    const hasBlockDescendant = el.querySelector(blockSelector) !== null;
    if (!hasBlockDescendant) {
      const text = textOf(el);
      if (normalize(text)) {
        push('text', null, text, el, hidden);
        return;
      }
    }

    for (const child of el.children) walk(child, hidden);
  }

  const root = document.body;
  if (root) walk(root, false);

  // Dedicated links pass — the main block walker stops at the first recognised
  // block tag (e.g. <p>, <li>) and never descends into it, so <a>/<button>/<label>
  // children are never captured as type 'link'/'button'/'label'. We do a
  // separate querySelectorAll pass to ensure every anchor, button and label with
  // meaningful text is represented, deduped by normalised text+href key.
  const linkSeen = new Set();
  const LINK_SELECTORS = [
    ['a[href]', 'link'],
    ['button', 'button'],
    ['label', 'label']
  ];
  for (const [selector, type] of LINK_SELECTORS) {
    for (const el of document.querySelectorAll(selector)) {
      const text = normalize(el.innerText || el.textContent);
      if (!text) continue;
      // Skip modals.
      let ancestor = el;
      let inModal = false;
      while (ancestor) { if (isModalRoot(ancestor)) { inModal = true; break; } ancestor = ancestor.parentElement; }
      if (inModal) continue;
      const hidden = isHidden(el);
      if (hidden && !includeHidden) continue;
      const href = el.getAttribute && el.getAttribute('href');
      const dedupeKey = `${type}::${text}::${href || ''}`;
      if (linkSeen.has(dedupeKey)) continue;
      linkSeen.add(dedupeKey);
      blocks.push({
        type,
        level: null,
        text,
        order: order++,
        path: cssPath(el),
        rect: rectOf(el),
        hidden: !!hidden,
        href: href || null
      });
    }
  }

  // Metadata (BRD FR-03 / §7.4) plus third-party integration URLs.
  const meta = [];
  const pushMeta = (type, text, path) => {
    const norm = normalize(text);
    if (!norm) return;
    meta.push({
      type,
      level: null,
      text: norm,
      order: order++,
      path: path || null,
      rect: null,
      hidden: false
    });
  };

  const title = document.querySelector('title');
  if (title && normalize(title.textContent)) {
    pushMeta('meta-title', title.textContent, 'title');
  }

  const desc = document.querySelector('meta[name="description" i]');
  if (desc && normalize(desc.getAttribute('content'))) {
    pushMeta('meta-description', desc.getAttribute('content'), 'meta[name=description]');
  }

  const canonical = document.querySelector('link[rel~="canonical" i]');
  if (canonical && canonical.getAttribute('href')) {
    pushMeta('meta-canonical', canonical.getAttribute('href'), 'link[rel~=canonical]');
  }

  // Generic meta tags (og:, twitter:, robots, viewport, etc.).
  for (const el of document.querySelectorAll('meta')) {
    const name = normalize(el.getAttribute('name'));
    const prop = normalize(el.getAttribute('property'));
    const httpEquiv = normalize(el.getAttribute('http-equiv'));
    const itemProp = normalize(el.getAttribute('itemprop'));
    const charset = normalize(el.getAttribute('charset'));

    const key = name || prop || httpEquiv || itemProp || (charset ? 'charset' : '');
    if (!key) continue;

    // Already captured in dedicated meta types above.
    if (key.toLowerCase() === 'description') continue;

    const val = normalize(el.getAttribute('content')) || charset;
    if (!val) continue;
    pushMeta('meta-tag', `${key}=${val}`, `meta[${key}]`);
  }

  function normalizeUrl(raw) {
    try {
      return new URL(raw, location.href).href;
    } catch {
      return null;
    }
  }

  function apex(hostname) {
    const parts = (hostname || '').split('.').filter(Boolean);
    if (parts.length < 2) return hostname || '';
    return parts.slice(-2).join('.');
  }

  function isThirdParty(url) {
    try {
      const u = new URL(url);
      const thisApex = apex(location.hostname);
      const thatApex = apex(u.hostname);
      return thisApex && thatApex ? thisApex !== thatApex : u.hostname !== location.hostname;
    } catch {
      return false;
    }
  }

  function classifyThirdParty(url) {
    const s = (url || '').toLowerCase();
    if (
      /google-analytics|gtag|analytics|segment|mixpanel|amplitude|matomo|hotjar|clarity|heap|rudderstack/.test(s)
    ) {
      return 'thirdparty-analytics';
    }
    if (
      /googletagmanager|gtm\.js|adobedtm|launch|tealium|ensighten|tagmanager/.test(s)
    ) {
      return 'thirdparty-tagmanager';
    }
    if (
      /intercom|drift|zendesk|livechat|freshchat|tawk|chatbot|hubspot.*chat|salesiq/.test(s)
    ) {
      return 'thirdparty-chatbot';
    }
    if (
      /doubleclick|googlesyndication|adservice|adsystem|taboola|outbrain/.test(s)
    ) {
      return 'thirdparty-ads';
    }
    return 'thirdparty-other';
  }

  // Third-party resources (scripts/iframes/links/pixels) used by the page.
  const thirdPartySeen = new Set();
  const resourceSelectors = [
    ['script[src]', 'src'],
    ['iframe[src]', 'src'],
    ['img[src]', 'src'],
    ['link[href]', 'href'],
    ['source[src]', 'src'],
    ['video[src]', 'src'],
    ['audio[src]', 'src'],
    ['embed[src]', 'src'],
    ['object[data]', 'data']
  ];

  for (const [selector, attr] of resourceSelectors) {
    for (const el of document.querySelectorAll(selector)) {
      const raw = el.getAttribute(attr);
      const full = normalizeUrl(raw);
      if (!full) continue;
      if (!isThirdParty(full)) continue;
      if (thirdPartySeen.has(full)) continue;
      thirdPartySeen.add(full);

      const rel = normalize(el.getAttribute && el.getAttribute('rel'));
      const kind = classifyThirdParty(full);
      const path = rel ? `${el.tagName.toLowerCase()}[rel=${rel}]` : el.tagName.toLowerCase();
      pushMeta(kind, full, path);
    }
  }

  const dimensions = {
    width: Math.max(
      document.documentElement.scrollWidth,
      document.body ? document.body.scrollWidth : 0
    ),
    height: Math.max(
      document.documentElement.scrollHeight,
      document.body ? document.body.scrollHeight : 0
    )
  };

  return {
    finalUrl: location.href,
    title: title ? normalize(title.textContent) : '',
    dimensions,
    blocks: blocks.concat(meta)
  };
}
