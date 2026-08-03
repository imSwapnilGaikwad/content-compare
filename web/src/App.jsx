import React, { useMemo, useState, useEffect, useRef } from 'react';

const SCOPES = [
  { value: 'all', label: 'All content' },
  { value: 'headings', label: 'Headings only' },
  { value: 'body', label: 'Body copy only' },
  { value: 'links', label: 'Links & CTAs only' },
  { value: 'metadata', label: 'Metadata only' }
];

const STATUS_LABEL = {
  unchanged: 'Unchanged',
  modified: 'Modified',
  added: 'Added',
  removed: 'Removed',
  moved: 'Moved'
};

const TYPE_LABEL = {
  heading: 'Heading',
  paragraph: 'Paragraph',
  listitem: 'List item',
  quote: 'Quote',
  tablecell: 'Table cell',
  button: 'Button',
  link: 'Link',
  label: 'Label',
  text: 'Text',
  'meta-title': 'Meta title',
  'meta-description': 'Meta description',
  'meta-canonical': 'Canonical URL',
  'meta-tag': 'Meta tag',
  'thirdparty-analytics': '3rd-party analytics',
  'thirdparty-tagmanager': '3rd-party tag manager / launch',
  'thirdparty-chatbot': '3rd-party chatbot',
  'thirdparty-ads': '3rd-party ads',
  'thirdparty-other': '3rd-party URL'
};

function typeLabel(row) {
  const base = TYPE_LABEL[row.type] || row.type;
  if (row.type === 'heading' && row.level) return `H${row.level}`;
  return base;
}

function isMetaOrThirdPartyType(type) {
  return typeof type === 'string' && (type.startsWith('meta-') || type.startsWith('thirdparty-'));
}

