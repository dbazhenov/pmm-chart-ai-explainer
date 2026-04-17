/**
 * background.js — Chrome Extension Service Worker
 * Handles:
 * 1. Screenshot capture + crop to panel bounds
 * 2. OpenAI GPT-4o vision API call
 * 3. Returns explanation to content.js
 */
'use strict';

// ─── Message router ───────────────────────────────────────────────────────────

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === 'PMM_AI_EXPLAIN') {
    handleExplain(message, sender.tab?.id)
      .then(sendResponse)
      .catch((err) => sendResponse({ error: err.message }));
    return true;
  }

  if (message.type === 'PMM_AI_DEBUG_CALL') {
    handleDebugCall(message)
      .then(sendResponse)
      .catch((err) => sendResponse({ error: err.message }));
    return true;
  }
});

async function handleDebugCall({ imageBase64, prompt }) {
  const { openaiKey, maxTokens } = await chrome.storage.sync.get(['openaiKey', 'maxTokens']);
  if (!openaiKey) {
    return { error: 'OpenAI API key not configured. Click the extension icon to add your key.' };
  }
  try {
    const explanation = await callOpenAI(openaiKey, imageBase64, prompt, maxTokens);
    return { explanation };
  } catch (e) {
    return { error: e.message };
  }
}

// ─── Main handler ─────────────────────────────────────────────────────────────

async function handleExplain(message, tabId) {
  const { panelTitle, rect, queryData, timeRange } = message;

  // 1. Load settings
  const { openaiKey, debugMode, maxTokens } = await chrome.storage.sync.get(['openaiKey', 'debugMode', 'maxTokens']);

  // 2. Capture visible tab → base64 PNG
  let rawDataUrl;
  try {
    rawDataUrl = await chrome.tabs.captureVisibleTab(null, { format: 'png', quality: 95 });
  } catch (e) {
    return { error: `Screenshot failed: ${e.message}` };
  }

  // 3. Crop to panel bounds
  let croppedBase64;
  try {
    croppedBase64 = await cropImage(rawDataUrl, rect);
  } catch (e) {
    croppedBase64 = rawDataUrl.split(',')[1];
  }

  const imageDataUrl = `data:image/png;base64,${croppedBase64}`;

  // 4. Build prompt
  const prompt = buildPrompt(panelTitle, queryData, message.inspectData, message.panelQueries, timeRange);

  // ── DEBUG MODE: return prompt + screenshot, skip OpenAI ──────────────────
  if (debugMode) {
    return { debugMode: true, prompt, imageDataUrl };
  }

  // 5. Require API key for real mode
  if (!openaiKey) {
    return { error: 'OpenAI API key not configured. Click the extension icon to add your key.' };
  }

  // 6. Call OpenAI
  let explanation;
  try {
    explanation = await callOpenAI(openaiKey, croppedBase64, prompt, maxTokens);
  } catch (e) {
    return { error: `OpenAI error: ${e.message}` };
  }

  return { explanation, imageDataUrl };
}

// ─── Image cropping via OffscreenCanvas ───────────────────────────────────────

async function cropImage(dataUrl, rect) {
  const { left, top, width, height, devicePixelRatio = 1 } = rect;
  const dpr = devicePixelRatio;

  // Fetch the data URL as a blob
  const res = await fetch(dataUrl);
  const blob = await res.blob();
  const bitmap = await createImageBitmap(blob);

  const cropX = Math.round(left * dpr);
  const cropY = Math.round(top * dpr);
  const cropW = Math.max(1, Math.round(width * dpr));
  const cropH = Math.max(1, Math.round(height * dpr));

  const canvas = new OffscreenCanvas(cropW, cropH);
  const ctx = canvas.getContext('2d');
  ctx.drawImage(bitmap, cropX, cropY, cropW, cropH, 0, 0, cropW, cropH);

  const resultBlob = await canvas.convertToBlob({ type: 'image/png' });

  // Convert blob → base64
  const arrayBuffer = await resultBlob.arrayBuffer();
  const uint8 = new Uint8Array(arrayBuffer);
  let binary = '';
  for (let i = 0; i < uint8.length; i++) binary += String.fromCharCode(uint8[i]);
  return btoa(binary);
}

// ─── Prompt builder ───────────────────────────────────────────────────────────

