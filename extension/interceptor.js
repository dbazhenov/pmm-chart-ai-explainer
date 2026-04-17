/**
 * interceptor.js — runs in MAIN world (page context)
 * Intercepts Grafana's fetch calls to /api/ds/query
 * and forwards query + response data to content.js via postMessage.
 */
(function () {
  'use strict';

  const originalFetch = window.fetch.bind(window);

  window.fetch = async function (...args) {
    const request = args[0];
    const options = args[1];
    const url = typeof request === 'string' ? request : request?.url || '';

    const response = await originalFetch(...args);

    // Only intercept Grafana data source queries
    if (url.includes('/api/ds/query') || url.includes('/api/datasources/proxy')) {
      try {
        const cloned = response.clone();

        // Parse request body to get panelId and query expressions
        let requestBody = null;
        if (options?.body) {
          try {
            requestBody = JSON.parse(
              typeof options.body === 'string' ? options.body : await new Response(options.body).text()
            );
          } catch (_) {}
        }

        // Parse response
        cloned.json().then((responseData) => {
          if (requestBody?.queries?.length) {
            requestBody.queries.forEach((query, index) => {
              const panelId = query.panelId ?? requestBody.panelId ?? null;
              window.postMessage(
                {
                  type: 'PMM_AI_QUERY_DATA',
                  panelId: panelId !== null ? String(panelId) : null,
                  refId: query.refId || String(index),
                  query: {
                    expr: query.expr || query.rawSql || query.query || null,
                    datasource: query.datasource || null,
                    legendFormat: query.legendFormat || null,
                    rawSql: query.rawSql || null,
                    refId: query.refId || null,
                    panelId: panelId
                  },
                  from: requestBody.from,
                  to: requestBody.to,
                  responseFrames: responseData?.results
                    ? Object.values(responseData.results)
                        .flatMap((r) => r.frames || [])
                        .slice(0, 3) // limit to avoid large messages
                    : null,
                  timestamp: Date.now()
                },
                '*'
              );
            });
          }
        }).catch(() => {});
      } catch (_) {}
    }

    return response;
  };
})();
