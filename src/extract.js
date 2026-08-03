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

  // Metadata (BRD FR-03 / §7.4) — tagged separately so it can be filtered.
  const meta = [];
  const title = document.querySelector('title');
  if (title && normalize(title.textContent)) {
    meta.push({ type: 'meta-title', level: null, text: normalize(title.textContent), order: order++, path: 'title', rect: null });
  }
  const desc = document.querySelector('meta[name="description"]');
  if (desc && normalize(desc.getAttribute('content'))) {
    meta.push({ type: 'meta-description', level: null, text: normalize(desc.getAttribute('content')), order: order++, path: 'meta[name=description]', rect: null });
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
