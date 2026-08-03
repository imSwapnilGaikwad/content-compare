import { diffWords } from 'diff';

/**
 * Structure-agnostic content diff engine (BRD §5.3, §7.3).
 *
 * Given two ordered lists of content blocks (reference vs candidate), it:
 *   1. matches identical blocks (order-independent),
 *   2. fuzzy-matches remaining blocks by token similarity above a threshold,
 *   3. reconciles split/merged content — one block on one side matched to a run
 *      of consecutive blocks on the other (e.g. one <p> on Live vs two <p> on
 *      Dev with the same text),
 *   4. classifies each unit as unchanged / modified / added / removed / moved,
 *   5. produces an interleaved list of side-by-side rows for the UI, and
 *   6. computes aggregate summary counts + an overall content-parity %.
 */

export function normalizeText(s) {
  return (s || '')
    .replace(/[\u200B-\u200D\uFEFF\u00AD]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenSet(text) {
  const set = new Set();
  for (const tok of text.toLowerCase().split(/[^\p{L}\p{N}]+/u)) {
    if (tok) set.add(tok);
  }
  return set;
}

/** Sørensen–Dice coefficient over two token sets (0..1). */
function dice(a, b) {
  if (a.size === 0 && b.size === 0) return 1;
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  const [small, large] = a.size < b.size ? [a, b] : [b, a];
  for (const tok of small) if (large.has(tok)) inter++;
  return (2 * inter) / (a.size + b.size);
}

/**
 * Enumerate every consecutive run (length 2..maxJoin) within `manyArr` whose
 * joined text matches `oneTokens` at or above `threshold`. Used to reconcile
 * content that was split into, or merged from, multiple blocks on one side.
 * `manyArr` is a document-ordered list of (still unmatched) block indices.
 */
function allRuns(oneTokens, manyArr, manyBlocks, threshold, maxJoin) {
  const runs = [];
  for (let s = 0; s < manyArr.length; s++) {
    let joined = '';
    const idxs = [];
    for (let k = s; k < manyArr.length && idxs.length < maxJoin; k++) {
      const ci = manyArr[k];
      idxs.push(ci);
      joined += (joined ? ' ' : '') + manyBlocks[ci].text;
      if (idxs.length >= 2) {
        const sim = dice(oneTokens, tokenSet(joined));
        if (sim >= threshold) runs.push({ idxs: idxs.slice(), sim });
      }
    }
  }
  return runs;
}

/**
 * @param {Array<{type:string,text:string,order:number,level?:number,path?:string,rect?:object}>} refBlocks
 * @param {Array} candBlocks
 * @param {{ threshold?: number, moveTolerance?: number, maxJoin?: number }} [opts]
 */
export function compareBlocks(refBlocks, candBlocks, opts = {}) {
  const threshold = opts.threshold ?? 0.6;
  const moveTolerance = opts.moveTolerance ?? 0.2;
  const maxJoin = opts.maxJoin ?? 4;

  const n = refBlocks.length;
  const m = candBlocks.length;
  const matchedRef = new Array(n).fill(false);
  const matchedCand = new Array(m).fill(false);

  // A "match" links one-or-more ref blocks to one-or-more candidate blocks.
  const matches = []; // { refIdxs:[], candIdxs:[], sim }

  // --- Pass 1: exact (normalized) text matches, order-independent. ----------
  const candByText = new Map();
  candBlocks.forEach((b, ci) => {
    if (!candByText.has(b.text)) candByText.set(b.text, []);
    candByText.get(b.text).push(ci);
  });

  refBlocks.forEach((b, ri) => {
    const arr = candByText.get(b.text);
    if (!arr || !arr.length) return;
    // Pick the still-unmatched candidate closest in relative position, with a
    // small preference for the same semantic type.
    let best = -1;
    let bestScore = Infinity;
    for (const ci of arr) {
      if (matchedCand[ci]) continue;
      const posScore = Math.abs(ci / Math.max(1, m - 1) - ri / Math.max(1, n - 1));
      const typePenalty = candBlocks[ci].type === b.type ? 0 : 0.02;
      const score = posScore + typePenalty;
      if (score < bestScore) {
        bestScore = score;
        best = ci;
      }
    }
    if (best >= 0) {
      matchedRef[ri] = true;
      matchedCand[best] = true;
      matches.push({ refIdxs: [ri], candIdxs: [best], sim: 1 });
    }
  });

  // --- Passes 2 & 3: fuzzy matching (1:1, 1:N split, N:1 merge). ------------
  // All candidate matches — regardless of arity — compete in a single pool
  // ranked by similarity, so the best match wins. This prevents a greedy 1:1
  // partial match from stealing a block that belongs to a higher-similarity
  // run (e.g. one <p> on Live vs two <p> on Dev with the same combined text).
  let unRef = [];
  let unCand = [];
  for (let ri = 0; ri < n; ri++) if (!matchedRef[ri]) unRef.push(ri);
  for (let ci = 0; ci < m; ci++) if (!matchedCand[ci]) unCand.push(ci);
  unRef.sort((a, b) => refBlocks[a].order - refBlocks[b].order);
  unCand.sort((a, b) => candBlocks[a].order - candBlocks[b].order);

  const refTokens = new Map(unRef.map(ri => [ri, tokenSet(refBlocks[ri].text)]));
  const candTokens = new Map(unCand.map(ci => [ci, tokenSet(candBlocks[ci].text)]));

  // candidates: { refIdxs:[], candIdxs:[], sim }
  const cands = [];

  // 1:1 pairs.
  for (const ri of unRef) {
    const ta = refTokens.get(ri);
    for (const ci of unCand) {
      const sim = dice(ta, candTokens.get(ci));
      if (sim >= threshold) cands.push({ refIdxs: [ri], candIdxs: [ci], sim });
    }
  }

  // 1:N (candidate-split): one ref block ↔ a consecutive run of candidate blocks.
  for (const ri of unRef) {
    for (const run of allRuns(refTokens.get(ri), unCand, candBlocks, threshold, maxJoin)) {
      cands.push({ refIdxs: [ri], candIdxs: run.idxs, sim: run.sim });
    }
  }

  // N:1 (reference-split): one candidate block ↔ a consecutive run of ref blocks.
  for (const ci of unCand) {
    for (const run of allRuns(candTokens.get(ci), unRef, refBlocks, threshold, maxJoin)) {
      cands.push({ refIdxs: run.idxs, candIdxs: [ci], sim: run.sim });
    }
  }

  // Greedy: accept highest-similarity matches whose blocks are all still free.
  cands.sort((a, b) => b.sim - a.sim);
  for (const c of cands) {
    if (c.refIdxs.some(ri => matchedRef[ri]) || c.candIdxs.some(ci => matchedCand[ci])) continue;
    c.refIdxs.forEach(ri => (matchedRef[ri] = true));
    c.candIdxs.forEach(ci => (matchedCand[ci] = true));
    matches.push({ refIdxs: c.refIdxs, candIdxs: c.candIdxs, sim: c.sim });
  }

  // --- Assemble units: matches + leftover removed/added. --------------------
  const units = matches.map(mt => ({ refIdxs: mt.refIdxs, candIdxs: mt.candIdxs, sim: mt.sim }));
  for (let ri = 0; ri < n; ri++) if (!matchedRef[ri]) units.push({ refIdxs: [ri], candIdxs: [], sim: 0 });
  for (let ci = 0; ci < m; ci++) if (!matchedCand[ci]) units.push({ refIdxs: [], candIdxs: [ci], sim: 0 });

  const refOrderOf = u => (u.refIdxs.length ? Math.min(...u.refIdxs.map(i => refBlocks[i].order)) : Infinity);
  const candOrderOf = u => (u.candIdxs.length ? Math.min(...u.candIdxs.map(i => candBlocks[i].order)) : Infinity);

  // --- Moved detection over units that have both sides. ---------------------
  const bothUnits = units.filter(u => u.refIdxs.length && u.candIdxs.length);
  const byRef = [...bothUnits].sort((a, b) => refOrderOf(a) - refOrderOf(b));
  byRef.forEach((u, i) => (u._refRank = i));
  const byCand = [...bothUnits].sort((a, b) => candOrderOf(a) - candOrderOf(b));
  byCand.forEach((u, i) => (u._candRank = i));
  const K = bothUnits.length;
  for (const u of bothUnits) {
    const rr = K > 1 ? u._refRank / (K - 1) : 0;
    const cr = K > 1 ? u._candRank / (K - 1) : 0;
    u._moved = Math.abs(rr - cr) > moveTolerance;
  }

  // --- Side builders (support multi-block sides). ---------------------------
  function side(idxs, blocks) {
    if (!idxs.length) return null;
    const sorted = [...idxs].sort((a, b) => blocks[a].order - blocks[b].order);
    const rects = sorted.map(i => blocks[i].rect || null).filter(Boolean);
    return {
      text: sorted.map(i => blocks[i].text).join(' '),
      order: blocks[sorted[0]].order,
      path: blocks[sorted[0]].path || null,
      rect: rects[0] || null,
      rects,
      parts: sorted.length,
      hidden: sorted.every(i => blocks[i].hidden)
    };
  }

  function buildRow(u) {
    const reference = side(u.refIdxs, refBlocks);
    const candidate = side(u.candIdxs, candBlocks);
    const primaryCand = u.candIdxs.length
      ? candBlocks[[...u.candIdxs].sort((a, b) => candBlocks[a].order - candBlocks[b].order)[0]]
      : null;
    const primaryRef = u.refIdxs.length
      ? refBlocks[[...u.refIdxs].sort((a, b) => refBlocks[a].order - refBlocks[b].order)[0]]
      : null;
    const type = (primaryCand || primaryRef).type;
    const level = (primaryCand && primaryCand.level) || (primaryRef && primaryRef.level) || null;
    const merged = u.refIdxs.length > 1 || u.candIdxs.length > 1;

    const row = { status: null, type, level, reference, candidate, similarity: 0, moved: false, merged };
    let status;
    let similarity = u.sim;

    if (reference && candidate) {
      const identical = reference.text === candidate.text;
      if (identical) {
        status = u._moved ? 'moved' : 'unchanged';
        similarity = 1;
      } else {
        status = 'modified';
        row.diff = diffWords(reference.text, candidate.text).map(part => ({
          value: part.value,
          added: !!part.added,
          removed: !!part.removed
        }));
      }
      row.moved = !!u._moved;
    } else if (reference) {
      status = 'removed';
      similarity = 0;
    } else {
      status = 'added';
      similarity = 0;
    }

    row.status = status;
    row.similarity = Number(similarity.toFixed(3));
    return row;
  }

  // --- Build interleaved side-by-side rows. ---------------------------------
  // Candidate-bearing units in candidate order; removed (ref-only) units are
  // interleaved by reference order before the matched unit that follows them.
  const candUnits = units.filter(u => u.candIdxs.length).sort((a, b) => candOrderOf(a) - candOrderOf(b));
  const removedUnits = units.filter(u => !u.candIdxs.length).sort((a, b) => refOrderOf(a) - refOrderOf(b));

  const rows = [];
  let rp = 0;
  for (const u of candUnits) {
    if (u.refIdxs.length) {
      const refMin = refOrderOf(u);
      while (rp < removedUnits.length && refOrderOf(removedUnits[rp]) < refMin) {
        rows.push(buildRow(removedUnits[rp]));
        rp++;
      }
    }
    rows.push(buildRow(u));
  }
  while (rp < removedUnits.length) {
    rows.push(buildRow(removedUnits[rp]));
    rp++;
  }

  // --- Summary + content-parity %. ------------------------------------------
  const summary = { total: rows.length, unchanged: 0, modified: 0, added: 0, removed: 0, moved: 0 };
  let parityScore = 0;
  for (const row of rows) {
    summary[row.status]++;
    if (row.status === 'unchanged' || row.status === 'moved') parityScore += 1;
    else if (row.status === 'modified') parityScore += row.similarity;
  }
  summary.referenceBlocks = n;
  summary.candidateBlocks = m;
  summary.parity = rows.length ? Math.round((parityScore / rows.length) * 1000) / 10 : 100;

  return { rows, summary };
}
