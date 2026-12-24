'use strict';

/**
 * ScreenView panel, renderer side.
 * No Node access here (contextIsolation:true, nodeIntegration:false); the
 * only bridge to the outside world is window.screenview (see preload.js).
 */

// ---- DOM refs ----
const panelView = document.getElementById('panel-view');
const pillView = document.getElementById('pill-view');
const statusDot = document.getElementById('status-dot');
const pillDot = document.getElementById('pill-dot');
const pillBadge = document.getElementById('pill-badge');
const banner = document.getElementById('banner');
const quick = document.getElementById('quick');
const btnSuggest = document.getElementById('btn-suggest');
const suggestSlash = document.getElementById('suggest-slash');
const messageList = document.getElementById('message-list');
const messagesInner = document.getElementById('messages-inner');
const typingRow = document.getElementById('typing-row');
const newChip = document.getElementById('new-chip');
const composerInput = document.getElementById('composer-input');
const charCounter = document.getElementById('char-counter');
const btnSend = document.getElementById('btn-send');
const btnPause = document.getElementById('btn-pause');
const iconPause = document.getElementById('icon-pause');
const iconPlay = document.getElementById('icon-play');
const btnCollapse = document.getElementById('btn-collapse');
const btnEnd = document.getElementById('btn-end');

// ---- local UI state ----
let paused = false;
let ended = false;
let connected = true;
let collapsed = false;
let unreadCount = 0;
let userScrolledUp = false;
let lastSpeaker = null;
let scrollbarHideTimer = null;

// ============================= Status visuals =============================

function applyStatus() {
  const state = ended ? 'ended' : !connected ? 'offline' : paused ? 'paused' : '';
  for (const dot of [statusDot, pillDot]) dot.className = 'status-dot ' + state;
  banner.textContent = !connected && !ended
    ? 'Claude is not listening. Type /screenview-on in Claude Code to continue.'
    : paused ? "Paused. Claude can't see your screen." : '';
  banner.classList.toggle('hidden', !banner.textContent || ended);

  iconPause.classList.toggle('hidden', paused);
  iconPlay.classList.toggle('hidden', !paused);
  btnPause.classList.toggle('active', paused);
  btnPause.title = paused ? 'Resume' : 'Pause: Claude stops seeing the screen';
}

function applySuggestions(on) {
  btnSuggest.setAttribute('aria-pressed', String(on));
  suggestSlash.classList.toggle('hidden', on);
  btnSuggest.title = on ? 'Suggestions on. Click so Claude only answers when asked' : 'Suggestions off. Click to turn them on';
  btnSuggest.setAttribute('aria-label', btnSuggest.title);
}

function updatePillBadge() {
  if (unreadCount > 0) {
    pillBadge.textContent = unreadCount > 99 ? '99+' : String(unreadCount);
    pillBadge.classList.remove('hidden');
  } else {
    pillBadge.classList.add('hidden');
  }
}

// ============================= Scroll handling =============================

function isNearBottom() {
  const threshold = 24;
  return messageList.scrollHeight - messageList.scrollTop - messageList.clientHeight < threshold;
}

function scrollToBottom() {
  messageList.scrollTop = messageList.scrollHeight;
  newChip.classList.add('hidden');
  unreadCount = 0;
  updatePillBadge();
}

messageList.addEventListener('scroll', () => {
  userScrolledUp = !isNearBottom();
  if (!userScrolledUp) {
    // Reaching the bottom by any means counts as "read": hide the chip AND
    // clear the unread count, so a manual scroll-down doesn't leave a stale
    // count that later pollutes the collapsed pill's badge.
    newChip.classList.add('hidden');
    unreadCount = 0;
    updatePillBadge();
  }
  messageList.classList.add('scrolling');
  clearTimeout(scrollbarHideTimer);
  scrollbarHideTimer = setTimeout(() => messageList.classList.remove('scrolling'), 700);
});

newChip.addEventListener('click', scrollToBottom);

// ================================ Sanitizer =================================
// Allowlist tags by walking the parsed DOM (never regex-sanitize).

const ALLOWED_TAGS = new Set(['P', 'STRONG', 'EM', 'CODE', 'PRE', 'UL', 'OL', 'LI', 'A', 'BR', 'BLOCKQUOTE']);
const HEADING_TAGS = new Set(['H1', 'H2', 'H3', 'H4', 'H5', 'H6']);
const DROP_ENTIRELY_TAGS = new Set(['SCRIPT', 'STYLE', 'IFRAME', 'IMG', 'OBJECT', 'EMBED', 'svg', 'SVG']);

