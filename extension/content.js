/**
 * content.js — runs in ISOLATED world
 * - Listens to query data from interceptor.js
 * - Injects "?" buttons into Grafana panels
 * - Handles click → screenshot → OpenAI → show modal
 */
'use strict';

// ─── Plugin enabled state ─────────────────────────────────────────────────────

let pluginEnabled = true;

chrome.storage.sync.get('pluginEnabled', ({ pluginEnabled: val }) => {
  pluginEnabled = val !== false; // default true
  // Delay initial injection so Grafana panels have time to render
  if (pluginEnabled) setTimeout(injectButtons, 1500);
});

chrome.storage.onChanged.addListener((changes) => {
  if ('pluginEnabled' in changes) {
    pluginEnabled = changes.pluginEnabled.newValue !== false;
    if (pluginEnabled) {
      injectButtons();
    } else {
      document.querySelectorAll('.pmm-ai-btn').forEach((b) => b.remove());
    }
  }
});

// ─── State ────────────────────────────────────────────────────────────────────

/** Map of panelId → latest { query, responseFrames, from, to, timestamp } */
const panelQueryMap = {};

/**
 * Last-captured queries from ANY intercepted /api/ds/query request.
 * Used by fetchInspectData to read PromQL after clicking Refresh,
 * because Grafana 11 omits panelId from the request body.
 */
let lastCapturedQueries = [];
let lastCapturedAt = 0;
let lastCapturedFrames = [];   // response frames from /api/ds/query (for data table)

// ─── Message listener from interceptor.js ────────────────────────────────────

window.addEventListener('message', (event) => {
  if (event.source !== window) return;
  if (event.data?.type !== 'PMM_AI_QUERY_DATA') return;

  const { panelId, query, responseFrames, from, to, timestamp } = event.data;

  // Always track the latest intercepted query (even without panelId)
  // so fetchInspectData can read PromQL after triggering a Refresh.
  if (query?.expr || query?.rawSql) {
    const refId = query.refId || 'A';
    const existing = lastCapturedQueries.findIndex((q) => q.refId === refId);
    if (existing >= 0) lastCapturedQueries[existing] = query;
    else lastCapturedQueries.push(query);
    lastCapturedAt = timestamp || Date.now();
  }
  // Accumulate response frames for the data table (reset on each Refresh cycle)
  if (responseFrames?.length) {
    lastCapturedFrames.push(...responseFrames);
  }

  if (!panelId) return;

  // Accumulate queries per panel (multiple refIds per panel)
  if (!panelQueryMap[panelId]) {
    panelQueryMap[panelId] = { queries: [], responseFrames: null, from, to, timestamp };
  }
  const entry = panelQueryMap[panelId];
  // Replace or add query by refId
  const existing = entry.queries.findIndex((q) => q.refId === query.refId);
  if (existing >= 0) {
    entry.queries[existing] = query;
  } else {
    entry.queries.push(query);
  }
  if (responseFrames) entry.responseFrames = responseFrames;
  entry.from = from;
  entry.to = to;
  entry.timestamp = timestamp;
});

// ─── Panel detection (Grafana 11) ─────────────────────────────────────────────
//
// Real Grafana 11 DOM (confirmed from live PMM):
//   <div data-viz-panel-key="panel-1034">          ← panel ID here
//     <section data-testid="data-testid Panel header Disk Writes"
//              class="css-...-panel-container">     ← panel root (section)
//       <div data-testid="header-container">        ← header row
//         <div class="css-...-panel-title">
//           <h2 title="Disk Writes">Disk Writes</h2>
//         </div>
//         <div data-testid="title-items-container"> ← insert button here
//           ...existing icons...
//         </div>
//         <div class="css-...-right-aligned-container"></div>
//         <button class="show-on-hover ...panel-menu">⋮</button>
//       </div>
//       ...chart content...
//     </section>
//   </div>

/**
 * Extract numeric panel ID from data-viz-panel-key="panel-1034" → "1034"
 */
function getPanelId(vizPanelEl) {
  const key = vizPanelEl.getAttribute('data-viz-panel-key') || '';
  const match = key.match(/panel-(\d+)/);
  return match ? match[1] : key || null;
}

/**
 * Extract panel title. Try multiple sources in priority order.
 */
