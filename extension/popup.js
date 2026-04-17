'use strict';

const apiKeyInput = document.getElementById('apiKey');
const saveBtn     = document.getElementById('saveBtn');
const statusEl    = document.getElementById('status');
const keyStatusEl   = document.getElementById('keyStatus');
const keyStatusIcon = document.getElementById('keyStatusIcon');
const keyStatusText = document.getElementById('keyStatusText');
const debugToggle       = document.getElementById('debugMode');
const includeDataToggle = document.getElementById('includeData');
const pluginEnabledToggle = document.getElementById('pluginEnabled');
const maxTokensInput = document.getElementById('maxTokens');

function updateKeyStatus(hasKey) {
  if (hasKey) {
    keyStatusEl.className = 'key-status set';
    keyStatusIcon.textContent = '✓';
    keyStatusText.textContent = 'API key saved';
  } else {
    keyStatusEl.className = 'key-status unset';
    keyStatusIcon.textContent = '✕';
    keyStatusText.textContent = 'API key not set';
  }
}

// Load saved settings on open
chrome.storage.sync.get(
  ['openaiKey', 'debugMode', 'includeData', 'pluginEnabled', 'maxTokens'],
  ({ openaiKey, debugMode, includeData, pluginEnabled, maxTokens }) => {
    if (openaiKey) {
      apiKeyInput.value = openaiKey;
      updateKeyStatus(true);
    } else {
      updateKeyStatus(false);
    }
    debugToggle.checked = !!debugMode;
    includeDataToggle.checked = !!includeData;
    // Default enabled = true when not yet set
    pluginEnabledToggle.checked = pluginEnabled !== false;
    maxTokensInput.value = maxTokens || 800;
  }
);

// Save API key
saveBtn.addEventListener('click', () => {
  const key = apiKeyInput.value.trim();

  if (!key) {
    chrome.storage.sync.remove('openaiKey', () => {
      updateKeyStatus(false);
      showStatus('API key cleared.', false);
    });
    return;
  }

  if (!key.startsWith('sk-')) {
    showStatus('Key should start with "sk-"', true);
    return;
  }

  chrome.storage.sync.set({ openaiKey: key }, () => {
    updateKeyStatus(true);
    showStatus('Saved!', false);
  });
});

apiKeyInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') saveBtn.click();
});

debugToggle.addEventListener('change', () => {
  const enabled = debugToggle.checked;
  chrome.storage.sync.set({ debugMode: enabled }, () => {
    showStatus(enabled ? 'Debug mode on' : 'Debug mode off', false);
  });
});

includeDataToggle.addEventListener('change', () => {
  const enabled = includeDataToggle.checked;
  chrome.storage.sync.set({ includeData: enabled }, () => {
    showStatus(enabled ? 'Data table: on' : 'Data table: off', false);
  });
});

pluginEnabledToggle.addEventListener('change', () => {
  const enabled = pluginEnabledToggle.checked;
  chrome.storage.sync.set({ pluginEnabled: enabled }, () => {
    showStatus(enabled ? 'Plugin enabled' : 'Plugin disabled', false);
  });
});

maxTokensInput.addEventListener('change', () => {
  const val = Math.min(16000, Math.max(200, parseInt(maxTokensInput.value) || 800));
  maxTokensInput.value = val;
  chrome.storage.sync.set({ maxTokens: val }, () => {
    showStatus(`Max tokens: ${val}`, false);
  });
});

function showStatus(msg, isError) {
  statusEl.textContent = msg;
  statusEl.className = isError ? 'status error' : 'status';
  setTimeout(() => { statusEl.textContent = ''; }, 2500);
}
