'use strict';

/**
 * ScreenView sidebar — renderer.
 * No Node access here (contextIsolation:true, nodeIntegration:false); the
 * only bridge to the outside world is window.screenview (see preload.js).
 */

// ---- DOM refs ----
const panelView = document.getElementById('panel-view');
const pillView = document.getElementById('pill-view');
const statusDot = document.getElementById('status-dot');
const pillDot = document.getElementById('pill-dot');
const pillBadge = document.getElementById('pill-badge');
const pausedBanner = document.getElementById('paused-banner');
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
let sessionState = 'active'; // 'active' | 'paused' | 'ended'
let collapsed = false;
let unreadCount = 0;
let userScrolledUp = false;
let lastSpeaker = null;
let scrollbarHideTimer = null;

// ============================= Status visuals =============================

function applyStatusVisual() {
  statusDot.classList.remove('paused', 'ended');
  pillDot.classList.remove('paused', 'ended');
  if (sessionState === 'paused') {
    statusDot.classList.add('paused');
    pillDot.classList.add('paused');
  } else if (sessionState === 'ended') {
    statusDot.classList.add('ended');
    pillDot.classList.add('ended');
  }
  pausedBanner.classList.toggle('hidden', sessionState !== 'paused');
}

function updatePauseButtonIcon() {
  const isPaused = sessionState === 'paused';
  iconPause.classList.toggle('hidden', isPaused);
  iconPlay.classList.toggle('hidden', !isPaused);
  btnPause.classList.toggle('active', isPaused);
  btnPause.title = isPaused ? 'Resume' : 'Pause';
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
// §6.5: allowlist tags by walking the parsed DOM (never regex-sanitize).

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
        child.removeAttribute('href'); // dead link — inert, per §6.7-7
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
// instead of native in-window navigation (§6.5).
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
    glyph.textContent = String.fromCodePoint(0x1f4a1); // dedicated card glyph, per §6.4/§9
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
    bubble.textContent = text; // plain text — never innerHTML (§6.5)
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
  btnSend.disabled = sessionState === 'ended' || composerInput.value.trim().length === 0;
}

function trySend() {
  if (sessionState === 'ended') return;
  const text = composerInput.value.trim();
  if (!text) return;
  renderUserMessage(text, new Date().toISOString());
  window.screenview.send('user_message', { text });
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

// ================================ Header buttons ================================

btnPause.addEventListener('click', () => {
  if (sessionState === 'ended') return;
  window.screenview.send(sessionState === 'paused' ? 'resume' : 'pause');
});

btnCollapse.addEventListener('click', () => {
  window.screenview.send('collapse');
});

pillView.addEventListener('click', () => {
  window.screenview.send('expand');
});

btnEnd.addEventListener('click', () => {
  btnEnd.disabled = true;
  window.screenview.send('end');
});

// ================================ IPC wiring ================================

window.screenview.on('sidebar-message', (msg) => {
  if (!msg || typeof msg.type !== 'string') return;
  hideTyping();
  if (msg.type === 'chat') renderChatMessage(msg);
  else if (msg.type === 'suggestion') renderSuggestionMessage(msg);
  else if (msg.type === 'system') renderSystemMessage(msg);
});

window.screenview.on('claude-status', (data) => {
  if (!data) return;
  if (data.status === 'thinking') showTyping();
  else hideTyping();
});

window.screenview.on('paused-state', (data) => {
  if (!data) return;
  sessionState = data.paused ? 'paused' : 'active';
  applyStatusVisual();
  updatePauseButtonIcon();
});

window.screenview.on('ended', () => {
  sessionState = 'ended';
  applyStatusVisual();
  updatePauseButtonIcon();
  composerInput.disabled = true;
  composerInput.placeholder = 'Session ended';
  updateSendEnabled();
});

window.screenview.on('collapsed-state', (data) => {
  collapsed = !!(data && data.collapsed);
  panelView.classList.toggle('hidden', collapsed);
  pillView.classList.toggle('hidden', !collapsed);
  if (!collapsed) {
    unreadCount = 0;
    updatePillBadge();
    // Heights were 0 while hidden; re-pin to the newest message.
    messageList.scrollTop = messageList.scrollHeight;
    userScrolledUp = false;
    newChip.classList.add('hidden');
  }
});

window.screenview.on('init-state', (data) => {
  if (!data) return;
  sessionState = data.paused ? 'paused' : 'active';
  applyStatusVisual();
  updatePauseButtonIcon();
  collapsed = !!data.collapsed;
  panelView.classList.toggle('hidden', collapsed);
  pillView.classList.toggle('hidden', !collapsed);
});

// ================================ Init ================================

applyStatusVisual();
updatePauseButtonIcon();
autosizeComposer();
updateCharCounter();
updateSendEnabled();
window.screenview.send('renderer-ready');