function getPanelTitle(sectionEl) {
  // 1. h2[title] inside the panel header (most reliable)
  const h2 = sectionEl.querySelector('[data-testid="header-container"] h2[title]');
  if (h2?.getAttribute('title')) return h2.getAttribute('title');

  // 2. data-testid on section: "data-testid Panel header Disk Writes"
  const testId = sectionEl.getAttribute('data-testid') || '';
  const fromTestId = testId.replace(/^data-testid Panel header\s+/, '').trim();
  if (fromTestId && fromTestId !== testId) return fromTestId;

  // 3. aria-label on panel menu button
  const menuBtn = sectionEl.querySelector('button[aria-label*="Menu for panel"]');
  if (menuBtn) {
    const label = menuBtn.getAttribute('aria-label') || '';
    const m = label.match(/Menu for panel with title (.+)/);
    if (m) return m[1];
  }

  // 4. Any h2 text content
  const anyH2 = sectionEl.querySelector('h2');
  if (anyH2?.textContent?.trim()) return anyH2.textContent.trim();

  return 'Chart';
}

// ─── Button injection ─────────────────────────────────────────────────────────

function injectButtons() {
  if (!pluginEnabled) return;
  // Find all viz panel wrappers that have a panel key
  document.querySelectorAll('[data-viz-panel-key]').forEach((vizEl) => {
    // Skip if button already injected
    if (vizEl.querySelector('.pmm-ai-btn')) return;

    const panelId = getPanelId(vizEl);
    if (!panelId) return;

    // The panel section is inside the viz wrapper
    const section = vizEl.querySelector('section[data-testid*="Panel header"]') ||
                    vizEl.querySelector('section[class*="panel-container"]') ||
                    vizEl.querySelector('section');
    if (!section) return;

    const panelTitle = getPanelTitle(section);

    // Build the button
    const btn = document.createElement('button');
    btn.className = 'pmm-ai-btn';
    btn.textContent = 'AI';
    btn.title = 'Explain this chart with AI';
    btn.setAttribute('data-panel-id', panelId);
    btn.setAttribute('aria-label', 'Explain with AI');

    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      e.preventDefault();
      handleExplain(section, panelId, panelTitle);
    });

    // Insert into title-items-container (sits next to existing header icons)
    const titleItems = section.querySelector('[data-testid="title-items-container"]');
    if (titleItems) {
      titleItems.appendChild(btn);
    } else {
      // Fallback: right-aligned container or header itself
      const header = section.querySelector('[data-testid="header-container"]') || section;
      header.style.position = 'relative';
      header.appendChild(btn);
    }
  });
}

// ─── MutationObserver — handles lazy-loaded panels ────────────────────────────

let injectTimeout = null;
const observer = new MutationObserver(() => {
  clearTimeout(injectTimeout);
  injectTimeout = setTimeout(injectButtons, 300);
});

observer.observe(document.documentElement, { childList: true, subtree: true });

// Initial injection is triggered by the storage callback above (after pluginEnabled is loaded)

// ─── Main explain handler ─────────────────────────────────────────────────────

