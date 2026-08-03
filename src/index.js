import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import express from 'express';
import cors from 'cors';

import { assertSafeUrl, UrlValidationError } from './ssrf.js';
import { renderAndExtract, RenderError, closeBrowser } from './render.js';
import { compareBlocks } from './diff.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 3001;
const PUBLIC_URL = process.env.RAILWAY_PUBLIC_DOMAIN
  ? `https://${process.env.RAILWAY_PUBLIC_DOMAIN}`
  : (process.env.PUBLIC_URL || '');

const app = express();
app.use(cors());
app.use(express.json({ limit: '256kb' }));

/**
 * In-memory store for the rendered page screenshots so the frontend can display
 * the actual pages with highlight overlays. Kept small and short-lived; this is
 * a self-hosted single-user MVP tool, not a multi-tenant service.
 */
const MAX_SCREENSHOTS = 20;
const SCREENSHOT_TTL_MS = 30 * 60 * 1000;
const screenshotStore = new Map();

function storeScreenshots(refBuffer, candBuffer) {
  const id = crypto.randomUUID();
  screenshotStore.set(id, { ref: refBuffer, cand: candBuffer, createdAt: Date.now() });
  // Evict expired or excess entries (oldest first).
  const now = Date.now();
  for (const [key, val] of screenshotStore) {
    if (now - val.createdAt > SCREENSHOT_TTL_MS) screenshotStore.delete(key);
  }
  while (screenshotStore.size > MAX_SCREENSHOTS) {
    const oldestKey = screenshotStore.keys().next().value;
    screenshotStore.delete(oldestKey);
  }
  return id;
}

/** Scope filter (BRD FR-03). Maps a scope key to the block types it keeps. */
const SCOPE_TYPES = {
  headings: new Set(['heading']),
  body: new Set(['paragraph', 'listitem', 'quote', 'tablecell', 'text']),
  links: new Set(['link', 'button', 'label'])
};

function isMetadataType(type) {
  return typeof type === 'string' && (type.startsWith('meta-') || type.startsWith('thirdparty-'));
}

function filterBlocks(blocks, scope, includeMetadata) {
  let out = blocks;
  if (scope === 'metadata') {
    out = out.filter(b => isMetadataType(b.type));
  } else if (scope && scope !== 'all' && SCOPE_TYPES[scope]) {
    out = out.filter(b => SCOPE_TYPES[scope].has(b.type));
  } else {
    // "all" scope: metadata is opt-in (BRD FR-03 / §7.4 open question).
    if (!includeMetadata) out = out.filter(b => !isMetadataType(b.type));
  }
  return out;
}

/**
 * Render, extract, filter and diff a single reference/candidate URL pair.
 * Shared by the single-pair endpoint and the batch worker so both stay in sync.
 * @param {{referenceUrl:string, candidateUrl:string, scope?:string, includeMetadata?:boolean, includeHidden?:boolean, threshold?:number}} params
 */
async function runComparePair({ referenceUrl, candidateUrl, scope = 'all', includeMetadata = false, includeHidden = true, threshold = 0.6 }) {
  const parsedThreshold = Math.min(0.95, Math.max(0.1, Number(threshold) || 0.6));

  const [refUrl, candUrl] = await Promise.all([assertSafeUrl(referenceUrl), assertSafeUrl(candidateUrl)]);

  const [refResult, candResult] = await Promise.all([
    renderAndExtract(refUrl.href, { includeHidden }),
    renderAndExtract(candUrl.href, { includeHidden })
  ]);

  const refBlocks = filterBlocks(refResult.blocks, scope, includeMetadata);
  const candBlocks = filterBlocks(candResult.blocks, scope, includeMetadata);

  const { rows, summary } = compareBlocks(refBlocks, candBlocks, { threshold: parsedThreshold });

  const compareId = storeScreenshots(refResult.screenshot, candResult.screenshot);

  return {
    compareId,
    reference: {
      url: refUrl.href,
      finalUrl: refResult.finalUrl,
      title: refResult.title,
      status: refResult.status,
      dimensions: refResult.dimensions,
      screenshotUrl: `${PUBLIC_URL}/api/screenshot/${compareId}/ref`
    },
    candidate: {
      url: candUrl.href,
      finalUrl: candResult.finalUrl,
      title: candResult.title,
      status: candResult.status,
      dimensions: candResult.dimensions,
      screenshotUrl: `${PUBLIC_URL}/api/screenshot/${compareId}/cand`
    },
    scope,
    includeMetadata,
    includeHidden,
    threshold: parsedThreshold,
    summary,
    rows,
    generatedAt: new Date().toISOString()
  };
}

/**
 * In-memory batch job store (BRD Phase 2: bulk comparison). Sequential
 * processing (concurrency 1) so headless browser load stays predictable.
 * Same short-lived, single-host-tool tradeoffs as screenshotStore.
 */
const MAX_BATCH_JOBS = 10;
const BATCH_JOB_TTL_MS = 30 * 60 * 1000;
const MAX_BATCH_PAIRS = 50;
const batchStore = new Map();

function evictOldBatchJobs() {
  const now = Date.now();
  for (const [key, job] of batchStore) {
    if (now - job.createdAt > BATCH_JOB_TTL_MS) batchStore.delete(key);
  }
  while (batchStore.size > MAX_BATCH_JOBS) {
    const oldestKey = batchStore.keys().next().value;
    batchStore.delete(oldestKey);
  }
}

function summarizeBatchItem(item) {
  // Lightweight view for list polling — omit the (potentially large) rows array.
  const { result, ...rest } = item;
  if (!result) return rest;
  const { rows, ...resultSummary } = result;
  return { ...rest, result: resultSummary };
}