function buildPrompt(panelTitle, queryData, inspectData, panelQueries, timeRange) {
  let prompt = `You are a database performance expert analyzing a Grafana chart from Percona Monitoring and Management (PMM).

Panel: "${panelTitle}"
`;

  // ── Time range ───────────────────────────────────────────────────────────
  if (timeRange) {
    const { from, to, displayText } = timeRange;
    if (displayText) {
      prompt += `Time range: ${displayText}\n`;
    } else if (from || to) {
      // Raw Grafana values — e.g. "now-12h" / "now" or epoch ms timestamps
      const fmt = (v) => {
        if (!v) return '?';
        // Epoch ms → human date
        if (/^\d{10,}$/.test(v)) {
          return new Date(Number(v)).toISOString().replace('T', ' ').replace(/\.\d{3}Z$/, ' UTC');
        }
        return v; // "now-12h", "now", etc. — pass through as-is
      };
      prompt += `Time range: ${fmt(from)} → ${fmt(to)}\n`;
    }
  }

  // ── PromQL from Inspect Query tab (always present if available) ──────────
  const queries = panelQueries?.length ? panelQueries
    : inspectData?.queries?.length    ? inspectData.queries
    : queryData?.queries              ? queryData.queries
    : [];

  if (queries.length) {
    prompt += `\nPromQL queries used in this panel:\n`;
    queries.forEach((q) => {
      const label = q.legendFormat
        ? `${q.refId} "${q.legendFormat}"`
        : q.refId || 'query';
      const rows = q.rowCount !== undefined ? ` — ${q.rowCount} data points` : '';
      if (q.expr)   prompt += `  [${label}]${rows}:\n    ${q.expr}\n`;
      if (q.rawSql) prompt += `  [${label}] SQL: ${q.rawSql}\n`;
    });
    prompt += `\nNote: infer the database engine, exporter, and subsystem from the metric name prefixes ` +
              `(e.g. mysql_* → MySQL, pg_* → PostgreSQL, mongodb_* → MongoDB, node_* → Linux/OS, ` +
              `redis_* → Redis, proxysql_* → ProxySQL) and use that context throughout your analysis.\n`;
  }

  prompt += `
Please analyze the chart image and provide:
1. **What this metric measures** — what this metric tracks, what the values represent, and what is considered normal range for this type of metric
2. **Anomalies & observations** — identify any spikes, drops, unusual patterns, or values outside normal range; if everything looks normal, say "No anomalies detected"
3. **What it means** — (only if anomalies were found) interpret the performance or health implications
4. **Recommended action** — (only if anomalies were found) concrete next steps; skip entirely if healthy
5. **Related PMM dashboards & panels** — suggest 2–3 relevant PMM dashboards or panels that complement this metric, whether or not anomalies were found (e.g. what to check alongside this panel for a complete picture)

Do not fabricate issues. Be concise and practical. Target audience: database administrators.`;

  // Append data frames at the end (one section per frame)
  if (inspectData?.frames?.length) {
    // De-duplicate: if a "joined by time" frame already covers multiple series,
    // skip subsequent single-series frames whose sole data column is already
    // present as a column in the joined frame — they are pure repetition.
    const joinedFrame = inspectData.frames.find(
      (f) => /joined/i.test(f.name || '') && (f.headers || []).length > 2
    );
    const joinedColumns = joinedFrame
      ? new Set((joinedFrame.headers || []).map((h) => h.trim()))
      : null;

    const isRedundant = (frame) => {
      if (!joinedColumns || frame === joinedFrame) return false;
      // A frame is redundant if it has exactly 2 columns (Time + one series)
      // and that series column already exists in the joined frame.
      const cols = (frame.headers || []).map((h) => h.trim());
      return cols.length === 2 && joinedColumns.has(cols[1]);
    };

    for (const frame of inspectData.frames) {
      if (isRedundant(frame)) continue;
      // Truncate column headers that contain expanded PromQL expressions —
      // they appear when Grafana substitutes template variables into metric selectors.
      // The full query is already in the "PromQL queries" section above; here we
      // only need a short label so the data rows remain readable.
      const truncateHeader = (h) => {
        const s = (h || '').trim();
        if (s.length <= 60) return s;
        // If it looks like a PromQL expression, extract just the metric name
        const metricMatch = s.match(/^([a-zA-Z_:][a-zA-Z0-9_:]*)/);
        if (metricMatch) return metricMatch[1] + ' (…)';
        return s.slice(0, 57) + '…';
      };
      const headers = (frame.headers || []).map(truncateHeader).join(' | ') || 'Time | Value';
      const title = frame.name ? ` — ${frame.name}` : '';
      prompt += `\n\n---\nData${title} (${frame.rows.length} rows):\n`;
      prompt += headers + '\n';
      prompt += (frame.rows || []).map((r) => r.join(' | ')).join('\n');
    }
  }

  return prompt;
}

// ─── OpenAI GPT-4o Vision API ─────────────────────────────────────────────────

async function callOpenAI(apiKey, imageBase64, prompt, maxTokens = 800) {
  const body = {
    model: 'gpt-4o',
    max_tokens: maxTokens,
    messages: [
      {
        role: 'user',
        content: [
          {
            type: 'image_url',
            image_url: {
              url: `data:image/png;base64,${imageBase64}`,
              detail: 'high',
            },
          },
          {
            type: 'text',
            text: prompt,
          },
        ],
      },
    ],
  };

  const response = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    const errData = await response.json().catch(() => ({}));
    const msg = errData.error?.message || `HTTP ${response.status}`;
    throw new Error(msg);
  }

  const data = await response.json();
  const content = data.choices?.[0]?.message?.content;
  if (!content) throw new Error('Empty response from OpenAI');
  return content;
}