async function handleExplain(panelEl, panelId, panelTitle) {
  // Prevent double-clicks
  if (document.querySelector('.pmm-ai-overlay')) return;

  // Show spinner on the button — don't open modal yet (it would appear in the screenshot)
  const btn = panelEl.querySelector('.pmm-ai-btn') ||
              document.querySelector(`.pmm-ai-btn[data-panel-id="${panelId}"]`);
  if (btn) {
    btn.textContent = '…';
    btn.disabled = true;
  }

  const restoreBtn = () => {
    if (btn) { btn.textContent = 'AI'; btn.disabled = false; }
  };

  try {
    const { includeData } = await chrome.storage.sync.get('includeData');

    setStatus('Collecting', 'Opening inspector…');

    // ── Always: open Inspect + Refresh to get the REAL executed PromQL ────
    // (variables like $node_name and $interval are substituted in the actual
    //  query captured by the interceptor; the dashboard JSON API only has
    //  the raw template with unresolved variables)
    let panelQueries = [];
    let inspectData = null;

    const inspectResult = await fetchInspectData(panelEl, panelId, !!includeData);
    if (inspectResult) {
      panelQueries = inspectResult.queries || [];
      if (includeData) inspectData = inspectResult;
    }

    // ── Fallback: dashboard API (gives template vars, better than nothing) ─
    if (!panelQueries.length) {
      panelQueries = await fetchPanelQueriesFromAPI(panelId);
    }

    setStatus('Sending', 'Taking screenshot & calling AI…');

    const panelRect = panelEl.getBoundingClientRect();

    // If we're inside an iframe (Grafana embedded in PMM UI),
    // getBoundingClientRect() returns coords relative to the iframe viewport.
    // captureVisibleTab() captures the top-level page, so we must add the
    // iframe's own offset within the parent page.
    let iframeLeft = 0;
    let iframeTop = 0;
    try {
      const frameEl = window.frameElement; // null if already top-level
      if (frameEl) {
        const frameRect = frameEl.getBoundingClientRect();
        iframeLeft = frameRect.left;
        iframeTop = frameRect.top;
      }
    } catch (_) {}

    const queryData = panelQueryMap[panelId] || null;
    const timeRange = getTimeRange();

    const result = await chrome.runtime.sendMessage({
      type: 'PMM_AI_EXPLAIN',
      panelId,
      panelTitle,
      rect: {
        left:   panelRect.left + iframeLeft,
        top:    panelRect.top  + iframeTop,
        width:  panelRect.width,
        height: panelRect.height,
        devicePixelRatio: window.devicePixelRatio || 1,
      },
      queryData,
      panelQueries,
      inspectData,
      timeRange,
    });

    // Screenshot is done — now safe to show modal
    clearStatus();
    restoreBtn();

    if (result?.error) {
      showModal({ error: result.error, panelTitle });
    } else if (result?.debugMode) {
      showModal({ debugPrompt: result.prompt, panelTitle, imageDataUrl: result.imageDataUrl });
    } else {
      showModal({ explanation: result.explanation, panelTitle, imageDataUrl: result.imageDataUrl });
    }
  } catch (err) {
    clearStatus();
    restoreBtn();
    showModal({ error: err.message || 'Unknown error', panelTitle });
  }
}

// ─── PromQL from Grafana Dashboard API ───────────────────────────────────────

/**
 * Reads PromQL expressions for a panel directly from the Grafana dashboard API.
 * Uses the existing browser session — no auth needed, no UI interaction.
 * URL pattern: /d/{uid}/{slug} or /graph/d/{uid}/{slug}
 */