export default function App() {
  const [mode, setMode] = useState('single'); // 'single' | 'batch'

  const [referenceUrl, setReferenceUrl] = useState('');
  const [candidateUrl, setCandidateUrl] = useState('');
  const [scope, setScope] = useState('all');
  const [includeMetadata, setIncludeMetadata] = useState(false);
  const [includeHidden, setIncludeHidden] = useState(true);
  const [threshold, setThreshold] = useState(0.6);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState(null);
  const [changesOnly, setChangesOnly] = useState(false);
  const [viewMode, setViewMode] = useState('visual');

  async function handleCompare(e) {
    e.preventDefault();
    setError('');
    setResult(null);
    setLoading(true);
    try {
      const res = await fetch(`${import.meta.env.VITE_API_URL || ''}/api/compare`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ referenceUrl, candidateUrl, scope, includeMetadata, includeHidden, threshold })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Comparison failed.');
      setResult(data);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  const visibleRows = useMemo(() => {
    if (!result) return [];
    if (!changesOnly) return result.rows;
    return result.rows.filter(r => r.status !== 'unchanged');
  }, [result, changesOnly]);

  function exportJson() {
    if (!result) return;
    const blob = new Blob([JSON.stringify(result, null, 2)], { type: 'application/json' });
    triggerDownload(blob, 'content-comparison.json');
  }

  function exportCsv() {
    if (!result) return;
    const header = ['status', 'type', 'reference', 'candidate', 'similarity'];
    const escape = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const lines = [header.join(',')];
    for (const row of result.rows) {
      lines.push([
        row.status,
        typeLabel(row),
        escape(row.reference?.text || ''),
        escape(row.candidate?.text || ''),
        row.similarity ?? ''
      ].join(','));
    }
    const blob = new Blob([lines.join('\n')], { type: 'text/csv' });
    triggerDownload(blob, 'content-comparison.csv');
  }

  return (
    <div className="app">
      <header className="app__header">
        <h1>Content Comparison Tool</h1>
        <p className="app__subtitle">
          Automated content-parity detection across Live and Dev/Stage environments
        </p>
      </header>

      <div className="modetabs">
        <button
          className={`modetab ${mode === 'single' ? 'is-active' : ''}`}
          onClick={() => setMode('single')}
        >
          Single page
        </button>
        <button
          className={`modetab ${mode === 'batch' ? 'is-active' : ''}`}
          onClick={() => setMode('batch')}
        >
          Multiple pages (batch)
        </button>
      </div>

      {mode === 'batch' ? (
        <BatchPanel />
      ) : (
      <>
      <form className="panel form" onSubmit={handleCompare}>
        <div className="form__row">
          <label className="field">
            <span className="field__label">Reference URL (Live)</span>
            <input
              type="url"
              required
              placeholder="https://www.example.com/page"
              value={referenceUrl}
              onChange={e => setReferenceUrl(e.target.value)}
            />
          </label>
          <label className="field">
            <span className="field__label">Candidate URL (Dev/Stage)</span>
            <input
              type="url"
              required
              placeholder="https://stage.example.com/page"
              value={candidateUrl}
              onChange={e => setCandidateUrl(e.target.value)}
            />
          </label>
        </div>

        <div className="form__row form__row--controls">
          <label className="field field--inline">
            <span className="field__label">Content scope</span>
            <select value={scope} onChange={e => setScope(e.target.value)}>
              {SCOPES.map(s => (
                <option key={s.value} value={s.value}>{s.label}</option>
              ))}
            </select>
          </label>

          <label className="field field--inline">
            <span className="field__label">Similarity threshold: {threshold.toFixed(2)}</span>
            <input
              type="range"
              min="0.3"
              max="0.95"
              step="0.05"
              value={threshold}
              onChange={e => setThreshold(Number(e.target.value))}
            />
          </label>

          {scope === 'all' && (
            <label className="field field--checkbox">
              <input
                type="checkbox"
                checked={includeMetadata}
                onChange={e => setIncludeMetadata(e.target.checked)}
              />
              <span>Include metadata</span>
            </label>
          )}

          <label className="field field--checkbox" title="Expand accordions, tabs and 'read more' panels, and compare collapsed/hidden text.">
            <input
              type="checkbox"
              checked={includeHidden}
              onChange={e => setIncludeHidden(e.target.checked)}
            />
            <span>Expand interactive / hidden content</span>
          </label>

          <button className="btn btn--primary" type="submit" disabled={loading}>
            {loading ? 'Comparing…' : 'Compare'}
          </button>
        </div>
      </form>

      {loading && (
        <div className="panel status">
          <div className="spinner" />
          <div>
            <strong>Rendering &amp; comparing pages…</strong>
            <p>Both URLs are being rendered in a headless browser. This can take up to ~30 seconds.</p>
          </div>
        </div>
      )}

      {error && !loading && (
        <div className="panel status status--error">
          <strong>Could not complete comparison</strong>
          <p>{error}</p>
        </div>
      )}

      {result && !loading && (
        <>
          <SummaryBar result={result} />

          <div className="panel toolbar">
            <div className="viewtabs">
              <button
                className={`viewtab ${viewMode === 'visual' ? 'is-active' : ''}`}
                onClick={() => setViewMode('visual')}
              >
                Visual
              </button>
              <button
                className={`viewtab ${viewMode === 'text' ? 'is-active' : ''}`}
                onClick={() => setViewMode('text')}
              >
                Text
              </button>
            </div>
            {viewMode === 'text' && (
              <label className="field field--checkbox">
                <input
                  type="checkbox"
                  checked={changesOnly}
                  onChange={e => setChangesOnly(e.target.checked)}
                />
                <span>Show changes only</span>
              </label>
            )}
            <Legend />
            <div className="toolbar__spacer" />
            <button className="btn" onClick={exportCsv}>Export CSV</button>
            <button className="btn" onClick={exportJson}>Export JSON</button>
          </div>

          {viewMode === 'visual' ? (
            <VisualCompare result={result} />
          ) : (
            <div className="panel compare">
              <div className="compare__head">
                <div className="compare__col-head">
                  Reference (Live)
                  <span className="compare__url">{result.reference.finalUrl}</span>
                </div>
                <div className="compare__col-head">
                  Candidate (Dev/Stage)
                  <span className="compare__url">{result.candidate.finalUrl}</span>
                </div>
              </div>

              {visibleRows.length === 0 && (
                <div className="compare__empty">No content blocks to display for this filter.</div>
              )}

              {visibleRows.map((row, i) => (
                <ResultRow key={i} row={row} />
              ))}
            </div>
          )}
        </>
      )}
      </>
      )}
    </div>
  );
}

function parseBatchPairs(text) {
  return text
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean)
    .map(line => {
      const parts = line.split(',').map(p => p.trim()).filter(Boolean);
      return { referenceUrl: parts[0] || '', candidateUrl: parts[1] || '' };
    });
}