function sanitizeContainer(containerNode) {
  const children = Array.from(containerNode.childNodes);
  for (const child of children) {
    if (child.nodeType === Node.TEXT_NODE) continue;
    if (child.nodeType !== Node.ELEMENT_NODE) {
      containerNode.removeChild(child);
      continue;
    }
    const tag = child.tagName;

    if (DROP_ENTIRELY_TAGS.has(tag)) {
      containerNode.removeChild(child);
      continue;
    }

    if (HEADING_TAGS.has(tag)) {
      // "h1-h4 (render as bold text, not huge)" — unwrap into <strong>
      sanitizeContainer(child);
      const strong = document.createElement('strong');
      while (child.firstChild) strong.appendChild(child.firstChild);
      containerNode.replaceChild(strong, child);
      continue;
    }

    if (!ALLOWED_TAGS.has(tag)) {
      // Unknown/disallowed tag: unwrap, keep sanitized children as text.
      sanitizeContainer(child);
      while (child.firstChild) containerNode.insertBefore(child.firstChild, child);
      containerNode.removeChild(child);
      continue;
    }

    // Allowed tag: strip every attribute except href on <a>.
    Array.from(child.attributes).forEach((attr) => {
      if (tag === 'A' && attr.name === 'href') return;
      child.removeAttribute(attr.name);
    });

    if (tag === 'A') {
      const href = child.getAttribute('href') || '';
      if (!/^https:\/\//i.test(href)) {
        child.removeAttribute('href'); // dead link — inert
      } else {
        child.setAttribute('target', '_blank');
        child.setAttribute('rel', 'noopener noreferrer');
      }
    }

    sanitizeContainer(child);
  }
}

function renderMarkdownToFragment(text) {
  const html = window.screenview.renderMarkdown(text || '');
  const tpl = document.createElement('template');
  tpl.innerHTML = html;
  sanitizeContainer(tpl.content);
  return tpl.content;
}

// Route sanitized <a href="https://..."> clicks through the main process
// instead of native in-window navigation.
messagesInner.addEventListener('click', (e) => {
  const a = e.target.closest ? e.target.closest('a[href]') : null;
  if (!a) return;
  e.preventDefault();
  const href = a.getAttribute('href');
  if (href && /^https:\/\//i.test(href)) {
    window.screenview.send('open-external', { url: href });
  }
});

// ============================== Message rendering ==============================

function formatTimestamp(ts) {
  try {
    const d = new Date(ts);
    let h = d.getHours();
    const m = String(d.getMinutes()).padStart(2, '0');
    const ampm = h >= 12 ? 'PM' : 'AM';
    h = h % 12;
    if (h === 0) h = 12;
    return h + ':' + m + ' ' + ampm;
  } catch (e) {
    return '';
  }
}

function appendRow(kind, buildBubble, ts, speakerKey) {
  const wasStuck = isNearBottom() && !userScrolledUp;

  const row = document.createElement('div');
  row.className = 'msg-row msg-row-' + kind;
  if (lastSpeaker !== null && lastSpeaker !== speakerKey) {
    row.classList.add('speaker-change');
  }
  lastSpeaker = speakerKey;

  const wrap = document.createElement('div');
  wrap.className = 'msg-timestamp-wrap';
  wrap.appendChild(buildBubble());
  if (ts && kind !== 'system') {
    const tsEl = document.createElement('div');
    tsEl.className = 'msg-timestamp';
    tsEl.textContent = formatTimestamp(ts);
    wrap.appendChild(tsEl);
  }
  row.appendChild(wrap);
  messagesInner.appendChild(row);

  if (collapsed) {
    // Panel is display:none (heights are 0), so scroll math is meaningless.
    // Count the message as unread on the pill and keep the list pinned so
    // the newest message is visible when the panel is restored.
    unreadCount++;
    updatePillBadge();
    messageList.scrollTop = messageList.scrollHeight;
  } else if (wasStuck) {
    scrollToBottom();
  } else {
    unreadCount++;
    newChip.classList.remove('hidden');
  }
}

function renderChatMessage(msg) {
  appendRow('claude', () => {
    const bubble = document.createElement('div');
    bubble.className = 'bubble bubble-claude';
    bubble.appendChild(renderMarkdownToFragment(msg.text));
    return bubble;
  }, msg.ts, 'claude');
}

function renderSuggestionMessage(msg) {
  appendRow('suggestion', () => {
    const bubble = document.createElement('div');
    bubble.className = 'bubble bubble-suggestion';
    const glyph = document.createElement('span');
    glyph.className = 'suggestion-glyph';
    glyph.textContent = String.fromCodePoint(0x1f4a1); // dedicated card glyph
    const textWrap = document.createElement('div');
    textWrap.className = 'suggestion-text';
    textWrap.appendChild(renderMarkdownToFragment(msg.text));
    bubble.appendChild(glyph);
    bubble.appendChild(textWrap);
    return bubble;
  }, msg.ts, 'suggestion');
}

function renderSystemMessage(msg) {
  appendRow('system', () => {
    const bubble = document.createElement('div');
    bubble.className = 'bubble bubble-system';
    bubble.textContent = msg.text || '';
    return bubble;
  }, msg.ts, 'system');
}

