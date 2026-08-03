import { chromium } from 'playwright';
import { extractContent } from './extract.js';

let browserPromise = null;

/**
 * Lazily launch a single shared Chromium instance and reuse it across
 * requests (BRD NFR: performance). Each comparison still gets an isolated
 * browser context so cookies/state never leak between pages.
 */
function getBrowser() {
  if (!browserPromise) {
    browserPromise = chromium.launch({
      headless: true,
      args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage']
    });
  }
  return browserPromise;
}

export async function closeBrowser() {
  if (browserPromise) {
    const browser = await browserPromise;
    await browser.close();
    browserPromise = null;
  }
}

/**
 * Render a URL in a headless browser, wait for a JS-rendered / network-idle
 * state, then extract structure-agnostic content blocks (BRD FR-06..FR-10).
 *
 * @param {string} url
 * @param {{ timeout?: number, includeHidden?: boolean }} [options]
 * @returns {Promise<{ status: number, finalUrl: string, title: string, blocks: Array }>}
 */
export async function renderAndExtract(url, options = {}) {
  const timeout = options.timeout ?? 20000;
  const includeHidden = options.includeHidden !== false;
  const browser = await getBrowser();
  const context = await browser.newContext({
    userAgent:
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 ' +
      '(KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36 ContentCompareBot/1.0',
    viewport: { width: 1440, height: 900 },
    ignoreHTTPSErrors: false
  });

  const page = await context.newPage();

  try {
    let response;
    try {
      response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout });
    } catch (err) {
      throw new RenderError(`Failed to load page: ${err.message}`, 'LOAD_FAILED');
    }

    if (!response) {
      throw new RenderError('No response received from the server.', 'NO_RESPONSE');
    }

    const status = response.status();
    if (status >= 400) {
      throw new RenderError(`Page returned HTTP ${status}.`, 'HTTP_ERROR', status);
    }

    // Give client-side frameworks a chance to hydrate, then settle on idle.
    try {
      await page.waitForLoadState('networkidle', { timeout });
    } catch {
      // networkidle can time out on pages with long-polling/analytics; the DOM
      // is usually already usable, so continue rather than failing outright.
    }
    await page.waitForTimeout(500);

    // Reveal interactive/collapsed content (accordions, <details>, tabs,
    // "read more") so it is present in both the screenshot and the extracted
    // blocks. Content parity must not depend on a user clicking to expand.
    if (includeHidden) {
      await revealInteractiveContent(page);
    }

    // Capture a full-page screenshot first. Playwright scrolls the page to
    // stitch the image, which also triggers lazy-loaded content so the layout
    // (and therefore the block bounding boxes extracted next) matches the image.
    const screenshot = await page.screenshot({ fullPage: true, type: 'png' });

    const data = await page.evaluate(extractContent, { includeHidden });

    return { status, screenshot, ...data };
  } finally {
    await context.close();
  }
}

/**
 * Best-effort, structure-agnostic expansion of collapsed content so accordion /
 * tab / disclosure panels are captured. Uses only standard signals (native
 * <details>, ARIA disclosure attributes, the [hidden] attribute) rather than
 * site-specific class names, then lets layout/animation settle.
 */
async function revealInteractiveContent(page) {
  try {
    await page.evaluate(() => {
      // Overlay dialogs (Bootstrap-style modals / lightboxes / pop-ups) are
      // triggered by an explicit user gesture and cover the page — never force
      // them open, or they would obscure the screenshot and inject asymmetric
      // content into the comparison.
      const isModal = el => {
        if (!el || !el.getAttribute) return false;
        const role = el.getAttribute('role');
        if (role === 'dialog' || role === 'alertdialog') return true;
        if (el.getAttribute('aria-modal') === 'true') return true;
        const cls = el.className && el.className.toString ? el.className.toString() : '';
        if (/(^|[\s_-])(modal|lightbox|popup|overlay)([\s_-]|$)/i.test(cls)) {
          const pos = getComputedStyle(el).position;
          if (pos === 'fixed' || pos === 'absolute') return true;
        }
        return false;
      };
      const insideModal = el => {
        for (let n = el; n; n = n.parentElement) if (isModal(n)) return true;
        return false;
      };

      // Native disclosure widgets.
      document.querySelectorAll('details').forEach(d => {
        if (!insideModal(d)) d.open = true;
      });

      // ARIA disclosure/accordion/tab triggers: mark expanded/selected and
      // reveal the element they control (unless that target is a modal).
      document.querySelectorAll('[aria-expanded="false"]').forEach(el => {
        if (insideModal(el)) return;
        const id = el.getAttribute('aria-controls');
        const target = id ? document.getElementById(id) : null;
        if (target && isModal(target)) return; // trigger opens a modal — skip
        el.setAttribute('aria-expanded', 'true');
        if (target) {
          target.hidden = false;
          target.removeAttribute('hidden');
          target.setAttribute('aria-hidden', 'false');
        }
      });

      // Hidden tab panels.
      document.querySelectorAll('[role="tabpanel"][hidden], [role="tabpanel"][aria-hidden="true"]').forEach(el => {
        if (insideModal(el)) return;
        el.hidden = false;
        el.removeAttribute('hidden');
        el.setAttribute('aria-hidden', 'false');
      });

      // Generic [hidden] attribute (not CSS display:none, which we leave alone
      // to avoid unhiding menus/modals that were never meant to be inline).
      document.querySelectorAll('[hidden]').forEach(el => {
        if (!insideModal(el)) el.removeAttribute('hidden');
      });
    });
    // Allow expansion animations / lazy content to settle.
    await page.waitForTimeout(500);
  } catch {
    // Revealing is best-effort; never fail the whole comparison because of it.
  }
}

export class RenderError extends Error {
  constructor(message, code, httpStatus) {
    super(message);
    this.name = 'RenderError';
    this.code = code;
    this.httpStatus = httpStatus;
  }
}
