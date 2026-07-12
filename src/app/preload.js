'use strict';

/**
 * Preload — the ONLY bridge between the isolated renderer and Node/Electron.
 * contextIsolation:true / nodeIntegration:false in main.js means renderer.js
 * has zero direct Node access; everything it needs is exposed here through
 * `window.screenview`, per §6.1.
 */

const { contextBridge, ipcRenderer } = require('electron');
const { marked, Renderer } = require('marked');

// ---------------------------------------------------------------------------
// Markdown rendering (§6.5). HTML is disabled: any raw HTML token in the
// source markdown is escaped to plain text instead of being parsed. This is
// layer 1 of the sanitizer; layer 2 is the DOM allowlist walk in renderer.js.
// ---------------------------------------------------------------------------
function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const renderer = new Renderer();
renderer.html = (tok) => escapeHtml(tok && tok.text != null ? tok.text : '');

marked.setOptions({
  renderer,
  gfm: true,
  breaks: false,
});

function renderMarkdown(text) {
  try {
    return marked.parse(String(text == null ? '' : text));
  } catch (e) {
    return escapeHtml(String(text == null ? '' : text));
  }
}

// ---------------------------------------------------------------------------
// Typed bridge: window.screenview.on(event, cb) / .send(action, payload)
// ---------------------------------------------------------------------------
const ALLOWED_EVENTS = new Set([
  'sidebar-message',
  'claude-status',
  'paused-state',
  'collapsed-state',
  'ended',
  'init-state',
]);

contextBridge.exposeInMainWorld('screenview', {
  on(event, cb) {
    if (!ALLOWED_EVENTS.has(event) || typeof cb !== 'function') return () => {};
    const channel = 'sv:' + event;
    const handler = (_evt, payload) => cb(payload);
    ipcRenderer.on(channel, handler);
    return () => ipcRenderer.removeListener(channel, handler);
  },
  send(action, payload) {
    ipcRenderer.send('sv:action', { action, payload: payload || {} });
  },
  renderMarkdown,
});