function renderUserMessage(text, ts) {
  appendRow('user', () => {
    const bubble = document.createElement('div');
    bubble.className = 'bubble bubble-user';
    bubble.textContent = text; // plain text — never innerHTML
    return bubble;
  }, ts, 'user');
}

// ================================ Typing indicator ================================

function showTyping() {
  const wasStuck = isNearBottom() && !userScrolledUp;
  typingRow.classList.remove('hidden');
  if (wasStuck) messageList.scrollTop = messageList.scrollHeight;
}

function hideTyping() {
  typingRow.classList.add('hidden');
}

// ================================ Composer ================================

function autosizeComposer() {
  const cs = window.getComputedStyle(composerInput);
  let lineHeight = parseFloat(cs.lineHeight);
  if (!lineHeight || isNaN(lineHeight)) lineHeight = 19;
  const paddingTop = parseFloat(cs.paddingTop) || 8;
  const paddingBottom = parseFloat(cs.paddingBottom) || 8;
  const minHeight = Math.round(lineHeight + paddingTop + paddingBottom);
  const maxHeight = Math.round(lineHeight * 4 + paddingTop + paddingBottom);
  composerInput.style.height = 'auto';
  const target = Math.min(Math.max(composerInput.scrollHeight, minHeight), maxHeight);
  composerInput.style.height = target + 'px';
  composerInput.style.overflowY = composerInput.scrollHeight > maxHeight ? 'auto' : 'hidden';
}

function updateCharCounter() {
  const len = composerInput.value.length;
  if (len > 1800) {
    charCounter.textContent = len + ' / 2000';
    charCounter.classList.remove('hidden');
    charCounter.classList.toggle('warn', len >= 1950);
  } else {
    charCounter.classList.add('hidden');
  }
}

function updateSendEnabled() {
  btnSend.disabled = ended || composerInput.value.trim().length === 0;
}

function ask(text) {
  if (ended) return;
  renderUserMessage(text, Date.now());
  window.screenview.send('user_message', { text });
}

function trySend() {
  const text = composerInput.value.trim();
  if (!text) return;
  ask(text);
  composerInput.value = '';
  autosizeComposer();
  updateCharCounter();
  updateSendEnabled();
  composerInput.focus();
}

composerInput.addEventListener('input', () => {
  autosizeComposer();
  updateCharCounter();
  updateSendEnabled();
});

composerInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    trySend();
  }
});

btnSend.addEventListener('click', trySend);

for (const b of quick.querySelectorAll('[data-ask]')) {
  b.addEventListener('click', () => ask(b.dataset.ask));
}

// ================================ Header buttons ================================

btnPause.addEventListener('click', () => { if (!ended) window.screenview.send('pause', { on: !paused }); });
btnSuggest.addEventListener('click', () => {
  window.screenview.send('suggestions', { on: btnSuggest.getAttribute('aria-pressed') !== 'true' });
});
btnCollapse.addEventListener('click', () => window.screenview.send('collapse'));
pillView.addEventListener('click', () => window.screenview.send('expand'));
btnEnd.addEventListener('click', () => {
  btnEnd.disabled = true;
  window.screenview.send('end');
});

// ================================ IPC wiring ================================

window.screenview.on('message', (msg) => {
  if (msg.type === 'chat') renderChatMessage(msg);
  else if (msg.type === 'suggestion') renderSuggestionMessage(msg);
  else if (msg.type === 'system') renderSystemMessage(msg);
  else if (msg.type === 'user') renderUserMessage(msg.text, msg.ts);
});

window.screenview.on('thinking', ({ on }) => { if (on) showTyping(); else hideTyping(); });
window.screenview.on('link', (data) => { connected = data.connected; applyStatus(); });
window.screenview.on('paused-state', (data) => { paused = data.paused; applyStatus(); });
window.screenview.on('suggest-state', ({ on }) => applySuggestions(on));
window.screenview.on('init-state', ({ suggestions }) => applySuggestions(suggestions));

window.screenview.on('ended', () => {
  ended = true;
  applyStatus();
  hideTyping();
  composerInput.disabled = true;
  composerInput.placeholder = 'Session ended';
  updateSendEnabled();
});

window.screenview.on('collapsed-state', (data) => {
  collapsed = data.collapsed;
  panelView.classList.toggle('hidden', collapsed);
  pillView.classList.toggle('hidden', !collapsed);
  if (!collapsed) {
    // Heights were 0 while hidden; re-pin to the newest message.
    scrollToBottom();
    userScrolledUp = false;
  }
});

// ================================ Init ================================

applyStatus();
applySuggestions(true);
autosizeComposer();
updateCharCounter();
updateSendEnabled();
window.screenview.send('renderer-ready');
