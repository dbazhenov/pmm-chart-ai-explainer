# Contributing to PMM Chart AI Explainer

Thank you for your interest in contributing! This document explains how to get started, what we're looking for, and how to submit changes.

---

## Table of contents

- [Code of Conduct](#code-of-conduct)
- [Getting started](#getting-started)
- [Ways to contribute](#ways-to-contribute)
- [Development setup](#development-setup)
- [Submitting a pull request](#submitting-a-pull-request)
- [Reporting bugs](#reporting-bugs)
- [Suggesting features](#suggesting-features)
- [Code style](#code-style)

---

## Code of Conduct

This project follows the [Contributor Covenant Code of Conduct](https://www.contributor-covenant.org/version/2/1/code_of_conduct/). By participating you agree to abide by its terms. Please be respectful and constructive in all interactions.

---

## Getting started

1. **Fork** the repository on GitHub
2. **Clone** your fork locally:
   ```bash
   git clone https://github.com/<your-username>/pmm-chart-ai-explainer.git
   cd pmm-chart-ai-explainer
   ```
3. Load the extension in Chrome (see [README § Installation](README.md#installation))
4. Create a branch for your change:
   ```bash
   git checkout -b feat/my-feature
   # or
   git checkout -b fix/issue-123
   ```

---

## Ways to contribute

| Type | Examples |
|---|---|
| 🐛 Bug fixes | Wrong data captured, button not appearing, modal layout broken |
| ✨ New features | Support for additional AI providers, new prompt sections, keyboard shortcuts |
| 📝 Documentation | Improving README, adding screenshots, fixing typos |
| 🌐 PMM compatibility | Fixes for new Grafana/PMM versions, different panel types |
| ⚡ Performance | Reducing token usage, faster data collection, better deduplication |
| 🧪 Testing | Manual test plans, edge case coverage |

---

## Development setup

No build step required — the extension runs directly from source.

### Load in Chrome

1. Go to `chrome://extensions`
2. Enable **Developer mode**
3. Click **Load unpacked** → select the **`extension/`** subfolder
4. After any code change click the **↺ refresh** icon on the extension card

### Debug tools

- **Background service worker logs**: `chrome://extensions` → click *Service Worker* link under the extension
- **Content script logs**: DevTools Console on the PMM page (filter by `content.js`)
- **Debug Mode**: Enable in the popup → click AI on any panel → see the exact prompt and screenshot without spending API tokens

### Key files to know

```
extension/
├── interceptor.js   ← fetch interceptor (MAIN world) — touches window.fetch
├── content.js       ← everything visible: buttons, drawer navigation, data reading, modal
├── background.js    ← screenshot, image crop, prompt builder, OpenAI call
├── popup.html/js    ← settings UI
├── styles.css       ← modal + button CSS
└── icons/           ← extension icons (16, 48, 128 px)
```

---

## Submitting a pull request

1. Make sure your branch is up to date with `main`:
   ```bash
   git fetch origin
   git rebase origin/main
   ```

2. Test your change manually:
   - [ ] AI button appears on PMM dashboard panels
   - [ ] Analysis modal opens and shows a result (or a clear error)
   - [ ] Debug mode shows the prompt correctly
   - [ ] Include Data toggle works
   - [ ] No console errors in background worker or content script

3. Keep commits focused — one logical change per commit

4. Write a clear PR description:
   - What problem does this solve?
   - How did you test it?
   - Screenshots if the change affects UI

5. Open the PR against the `main` branch

PRs are reviewed within a few days. We may ask for changes before merging.

---

## Reporting bugs

Please [open an issue](https://github.com/percona/pmm-chart-ai-explainer/issues/new?template=bug_report.md) and include:

- Chrome version
- PMM / Grafana version
- Steps to reproduce
- What you expected vs what happened
- Console errors (DevTools → Console, screenshot or paste text)
- If possible, enable **Debug Mode** and paste the generated prompt

---

## Suggesting features

[Open a feature request](https://github.com/percona/pmm-chart-ai-explainer/issues/new?template=feature_request.md) describing:

- The problem you're trying to solve
- Your proposed solution
- Alternatives you considered

---

## Code style

- **Plain ES2020+ JavaScript** — no bundler, no TypeScript, no frameworks
- `'use strict'` at the top of every file
- 2-space indentation
- Single quotes for strings
- Prefer `const` / `let` over `var`
- Async/await over raw Promise chains
- Comment non-obvious logic — especially anything touching Grafana's DOM or the Chrome extension APIs
- Keep prompt strings readable — avoid minifying the text sent to OpenAI

---

Thank you for helping make PMM smarter! 🙌