function BatchPanel() {
  const [pairsText, setPairsText] = useState('');
  const [scope, setScope] = useState('all');
  const [includeMetadata, setIncludeMetadata] = useState(false);
  const [includeHidden, setIncludeHidden] = useState(true);
  const [threshold, setThreshold] = useState(0.6);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [job, setJob] = useState(null);
  const pollRef = useRef(null);

  const [drillIndex, setDrillIndex] = useState(null);
  const [drillResult, setDrillResult] = useState(null);
  const [drillLoading, setDrillLoading] = useState(false);
  const [drillError, setDrillError] = useState('');
  const [drillChangesOnly, setDrillChangesOnly] = useState(false);
  const [drillViewMode, setDrillViewMode] = useState('visual');

  const pairs = useMemo(() => parseBatchPairs(pairsText), [pairsText]);
  const validPairCount = useMemo(
    () => pairs.filter(p => p.referenceUrl && p.candidateUrl).length,
    [pairs]
  );

  useEffect(() => {
    return () => {
      if (pollRef.current) clearInterval(pollRef.current);
    };
  }, []);

  async function pollJob(jobId) {
    try {
      const res = await fetch(`${import.meta.env.VITE_API_URL || ''}/api/batch/${jobId}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to fetch batch status.');
      setJob(data);
      if (data.status === 'done' && pollRef.current) {
        clearInterval(pollRef.current);
        pollRef.current = null;
      }
    } catch (err) {
      setError(err.message);
      if (pollRef.current) {
        clearInterval(pollRef.current);
        pollRef.current = null;
      }
    }
  }

  async function handleSubmit(e) {
    e.preventDefault();
    setError('');
    setJob(null);
    setDrillIndex(null);
    setDrillResult(null);
    if (pollRef.current) {
      clearInterval(pollRef.current);
      pollRef.current = null;
    }

    const parsed = parseBatchPairs(pairsText);
    const validPairs = parsed.filter(p => p.referenceUrl && p.candidateUrl);
    if (validPairs.length === 0) {
      setError('Enter at least one line as "referenceUrl, candidateUrl".');
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch(`${import.meta.env.VITE_API_URL || ''}/api/batch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pairs: validPairs, scope, includeMetadata, includeHidden, threshold })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Batch submission failed.');
      setJob({ id: data.jobId, status: 'running', total: data.total, completed: 0, items: [] });
      pollRef.current = setInterval(() => pollJob(data.jobId), 1500);
      pollJob(data.jobId);
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  }

  async function openDrilldown(index) {
    if (!job) return;
    setDrillIndex(index);
    setDrillResult(null);
    setDrillError('');
    setDrillLoading(true);
    setDrillChangesOnly(false);
    setDrillViewMode('visual');
    try {
      const res = await fetch(`${import.meta.env.VITE_API_URL || ''}/api/batch/${job.id}/${index}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to load result.');
      setDrillResult(data.result);
    } catch (err) {
      setDrillError(err.message);
    } finally {
      setDrillLoading(false);
    }
  }

  function closeDrilldown() {
    setDrillIndex(null);
    setDrillResult(null);
    setDrillError('');
  }

  function exportSummaryCsv() {
    if (!job || !job.items?.length) return;
    const header = ['#', 'label', 'referenceUrl', 'candidateUrl', 'status', 'parity', 'unchanged', 'modified', 'added', 'removed', 'moved', 'error'];
    const escape = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const lines = [header.join(',')];
    job.items.forEach((item, i) => {
      const s = item.result?.summary || {};
      lines.push([
        i + 1,
        escape(item.label || ''),
        escape(item.referenceUrl),
        escape(item.candidateUrl),
        item.status,
        s.parity ?? '',
        s.unchanged ?? '',
        s.modified ?? '',
        s.added ?? '',
        s.removed ?? '',
        s.moved ?? '',
        escape(item.error || '')
      ].join(','));
    });
    const blob = new Blob([lines.join('\n')], { type: 'text/csv' });
    triggerDownload(blob, 'batch-comparison-summary.csv');
  }

  const drillVisibleRows = useMemo(() => {
    if (!drillResult) return [];
    if (!drillChangesOnly) return drillResult.rows;
    return drillResult.rows.filter(r => r.status !== 'unchanged');
  }, [drillResult, drillChangesOnly]);

  if (drillIndex !== null) {
    const item = job?.items?.[drillIndex];
    return (
      <div className="batch-drilldown">
        <div className="panel batch-drilldown__head">
          <button className="btn" onClick={closeDrilldown}>&larr; Back to batch results</button>
          {item && (
            <span className="batch-drilldown__pair">
              {item.referenceUrl} <span className="batch-drilldown__vs">vs</span> {item.candidateUrl}
            </span>
          )}
        </div>

        {drillLoading && (
          <div className="panel status">
            <div className="spinner" />
            <div><strong>Loading result…</strong></div>
          </div>
        )}

        {drillError && !drillLoading && (
          <div className="panel status status--error">
            <strong>Could not load result</strong>
            <p>{drillError}</p>
          </div>
        )}

        {drillResult && !drillLoading && (
          <>
            <SummaryBar result={drillResult} />

            <div className="panel toolbar">
              <div className="viewtabs">
                <button
                  className={`viewtab ${drillViewMode === 'visual' ? 'is-active' : ''}`}
                  onClick={() => setDrillViewMode('visual')}
                >
                  Visual
                </button>
                <button
                  className={`viewtab ${drillViewMode === 'text' ? 'is-active' : ''}`}
                  onClick={() => setDrillViewMode('text')}
                >
                  Text
                </button>
              </div>
              {drillViewMode === 'text' && (
                <label className="field field--checkbox">
                  <input
                    type="checkbox"
                    checked={drillChangesOnly}
                    onChange={e => setDrillChangesOnly(e.target.checked)}
                  />
                  <span>Show changes only</span>
                </label>
              )}
              <Legend />
              <div className="toolbar__spacer" />
            </div>

            {drillViewMode === 'visual' ? (
              <VisualCompare result={drillResult} />
            ) : (
              <div className="panel compare">
                <div className="compare__head">
                  <div className="compare__col-head">
                    Reference (Live)
                    <span className="compare__url">{drillResult.reference.finalUrl}</span>
                  </div>
                  <div className="compare__col-head">
                    Candidate (Dev/Stage)
                    <span className="compare__url">{drillResult.candidate.finalUrl}</span>
                  </div>
                </div>

                {drillVisibleRows.length === 0 && (
                  <div className="compare__empty">No content blocks to display for this filter.</div>
                )}

                {drillVisibleRows.map((row, i) => (
                  <ResultRow key={i} row={row} />
                ))}
              </div>
            )}
          </>
        )}
      </div>
    );
  }

  return (
    <>
      <form className="panel form" onSubmit={handleSubmit}>
        <label className="field">
          <span className="field__label">URL pairs (one per line: reference URL, candidate URL)</span>
          <textarea
            className="batch-textarea"
            rows={6}
            placeholder={'https://www.example.com/page-a, https://stage.example.com/page-a\nhttps://www.example.com/page-b, https://stage.example.com/page-b'}
            value={pairsText}
            onChange={e => setPairsText(e.target.value)}
          />
        </label>
        <div className="batch-form__hint">{validPairCount} valid pair(s) detected</div>

        <div className="form__row form__row--controls">
          <label className="field field--inline">
            <span className="field__label">Content scope</span>
            <select value={scope} onChange={e => setScope(e.target.value)}>
              {SCOPES.map(s => (
                <option key={s.value} value={s.value}>{s.label}</option>
              ))}
            </select>
          </label>

          <label className="field field--inline">
            <span className="field__label">Similarity threshold: {threshold.toFixed(2)}</span>
            <input
              type="range"
              min="0.3"
              max="0.95"
              step="0.05"
              value={threshold}
              onChange={e => setThreshold(Number(e.target.value))}
            />
          </label>

          {scope === 'all' && (
            <label className="field field--checkbox">
              <input
                type="checkbox"
                checked={includeMetadata}
                onChange={e => setIncludeMetadata(e.target.checked)}
              />
              <span>Include metadata</span>
            </label>
          )}

          <label className="field field--checkbox" title="Expand accordions, tabs and 'read more' panels, and compare collapsed/hidden text.">
            <input
              type="checkbox"
              checked={includeHidden}
              onChange={e => setIncludeHidden(e.target.checked)}
            />
            <span>Expand interactive / hidden content</span>
          </label>

          <button className="btn btn--primary" type="submit" disabled={submitting || validPairCount === 0}>
            {submitting ? 'Starting…' : 'Compare all'}
          </button>
        </div>
      </form>

      {error && (
        <div className="panel status status--error">
          <strong>Could not process batch</strong>
          <p>{error}</p>
        </div>
      )}

      {job && (
        <div className="panel batch-results">
          <div className="batch-results__head">
            <div className="batch-results__progress">
              {job.status === 'running' && <span className="spinner" aria-hidden="true" />}
              <strong>{job.completed} / {job.total}</strong>&nbsp;pairs processed
            </div>
            <button className="btn" onClick={exportSummaryCsv} disabled={!job.items?.length}>
              Export summary CSV
            </button>
          </div>

          <table className="batch-table">
            <thead>
              <tr>
                <th>#</th>
                <th>Reference URL</th>
                <th>Candidate URL</th>
                <th>Status</th>
                <th>Parity</th>
                <th>Unchanged</th>
                <th>Modified</th>
                <th>Added</th>
                <th>Removed</th>
                <th>Moved</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {job.items.map((item, i) => {
                const s = item.result?.summary;
                return (
                  <tr key={i}>
                    <td>{i + 1}</td>
                    <td className="batch-table__url" title={item.referenceUrl}>{item.referenceUrl}</td>
                    <td className="batch-table__url" title={item.candidateUrl}>{item.candidateUrl}</td>
                    <td>
                      <span className={`badge badge--batch-${item.status}`}>
                        {item.status === 'running' && <span className="spinner" aria-hidden="true" />}
                        {item.status}
                      </span>
                      {item.status === 'error' && item.error && (
                        <div className="batch-table__error" title={item.error}>{item.error}</div>
                      )}
                    </td>
                    <td>{s ? `${s.parity}%` : '—'}</td>
                    <td>{s ? s.unchanged : '—'}</td>
                    <td>{s ? s.modified : '—'}</td>
                    <td>{s ? s.added : '—'}</td>
                    <td>{s ? s.removed : '—'}</td>
                    <td>{s ? s.moved : '—'}</td>
                    <td>
                      {item.status === 'done' && (
                        <button className="btn btn--small" onClick={() => openDrilldown(i)}>View</button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

function Legend() {
  const items = [
    { key: 'unchanged', label: 'Unchanged' },
    { key: 'modified', label: 'Modified' },
    { key: 'added', label: 'Added' },
    { key: 'removed', label: 'Removed' },
    { key: 'moved', label: 'Moved' }
  ];
  return (
    <div className="legend">
      {items.map(it => (
        <span className="legend__item" key={it.key}>
          <span className={`legend__swatch legend__swatch--${it.key}`} />
          {it.label}
        </span>
      ))}
    </div>
  );
}

// Which change types get highlighted on each side of the visual view.
const REF_HIGHLIGHT = new Set(['unchanged', 'modified', 'removed', 'moved']);
const CAND_HIGHLIGHT = new Set(['unchanged', 'modified', 'added', 'moved']);

function VisualCompare({ result }) {
  const [hovered, setHovered] = useState(null); // shared key to sync both sides
  const metaRows = result.rows.filter(row => isMetaOrThirdPartyType(row.type));

  const refBoxes = [];
  const candBoxes = [];
  result.rows.forEach((row, i) => {
    if (row.reference && REF_HIGHLIGHT.has(row.status)) {
      const rects = row.reference.rects && row.reference.rects.length
        ? row.reference.rects
        : (row.reference.rect ? [row.reference.rect] : []);
      rects.forEach((rect, j) =>
        refBoxes.push({ id: i, key: `${i}-${j}`, status: row.status, rect, text: row.reference.text })
      );
    }
    if (row.candidate && CAND_HIGHLIGHT.has(row.status)) {
      const rects = row.candidate.rects && row.candidate.rects.length
        ? row.candidate.rects
        : (row.candidate.rect ? [row.candidate.rect] : []);
      rects.forEach((rect, j) =>
        candBoxes.push({ id: i, key: `${i}-${j}`, status: row.status, rect, text: row.candidate.text })
      );
    }
  });

  return (
    <div className="panel visual">
      {metaRows.length > 0 && (
        <div className="visual__meta">
          <div className="visual__meta-title">Metadata and 3rd-party checks</div>
          <p className="visual__meta-note">
            These items do not have page coordinates, so they are shown as a list here instead of screenshot overlays.
          </p>
          <div className="visual__meta-list">
            {metaRows.slice(0, 12).map((row, i) => (
              <div className="visual__meta-item" key={`${row.type}-${i}`}>
                <span className={`badge badge--${row.status}`}>{STATUS_LABEL[row.status]}</span>
                <span className="visual__meta-type">{typeLabel(row)}</span>
                <span className="visual__meta-text">{row.candidate?.text || row.reference?.text || '—'}</span>
              </div>
            ))}
            {metaRows.length > 12 && (
              <div className="visual__meta-more">+{metaRows.length - 12} more items. Use Text view to see all.</div>
            )}
          </div>
        </div>
      )}
      <div className="visual__grid">
        <VisualPane
          title="Reference (Live)"
          url={result.reference.finalUrl}
          src={result.reference.screenshotUrl}
          dimensions={result.reference.dimensions}
          boxes={refBoxes}
          hovered={hovered}
          onHover={setHovered}
        />
        <VisualPane
          title="Candidate (Dev/Stage)"
          url={result.candidate.finalUrl}
          src={result.candidate.screenshotUrl}
          dimensions={result.candidate.dimensions}
          boxes={candBoxes}
          hovered={hovered}
          onHover={setHovered}
        />
      </div>
    </div>
  );
}

function VisualPane({ title, url, src, dimensions, boxes, hovered, onHover }) {
  const w = dimensions?.width || 1;
  const h = dimensions?.height || 1;
  return (
    <div className="visual__pane">
      <div className="visual__pane-head">
        {title}
        <span className="compare__url">{url}</span>
      </div>
      <div className="visual__scroll">
        <div className="visual__canvas" style={{ aspectRatio: `${w} / ${h}` }}>
          <img className="visual__img" src={src} alt={`${title} rendered page`} loading="lazy" />
          {boxes.map(box => (
            <div
              key={box.key}
              className={`hl hl--${box.status} ${hovered === box.id ? 'is-hovered' : ''}`}
              style={{
                left: `${(box.rect.x / w) * 100}%`,
                top: `${(box.rect.y / h) * 100}%`,
                width: `${(box.rect.w / w) * 100}%`,
                height: `${(box.rect.h / h) * 100}%`
              }}
              title={`${box.status.toUpperCase()}: ${box.text.slice(0, 140)}`}
              onMouseEnter={() => onHover(box.id)}
              onMouseLeave={() => onHover(null)}
            >
              <span className="hl__tag">{box.status}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function calcParity(rows) {
  if (!rows.length) return 100;
  let score = 0;
  for (const row of rows) {
    if (row.status === 'unchanged' || row.status === 'moved') score += 1;
    else if (row.status === 'modified') score += row.similarity ?? 0;
  }
  return Math.round((score / rows.length) * 1000) / 10;
}

function SummaryBar({ result }) {
  const s = result.summary;
  const stats = [
    { key: 'unchanged', label: 'Unchanged' },
    { key: 'modified', label: 'Modified' },
    { key: 'added', label: 'Added' },
    { key: 'removed', label: 'Removed' },
    { key: 'moved', label: 'Moved' }
  ];
  const contentRows = result.rows.filter(r => !isMetaOrThirdPartyType(r.type));
  const metaRows = result.rows.filter(r => isMetaOrThirdPartyType(r.type));
  const contentParity = calcParity(contentRows);
  const metaParity = calcParity(metaRows);
  const hasMeta = metaRows.length > 0;
  return (
    <div className="panel summary">
      <div className="summary__parities">
        <div className="summary__parity">
          <div className="summary__parity-value">{contentParity}%</div>
          <div className="summary__parity-label">Content parity</div>
          <div className="summary__parity-sub">{contentRows.length} blocks</div>
        </div>
        {hasMeta && (
          <div className="summary__parity summary__parity--meta">
            <div className="summary__parity-value summary__parity-value--meta">{metaParity}%</div>
            <div className="summary__parity-label">Metadata &amp; 3rd-party</div>
            <div className="summary__parity-sub">{metaRows.length} items</div>
          </div>
        )}
      </div>
      <div className="summary__stats">
        {stats.map(st => (
          <div className={`summary__stat summary__stat--${st.key}`} key={st.key}>
            <span className="summary__stat-count">{s[st.key]}</span>
            <span className="summary__stat-label">{st.label}</span>
          </div>
        ))}
        <div className="summary__stat">
          <span className="summary__stat-count">{s.total}</span>
          <span className="summary__stat-label">Total blocks</span>
        </div>
      </div>
    </div>
  );
}

function ResultRow({ row }) {
  return (
    <div className={`row row--${row.status}`}>
      <div className="row__cell row__cell--ref">
        {row.reference ? (
          <CellContent row={row} side="reference" />
        ) : (
          <span className="row__placeholder">—</span>
        )}
      </div>
      <div className="row__meta">
        <span className={`badge badge--${row.status}`}>{STATUS_LABEL[row.status]}</span>
        <span className="row__type">{typeLabel(row)}</span>
        {row.merged && (
          <span
            className="row__merged"
            title={
              (row.reference?.parts || 1) > (row.candidate?.parts || 1)
                ? 'Merged: multiple blocks on the left match one block on the right'
                : 'Split: one block on the left matches multiple blocks on the right'
            }
          >
            {(row.reference?.parts || 1)}↔{(row.candidate?.parts || 1)} blocks
          </span>
        )}
      </div>
      <div className="row__cell row__cell--cand">
        {row.candidate ? (
          <CellContent row={row} side="candidate" />
        ) : (
          <span className="row__placeholder">—</span>
        )}
      </div>
    </div>
  );
}

function CellContent({ row, side }) {
  if (row.status === 'modified' && row.diff) {
    // Show removed words on the reference side, added words on candidate side.
    return (
      <p className="row__text">
        {row.diff.map((part, i) => {
          if (side === 'reference' && part.added) return null;
          if (side === 'candidate' && part.removed) return null;
          const cls = part.added ? 'diff-add' : part.removed ? 'diff-del' : '';
          return cls ? (
            <mark key={i} className={cls}>{part.value}</mark>
          ) : (
            <span key={i}>{part.value}</span>
          );
        })}
      </p>
    );
  }
  const text = side === 'reference' ? row.reference.text : row.candidate.text;
  return <p className="row__text">{text}</p>;
}

function triggerDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