async function processBatchJob(jobId) {
  const job = batchStore.get(jobId);
  if (!job) return;
  for (const item of job.items) {
    if (job.cancelled) break;
    item.status = 'running';
    try {
      const result = await runComparePair({
        referenceUrl: item.referenceUrl,
        candidateUrl: item.candidateUrl,
        scope: job.options.scope,
        includeMetadata: job.options.includeMetadata,
        includeHidden: job.options.includeHidden,
        threshold: job.options.threshold
      });
      item.result = result;
      item.status = 'done';
    } catch (err) {
      item.status = 'error';
      item.error =
        err instanceof UrlValidationError ? err.message :
        err instanceof RenderError ? err.message :
        'An unexpected error occurred while comparing these pages.';
    }
    job.completed += 1;
  }
  job.status = 'done';
}

app.post('/api/batch', (req, res) => {
  const { pairs, scope = 'all', includeMetadata = false, includeHidden = true, threshold = 0.6 } = req.body || {};

  if (!Array.isArray(pairs) || pairs.length === 0) {
    return res.status(400).json({ error: 'Provide a non-empty array of {referenceUrl, candidateUrl} pairs.' });
  }
  if (pairs.length > MAX_BATCH_PAIRS) {
    return res.status(400).json({ error: `A batch can compare at most ${MAX_BATCH_PAIRS} page pairs at a time.` });
  }
  for (const p of pairs) {
    if (!p || !p.referenceUrl || !p.candidateUrl) {
      return res.status(400).json({ error: 'Every pair needs both a referenceUrl and a candidateUrl.' });
    }
  }

  evictOldBatchJobs();

  const jobId = crypto.randomUUID();
  const job = {
    id: jobId,
    status: 'running',
    createdAt: Date.now(),
    total: pairs.length,
    completed: 0,
    cancelled: false,
    options: { scope, includeMetadata, includeHidden, threshold },
    items: pairs.map((p, i) => ({
      index: i,
      label: p.label || null,
      referenceUrl: p.referenceUrl,
      candidateUrl: p.candidateUrl,
      status: 'pending',
      error: null,
      result: null
    }))
  };
  batchStore.set(jobId, job);

  // Fire and forget — processing continues after the response is sent.
  processBatchJob(jobId).catch(err => {
    console.error('Batch job failed unexpectedly:', err);
    job.status = 'done';
  });

  return res.json({ jobId, total: job.total });
});

app.get('/api/batch/:jobId', (req, res) => {
  const job = batchStore.get(req.params.jobId);
  if (!job) return res.status(404).json({ error: 'Batch job not found or expired.' });
  return res.json({
    id: job.id,
    status: job.status,
    total: job.total,
    completed: job.completed,
    items: job.items.map(summarizeBatchItem)
  });
});

app.get('/api/batch/:jobId/:index', (req, res) => {
  const job = batchStore.get(req.params.jobId);
  if (!job) return res.status(404).json({ error: 'Batch job not found or expired.' });
  const item = job.items[Number(req.params.index)];
  if (!item) return res.status(404).json({ error: 'Item not found in this batch.' });
  return res.json(item);
});

app.get('/api/health', (_req, res) => res.json({ ok: true }));

app.get('/api/screenshot/:id/:side', (req, res) => {
  const entry = screenshotStore.get(req.params.id);
  const side = req.params.side === 'ref' ? 'ref' : req.params.side === 'cand' ? 'cand' : null;
  if (!entry || !side || !entry[side]) {
    return res.status(404).send('Screenshot not found or expired.');
  }
  res.set('Content-Type', 'image/png');
  res.set('Cache-Control', 'private, max-age=1800');
  return res.send(entry[side]);
});

app.post('/api/compare', async (req, res) => {
  const {
    referenceUrl,
    candidateUrl,
    scope = 'all',
    includeMetadata = false,
    threshold = 0.6,
    includeHidden = true
  } = req.body || {};

  if (!referenceUrl || !candidateUrl) {
    return res.status(400).json({ error: 'Both referenceUrl and candidateUrl are required.' });
  }

  try {
    const result = await runComparePair({ referenceUrl, candidateUrl, scope, includeMetadata, includeHidden, threshold });
    return res.json(result);
  } catch (err) {
    if (err instanceof UrlValidationError) {
      return res.status(400).json({ error: err.message });
    }
    if (err instanceof RenderError) {
      return res.status(502).json({ error: err.message, code: err.code });
    }
    console.error('Comparison failed:', err);
    const detail = process.env.NODE_ENV !== 'production' ? err.message : 'An unexpected error occurred while comparing the pages.';
    return res.status(500).json({ error: detail });
  }
});

// Serve the built frontend (production).
const webDist = path.join(__dirname, '..', 'web', 'dist');
app.use(express.static(webDist));
app.get('*', (req, res, next) => {
  if (req.path.startsWith('/api/')) return next();
  res.sendFile(path.join(webDist, 'index.html'), err => {
    if (err) res.status(404).send('Frontend not built. Run "npm run build" first.');
  });
});

const server = app.listen(PORT, () => {
  console.log(`Content Comparison Tool API listening on http://localhost:${PORT}`);
});

server.on('error', err => {
  if (err.code === 'EADDRINUSE') {
    console.error(
      `\nPort ${PORT} is already in use. Another server instance is likely still running.\n` +
      `Stop it with:  lsof -ti tcp:${PORT} | xargs kill -9\n` +
      `Or start on a different port:  PORT=3002 npm start\n`
    );
    process.exit(1);
  }
  throw err;
});

async function shutdown() {
  console.log('\nShutting down...');
  server.close();
  await closeBrowser();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
