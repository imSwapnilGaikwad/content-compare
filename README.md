# Content Comparison Tool

Automated content-parity detection across **Live** and **Dev/Stage** environments.

Given two URLs (a live/reference URL and a dev/stage/candidate URL), the tool renders
both pages in a headless browser, extracts only the meaningful **text content**
(ignoring markup structure, styling, and images), and produces a clear, color-coded
side-by-side diff of what actually changed — regardless of underlying HTML structure
differences between the two environments.

This is Phase 1 (MVP) of the BRD: single-page comparison of public URLs with
JS-rendered content support, structure-agnostic diffing, word-level highlighting,
side-by-side UI, and export.

## Architecture

| Layer | Responsibility | Tech |
| --- | --- | --- |
| Frontend (UI) | URL input, scope selection, side-by-side results, filters, export | React + Vite |
| API / Orchestration | Accepts requests, coordinates render + diff, returns JSON | Node.js + Express |
| Rendering | Headless navigation, JS wait, DOM extraction | Playwright (Chromium) |
| Extraction | Walk rendered DOM → text-bearing blocks, tag by type, normalize | `src/extract.js` |
| Diff engine | Similarity-based block alignment + word-level diff | `src/diff.js` (+ `diff`) |

### How structure-agnostic comparison works
Each page is reduced to an ordered list of content blocks (`{ type, text, order, path }`)
that is fully decoupled from the source DOM shape. Blocks are then aligned by **content
similarity** (Sørensen–Dice over tokens) rather than DOM position, so content that moved
to a different HTML structure but has matching text is recognised as *unchanged* / *moved*,
not *removed + added*. See `src/diff.js`.

## Getting started

Requires Node.js 18+.

```bash
# 1. Install everything (server + web) and the Chromium browser for Playwright
npm run setup

# 2a. Development (two live-reload servers: API on :3001, UI on :5173)
npm run dev
# open http://localhost:5173

# 2b. Production build + serve (single server on :3001)
npm run build
npm start
# open http://localhost:3001
```

## API

`POST /api/compare`

```json
{
  "referenceUrl": "https://www.example.com/page",
  "candidateUrl": "https://stage.example.com/page",
  "scope": "all",              // all | headings | body | links | metadata
  "includeMetadata": false,     // include title/meta description when scope = all
  "threshold": 0.6              // similarity threshold (0.1–0.95)
}
```

Returns a JSON document with `summary` (parity % + counts) and `rows`
(interleaved side-by-side blocks, each classified as
`unchanged | modified | added | removed | moved`).

## Security notes
- Only public `http`/`https` URLs are accepted. Input URLs are DNS-resolved and
  rejected if they point at private/loopback/link-local/reserved ranges (SSRF guard,
  see `src/ssrf.js`).
- MVP targets publicly accessible URLs only; no credential storage.

## Out of scope (MVP)
Visual/pixel regression, image/alt-text comparison, authenticated URLs, scheduling,
and PDF/asset comparison — these are Phase 2/3 per the BRD.