async function fetchPanelQueriesFromAPI(panelId) {
  try {
    // Extract Grafana base path + dashboard UID from URL.
    // PMM serves Grafana under /graph/, so the path is /graph/d/{uid}/{slug}.
    // Capturing the prefix before /d/ ensures the API call uses the right base.
    const match = window.location.pathname.match(/^(.*?)\/d\/([^/?#]+)/);
    if (!match) return [];
    const grafanaBase = match[1]; // e.g. "/graph" or ""
    const dashUid = match[2];

    const resp = await fetch(`${grafanaBase}/api/dashboards/uid/${dashUid}`);
    if (!resp.ok) return [];

    const data = await resp.json();
    const panels = data.dashboard?.panels || [];

    // Also look inside rows (collapsed panel groups)
    const allPanels = panels.flatMap((p) =>
      p.type === 'row' ? (p.panels || []) : [p]
    );

    const panel = allPanels.find((p) => String(p.id) === String(panelId));
    if (!panel) return [];

    return (panel.targets || [])
      .filter((t) => t.expr || t.rawSql)
      .map((t) => ({
        refId: t.refId || 'A',
        expr: t.expr || t.rawSql || '',
        legendFormat: t.legendFormat || '',
      }));
  } catch (_) {
    return [];
  }
}

// ─── Inspect → Data table reader ─────────────────────────────────────────────

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(selector, root = document, timeout = 3000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    const el = root.querySelector(selector);
    if (el) return el;
    await delay(80);
  }
  return null;
}

/**
 * Opens the Grafana Inspect panel and collects PromQL + data frames.
 *
 * When includeTableData = true  → opens Data tab directly (Grafana auto-runs
 *   queries, interceptor catches PromQL); iterates all "Show data frame" options.
 * When includeTableData = false → opens Query tab, clicks Refresh, waits for
 *   the interceptor to capture PromQL; no data table reading.
 *
 * Returns { queries, frames } or null on failure.
 */
async function fetchInspectData(sectionEl, panelId, includeTableData = false) {
  const navigate = (search) => {
    window.history.pushState({}, '', `${window.location.pathname}${search}`);
    window.dispatchEvent(new PopStateEvent('popstate', { state: null }));
  };

  const origSearch = window.location.search;

  const closeDrawer = async () => {
    const closeBtn = document.querySelector('[data-testid="data-testid Drawer close"]');
    if (closeBtn) closeBtn.click();
    else document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await delay(250);
    if (new URLSearchParams(window.location.search).has('inspect')) {
      navigate(origSearch);
      await delay(150);
    }
  };

  // Reset interceptor state so stale queries from other panels don't bleed in
  lastCapturedQueries = [];
  lastCapturedAt = 0;
  lastCapturedFrames = [];

  const readInterceptedQueries = () =>
    lastCapturedQueries
      .filter((q) => q.expr || q.rawSql)
      .map((q) => ({
        refId: q.refId || 'A',
        expr: q.expr || q.rawSql || '',
        legendFormat: q.legendFormat || '',
      }))
      .filter((q) => q.expr);

  const waitForDrawer = async () => {
    for (let i = 0; i < 25; i++) {
      await delay(180);
      const d = document.querySelector('.rc-drawer-content[role="dialog"]') ||
                document.querySelector('[aria-label*="Drawer title"]');
      if (d) return d;
    }
    return null;
  };

  try {
    // Always open Data tab — Grafana auto-executes queries on open,
    // interceptor captures PromQL without any Refresh click needed.
    const params = new URLSearchParams(origSearch);
    params.set('inspect', `panel-${panelId}`);
    params.set('inspectTab', 'data');
    navigate(`?${params.toString()}`);

    const drawer = await waitForDrawer();
    if (!drawer) { navigate(origSearch); return null; }

    setStatus('Collecting', 'Loading data…');

    // Wait up to 15 s for first table row (signals query executed + rendered)
    for (let i = 0; i < 50; i++) {
      await delay(300);
      if (drawer.querySelector('[data-testid="data-testid table body"] [role="row"]')) break;
    }

    const frames = includeTableData ? await readAllDataFrames(drawer) : [];
    const queries = readInterceptedQueries();

    await closeDrawer();
    if (!queries.length && !frames.length) return null;
    return { queries, frames };

  } catch (e) {
    navigate(origSearch);
    return null;
  }
}


// ─── Status badge ─────────────────────────────────────────────────────────────

const PMM_LOGO_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1123.51 1123.51" width="18" height="18">
  <path fill="#653df4" d="M1080.68,1011.16H42.83L561.75,112.35l518.93,898.8ZM71.19,994.78h981.12L561.75,145.1Z"/>
  <polygon fill="#653df4" points="529.44 662.42 773.07 662.42 651.25 451.44 529.44 662.42"/>
  <polygon fill="#653df4" points="435.89 555.32 419.17 526.36 340.61 662.42 374.06 662.42 435.89 555.32"/>
  <polygon fill="#653df4" points="587.99 516.98 535.5 426.08 399.05 662.42 504.03 662.42 587.99 516.98"/>
  <polygon fill="#653df4" points="529.44 683.48 773.07 683.48 651.25 894.45 529.44 683.48"/>
  <polygon fill="#653df4" points="435.89 790.57 419.17 819.53 340.61 683.48 374.06 683.48 435.89 790.57"/>
  <polygon fill="#653df4" points="587.99 828.91 535.5 919.81 399.05 683.48 504.03 683.48 587.99 828.91"/>
</svg>`;

function setStatus(step, detail) {
  let badge = document.getElementById('pmm-status-badge');
  if (!badge) {
    badge = document.createElement('div');
    badge.id = 'pmm-status-badge';
    badge.className = 'pmm-status-badge';
    document.body.appendChild(badge);
  }
  badge.innerHTML = `
    <span class="pmm-status-icon">${PMM_LOGO_SVG}</span>
    <span class="pmm-status-step">${escapeHtml(step)}</span>
    <span class="pmm-status-text">${escapeHtml(detail)}</span>`;
}

function clearStatus() {
  document.getElementById('pmm-status-badge')?.remove();
}

// ─── Data-tab frame reader ────────────────────────────────────────────────────

/**
 * Iterates all options in the "Show data frame" selector inside the Grafana
 * Inspect Data tab, reads the visible table for each option, and returns an
 * array of { name, headers, rows }.
 *
 * Capped at MAX_FRAMES to keep the prompt size reasonable.
 */
// No row cap — take all rows visible in the virtual-scroll viewport.
// The table only renders what's physically on screen (~5–15 rows typically).
const MAX_ROWS_PER_FRAME = Infinity;

async function readAllDataFrames(drawer) {
  const frames = [];

  // ── Expand "Data options" if collapsed ───────────────────────────────
  const expandBtn = drawer.querySelector(
    'button[aria-controls="Data options"][aria-expanded="false"]'
  );
  if (expandBtn) { expandBtn.click(); await delay(300); }

  // ── Locate the react-select input ────────────────────────────────────
  // Re-query every call — Grafana may re-render the component after selection.
  const getInput = () => drawer.querySelector('input[aria-label="Select dataframe"]');

  if (!getInput()) {
    // Single-frame panel — no selector, just read current table
    const { headers, rows } = readTableRows(drawer);
    if (rows.length) frames.push({ name: '', headers, rows: rows });
    return frames;
  }

  // ── Helpers ───────────────────────────────────────────────────────────
  // The react-select menu renders as a portal at document level, not inside
  // the drawer. Grafana uses data-testid="data-testid Select menu" on the
  // listbox and data-testid="data-testid Select option" on each option.
  const menuIsOpen  = () => !!document.querySelector('[data-testid="data-testid Select menu"]');
  const getOptions  = () => [...document.querySelectorAll('[data-testid="data-testid Select option"]')];

  // Navigate from input up 3 levels to reach the react-select control div
  // DOM: input → div[data-value] → div.value-container → div.control (css-1i88p6p)
  const getControl = () => getInput()?.parentElement?.parentElement?.parentElement ?? null;

  // ── Open dropdown ─────────────────────────────────────────────────────
  // react-select opens on mousedown on the control container.
  // `input.click()` or `input.focus()` alone does NOT open it.
  const openDropdown = async () => {
    if (menuIsOpen()) return true;
    const input   = getInput();
    const control = getControl();
    if (!input || !control) return false;

    // Method 1: mousedown on the react-select control div (most reliable)
    control.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, view: window }));
    control.dispatchEvent(new MouseEvent('mouseup',   { bubbles: true, cancelable: true, view: window }));
    for (let i = 0; i < 8; i++) { await delay(100); if (menuIsOpen()) return true; }

    // Method 2: focus + ArrowDown keydown
    input.focus();
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', keyCode: 40, which: 40, bubbles: true, cancelable: true }));
    for (let i = 0; i < 8; i++) { await delay(100); if (menuIsOpen()) return true; }

    // Method 3: mousedown on the suffix (chevron arrow icon)
    const suffix = control.querySelector('[class*="suffix"]');
    if (suffix) {
      suffix.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, view: window }));
      suffix.dispatchEvent(new MouseEvent('mouseup',   { bubbles: true, cancelable: true, view: window }));
      for (let i = 0; i < 8; i++) { await delay(100); if (menuIsOpen()) return true; }
    }

    return false;
  };

  const closeDropdown = () => {
    getInput()?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true }));
  };

  // ── Open once, collect option texts, then iterate without closing ─────
  // We keep the menu open for i=0 and re-open for each subsequent option.
  // Closing and re-opening the menu is unreliable — clicking an option
  // closes it naturally, so we only need to re-open starting from i=1.
  if (!(await openDropdown())) {
    // Dropdown won't open — read whatever is currently visible
    const { headers, rows } = readTableRows(drawer);
    if (rows.length) frames.push({ name: '', headers, rows: rows });
    return frames;
  }

  const optionTexts = getOptions().map(
    (o) => o.querySelector('span')?.textContent?.trim() ?? o.textContent.trim()
  );

  if (!optionTexts.length) {
    // Menu opened but no options found — read current table
    closeDropdown();
    const { headers, rows } = readTableRows(drawer);
    if (rows.length) frames.push({ name: '', headers, rows: rows });
    return frames;
  }

  // ── Iterate every option ──────────────────────────────────────────────
  for (let i = 0; i < optionTexts.length; i++) {
    // i=0: menu is already open; i>0: re-open after previous click closed it
    if (i > 0 && !(await openDropdown())) break;

    const opts = getOptions();
    if (!opts[i]) { closeDropdown(); break; }

    // Snapshot first cell to detect table re-render after selection
    const prevCell = drawer.querySelector(
      '[data-testid="data-testid table body"] [role="row"] [role="cell"]'
    )?.textContent;

    opts[i].click(); // clicking an option closes the menu automatically

    // Wait for table to re-render (first cell text changes) — up to 2 s
    for (let j = 0; j < 10; j++) {
      await delay(200);
      const cur = drawer.querySelector(
        '[data-testid="data-testid table body"] [role="row"] [role="cell"]'
      )?.textContent;
      if (cur !== prevCell) break;
    }

    const { headers, rows } = readTableRows(drawer);
    if (rows.length) {
      frames.push({ name: optionTexts[i], headers, rows: rows });
    }
  }

  return frames;
}

/**
 * Reads the currently visible table inside the Grafana inspect drawer.
 * Scoped entirely to `drawer` to avoid picking up tables from the dashboard.
 */
function readTableRows(drawer) {
  // Headers: [role="columnheader"] → <button><svg/><div>Name</div></button>
  const headers = [...drawer.querySelectorAll('[role="columnheader"]')]
    .map((th) => (th.querySelector('button div')?.textContent || th.textContent).trim())
    .filter(Boolean);

  // Rows: inside [data-testid="data-testid table body"].
  // Cells may wrap text in <a data-testid="data-testid Data link"><div>text</div></a>
  const rows = [
    ...drawer.querySelectorAll('[data-testid="data-testid table body"] [role="row"]'),
  ].map((row) =>
    [...row.querySelectorAll('[role="cell"]')].map((cell) => {
      // Prefer the innermost text div (skips link decorations)
      const inner = cell.querySelector('[data-testid="data-testid Data link"] div') ||
                    cell.querySelector('div') ||
                    cell;
      return inner.textContent.trim();
    })
  ).filter((r) => r.some((c) => c.length > 0));

  return { headers, rows };
}

// ─── Time range helper ────────────────────────────────────────────────────────

/**
 * Returns the current Grafana dashboard time range.
 *
 * Priority:
 *  1. Human-readable text from the time-picker toolbar element
 *     (e.g. "Last 12 hours", "2024-04-01 00:00 – 2024-04-02 00:00")
 *  2. Raw `from` / `to` URL parameters as fallback
 */
function getTimeRange() {
  const params = new URLSearchParams(window.location.search);
  const from = params.get('from') || '';
  const to   = params.get('to')   || '';

  // Grafana renders the time-range display as:
  //   <span aria-live="polite" aria-atomic="true">
  //     <span>Last 12 hours</span>  ← the text we want
  //   </span>
  // These CSS classes are unstable — use the ARIA attributes as the stable hook.
  let displayText = '';
  try {
    const candidates = [...document.querySelectorAll('[aria-live="polite"][aria-atomic="true"]')];
    for (const el of candidates) {
      // The first child <span> holds the human-readable text; fall back to the
      // element's own textContent if the inner span is absent.
      const text = (el.querySelector('span')?.textContent || el.textContent).trim();
      if (text) { displayText = text; break; }
    }
  } catch (_) { /* ignore */ }

  return { from, to, displayText };
}

// ─── Modal UI ─────────────────────────────────────────────────────────────────

function showModal({ error, explanation, debugPrompt, panelTitle, imageDataUrl }) {
  document.querySelector('.pmm-ai-overlay')?.remove();

  const overlay = document.createElement('div');
  overlay.className = 'pmm-ai-overlay';

  let titlePrefix = 'AI Analysis';
  let bodyHtml = '';

  if (error) {
    bodyHtml = `<div class="pmm-ai-error">⚠️ ${escapeHtml(error)}</div>`;

  } else if (debugPrompt != null) {
    // ── Debug mode view ─────────────────────────────────────────────────────
    titlePrefix = '🛠 Debug Preview';
    const imgHtml = imageDataUrl
      ? `<img class="pmm-ai-screenshot" src="${imageDataUrl}" alt="Chart screenshot" />`
      : '';
    bodyHtml = `
      ${imgHtml}
      <div class="pmm-ai-debug-section">
        <div class="pmm-ai-debug-label">
          <span>Prompt that will be sent to GPT-4o</span>
          <button class="pmm-ai-copy-btn" data-copy="${escapeAttr(debugPrompt)}">Copy</button>
        </div>
        <pre class="pmm-ai-debug-prompt">${escapeHtml(debugPrompt)}</pre>
      </div>
      <button class="pmm-ai-send-btn">Send to OpenAI ↗</button>
      <div class="pmm-ai-result-area"></div>`;

  } else {
    // ── Normal AI result ────────────────────────────────────────────────────
    const imgHtml = imageDataUrl
      ? `<img class="pmm-ai-screenshot" src="${imageDataUrl}" alt="Chart screenshot" />`
      : '';
    bodyHtml = `
      ${imgHtml}
      <div class="pmm-ai-explanation">${markdownToHtml(explanation)}</div>`;
  }

  overlay.innerHTML = `
    <div class="pmm-ai-modal" role="dialog" aria-modal="true" aria-label="AI Chart Analysis">
      <div class="pmm-ai-modal-header">
        <div class="pmm-ai-modal-title">
          <span class="pmm-ai-icon">✦</span>
          ${titlePrefix}: ${escapeHtml(panelTitle)}
        </div>
        <button class="pmm-ai-close" aria-label="Close">✕</button>
      </div>
      <div class="pmm-ai-modal-body">
        ${bodyHtml}
      </div>
    </div>`;

  // Copy button (debug mode)
  overlay.querySelector('.pmm-ai-copy-btn')?.addEventListener('click', (e) => {
    const text = e.currentTarget.getAttribute('data-copy');
    navigator.clipboard.writeText(text).then(() => {
      e.currentTarget.textContent = 'Copied!';
      setTimeout(() => { e.currentTarget.textContent = 'Copy'; }, 2000);
    });
  });

  // Send to OpenAI button (debug mode)
  overlay.querySelector('.pmm-ai-send-btn')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    const resultArea = overlay.querySelector('.pmm-ai-result-area');

    btn.disabled = true;
    btn.textContent = 'Sending…';
    resultArea.innerHTML = `
      <div class="pmm-ai-loading" style="justify-content:flex-start;padding:16px 0 4px">
        <div class="pmm-ai-spinner"></div>
        <span>Waiting for GPT-4o…</span>
      </div>`;

    try {
      const base64 = imageDataUrl ? imageDataUrl.split(',')[1] : null;
      const result = await chrome.runtime.sendMessage({
        type: 'PMM_AI_DEBUG_CALL',
        imageBase64: base64,
        prompt: debugPrompt,
      });

      btn.style.display = 'none';

      if (result?.error) {
        resultArea.innerHTML = `<div class="pmm-ai-error" style="margin-top:12px">⚠️ ${escapeHtml(result.error)}</div>`;
      } else {
        resultArea.innerHTML = `
          <div class="pmm-ai-debug-label" style="margin-top:16px">
            <span>GPT-4o Response</span>
          </div>
          <div class="pmm-ai-explanation">${markdownToHtml(result.explanation)}</div>`;
      }
    } catch (err) {
      btn.disabled = false;
      btn.textContent = 'Send to OpenAI ↗';
      resultArea.innerHTML = `<div class="pmm-ai-error" style="margin-top:12px">⚠️ ${escapeHtml(err.message)}</div>`;
    }
  });

  // Close handlers
  overlay.querySelector('.pmm-ai-close').addEventListener('click', () => overlay.remove());
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) overlay.remove();
  });
  document.addEventListener('keydown', function onEsc(e) {
    if (e.key === 'Escape') { overlay.remove(); document.removeEventListener('keydown', onEsc); }
  });

  document.body.appendChild(overlay);
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function escapeAttr(str) {
  return String(str).replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/** Minimal markdown → HTML: bold, code, headings, lists, line breaks */
function markdownToHtml(text) {
  if (!text) return '';
  return text
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/^### (.+)$/gm, '<h4>$1</h4>')
    .replace(/^## (.+)$/gm, '<h3>$1</h3>')
    .replace(/^# (.+)$/gm, '<h2>$1</h2>')
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/\*(.+?)\*/g, '<em>$1</em>')
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/^[-*] (.+)$/gm, '<li>$1</li>')
    .replace(/(<li>.*<\/li>)/s, '<ul>$1</ul>')
    .replace(/^\d+\. (.+)$/gm, '<li>$1</li>')
    .replace(/\n\n/g, '</p><p>')
    .replace(/\n/g, '<br>')
    .replace(/^(?!<[hlu])(.+)$/gm, (m) => m.startsWith('<') ? m : `<p>${m}</p>`);
}
