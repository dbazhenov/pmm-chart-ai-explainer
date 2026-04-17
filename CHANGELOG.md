# Changelog

All notable changes to this project will be documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
This project uses [Semantic Versioning](https://semver.org/).

---

## [1.0.0] — 2025-04-17

### Added

- **AI button** injected into every PMM/Grafana dashboard panel header
- **GPT-4o Vision analysis** — panel screenshot + PromQL sent to OpenAI for visual and metric-aware analysis
- **fetch interceptor** (`interceptor.js`, MAIN world) captures real executed PromQL with substituted template variables from Grafana's `/api/ds/query` requests
- **Inspect → Data integration** — optionally opens the Grafana inspect drawer and iterates all "Show data frame" dropdown options to collect actual metric values
- **Time range context** — current dashboard time window included in the prompt (reads from URL params and the Grafana time-picker display element)
- **Database-type inference** — prompt instructs GPT-4o to identify MySQL, PostgreSQL, MongoDB, ProxySQL, Redis/Valkey, and OS metrics from metric name prefixes
- **Smart frame deduplication** — "Series joined by time" frame suppresses redundant single-series frames in the prompt
- **Long header truncation** — expanded PromQL expressions in data table column headers are trimmed to the metric name to save tokens
- **Related panels** — GPT-4o always suggests relevant PMM dashboards/panels even when no anomalies are detected
- **Debug mode** — preview prompt + screenshot; optional "Send to OpenAI" button to test without leaving debug view
- **Popup settings**: API key, plugin enabled toggle, Include Data toggle, Debug mode toggle, Max tokens input (200–16 000)
- **Status badge** — PMM-branded progress indicator shown during data collection
- Panel screenshot cropped to exact panel bounds via `OffscreenCanvas` with device pixel ratio support
- iframe offset correction for PMM's embedded Grafana iframe layout
- Fallback to Grafana dashboard API (`/api/dashboards/uid/…`) when interceptor has no queries for a panel
- MutationObserver for late-rendered panels (lazy loading, navigation within SPA)
