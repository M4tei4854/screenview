'use strict';

/**
 * ScreenView sidebar app — main process.
 * See ../../BLUEPRINT.md §5 (IPC contracts) and §6 (component spec A).
 */

const { app, BrowserWindow, screen, desktopCapturer, ipcMain, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');

const APP_VERSION = require('./package.json').version;

const isDemo = process.argv.includes('--demo');

// ---------------------------------------------------------------------------
// Paths (§5). SCREENVIEW_ROOT env var overrides the root for QA; otherwise
// the root is resolved from the user profile, never from the app's own dir.
// ---------------------------------------------------------------------------
function resolveRoot() {
  const override = process.env.SCREENVIEW_ROOT;
  if (override && override.trim()) return override.trim();
  return path.join(os.homedir(), '.claude', 'screenview');
}

const ROOT = resolveRoot();
const SESSION_DIR = path.join(ROOT, 'session');
const FRAMES_DIR = path.join(SESSION_DIR, 'frames');
const STATE_PATH = path.join(SESSION_DIR, 'state.json');
const TO_CLAUDE_PATH = path.join(SESSION_DIR, 'to_claude.jsonl');
const TO_SIDEBAR_PATH = path.join(SESSION_DIR, 'to_sidebar.jsonl');
const CLAUDE_STATUS_PATH = path.join(SESSION_DIR, 'claude_status.json');
const LATEST_PNG_PATH = path.join(FRAMES_DIR, 'latest.png');
const META_JSON_PATH = path.join(FRAMES_DIR, 'meta.json');
const APP_LOG_PATH = path.join(SESSION_DIR, 'app.log');

function ensureDirs() {
  fs.mkdirSync(FRAMES_DIR, { recursive: true });
}

function nowIso() {
  return new Date().toISOString();
}

function atomicWriteFile(filePath, data) {
  const tmp = filePath + '.tmp-' + process.pid + '-' + Math.random().toString(36).slice(2);
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, filePath);
}

function log(msg) {
  try {
    const line = '[' + nowIso() + '] ' + msg + '\n';
    // Cap app.log at ~1MB (polish checklist §14): truncate to last ~half when exceeded.
    let existingSize = 0;
    try { existingSize = fs.statSync(APP_LOG_PATH).size; } catch (e) { existingSize = 0; }
    if (existingSize > 1024 * 1024) {
      try {
        const buf = fs.readFileSync(APP_LOG_PATH);
        const half = buf.subarray(Math.floor(buf.length / 2));
        fs.writeFileSync(APP_LOG_PATH, half);
      } catch (e) { /* ignore */ }
    }
    fs.appendFileSync(APP_LOG_PATH, line);
  } catch (e) {
    // logging must never crash the app
  }
}

function appendJsonlLine(filePath, obj) {
  try {
    fs.appendFileSync(filePath, JSON.stringify(obj) + '\n', { encoding: 'utf8' });
  } catch (e) {
    log('append failed for ' + filePath + ': ' + (e && e.stack || e));
  }
}

// ---------------------------------------------------------------------------
// App state (state.json — written ONLY by the app, §5.1)
// ---------------------------------------------------------------------------
const appState = {
  active: false,
  paused: false,
  pid: process.pid,
  startedAt: null,
  appVersion: APP_VERSION,
};

function writeState() {
  atomicWriteFile(STATE_PATH, JSON.stringify(appState));
}

// ---------------------------------------------------------------------------
// Window management (§6.1)
// ---------------------------------------------------------------------------
const PANEL_SIZE = { width: 380, height: 560 };
const PILL_SIZE = { width: 180, height: 40 };
const MARGIN = 16;

let mainWindow = null;
let isCollapsed = false;
let paused = false;

// Position management. Windows fires display-metrics-changed with transiently
// bogus workArea values while the taskbar hides/shows for fullscreen apps
// (observed on this machine: workArea briefly 2538x1080 on a 2560x1440
// display, stranding the window mid-screen). So: (a) debounce the event and
// recompute only after the metrics settle, (b) a slow self-heal timer
// re-anchors if we're off-target — unless the user deliberately dragged the
// window somewhere else (then their position wins).
let lastAppliedBounds = null;
let userMoved = false;
let metricsDebounceTimer = null;

function computeBounds(size) {
  const display = screen.getPrimaryDisplay();
  const wa = display.workArea;
  const x = Math.round(wa.x + wa.width - size.width - MARGIN);
  const y = Math.round(wa.y + wa.height - size.height - MARGIN);
  return { x, y, width: size.width, height: size.height };
}

function applyBounds(bounds) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  lastAppliedBounds = bounds;
  try { mainWindow.setBounds(bounds); } catch (e) { /* ignore */ }
}

function boundsDiffer(a, b, tolerance) {
  if (!a || !b) return true;
  return Math.abs(a.x - b.x) > tolerance || Math.abs(a.y - b.y) > tolerance ||
    Math.abs(a.width - b.width) > tolerance || Math.abs(a.height - b.height) > tolerance;
}

function reanchor() {
  const target = computeBounds(isCollapsed ? PILL_SIZE : PANEL_SIZE);
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (boundsDiffer(mainWindow.getBounds(), target, 2)) applyBounds(target);
}

function animateOpacity(win, from, to, duration, onDone) {
  if (!win || win.isDestroyed()) { if (onDone) onDone(); return; }
  const steps = Math.max(1, Math.round(duration / 16));
  let i = 0;
  try { win.setOpacity(from); } catch (e) { /* ignore */ }
  const timer = setInterval(() => {
    i++;
    const t = Math.min(1, i / steps);
    const val = from + (to - from) * t;
    try {
      if (!win.isDestroyed()) win.setOpacity(Math.min(1, Math.max(0, val)));
    } catch (e) { /* ignore */ }
    if (t >= 1) {
      clearInterval(timer);
      if (onDone) onDone();
    }
  }, 16);
}

let animatingBounds = false;

function animateBounds(win, target, duration) {
  if (!win || win.isDestroyed()) return;
  const start = win.getBounds();
  const steps = Math.max(1, Math.round(duration / 16));
  let i = 0;
  animatingBounds = true;
  const timer = setInterval(() => {
    i++;
    const t = Math.min(1, i / steps);
    const bounds = {
      x: Math.round(start.x + (target.x - start.x) * t),
      y: Math.round(start.y + (target.y - start.y) * t),
      width: Math.round(start.width + (target.width - start.width) * t),
      height: Math.round(start.height + (target.height - start.height) * t),
    };
    lastAppliedBounds = bounds;
    try {
      if (!win.isDestroyed()) win.setBounds(bounds);
    } catch (e) { /* ignore */ }
    if (t >= 1) {
      clearInterval(timer);
      // let trailing async 'moved' events drain before re-arming the detector
      setTimeout(() => { animatingBounds = false; }, 100);
    }
  }, 16);
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: PANEL_SIZE.width,
    height: PANEL_SIZE.height,
    frame: false,
    transparent: true,
    hasShadow: false,
    resizable: false,
    movable: true,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    show: false,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
    },
  });

  mainWindow.setMenu(null);
  mainWindow.setAlwaysOnTop(true, 'screen-saver');
  mainWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  // Content protection hides the sidebar from ALL screen captures (its own
  // frames AND any external screenshot). SCREENVIEW_ALLOW_CAPTURE=1 is a
  // QA-only escape hatch so the UI can be screenshot-inspected during dev.
  if (process.env.SCREENVIEW_ALLOW_CAPTURE === '1') {
    log('content protection DISABLED via SCREENVIEW_ALLOW_CAPTURE=1 (QA mode)');
  } else {
    try { mainWindow.setContentProtection(true); } catch (e) { log('setContentProtection failed: ' + e); }
  }

  applyBounds(computeBounds(PANEL_SIZE));

  mainWindow.once('ready-to-show', () => {
    mainWindow.setOpacity(0);
    mainWindow.show();
    animateOpacity(mainWindow, 0, 1, 200, null);
  });

  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));

  // Never let renderer-initiated navigation or new windows escape the app.
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', (e) => e.preventDefault());

  // Distinguish a user header-drag from Windows shoving the window around
  // (observed: the shell repositions always-on-top windows when the taskbar
  // hides/shows for fullscreen apps). During a genuine drag the cursor rides
  // inside the header band of the window; during an OS shove it does not.
  // User drags win permanently (self-heal backs off); OS shoves get
  // re-anchored by the self-heal timer.
  mainWindow.on('move', () => {
    if (!mainWindow || mainWindow.isDestroyed() || animatingBounds) return;
    const b = mainWindow.getBounds();
    if (!boundsDiffer(b, lastAppliedBounds, 8)) return;
    let pt;
    try { pt = screen.getCursorScreenPoint(); } catch (e) { return; }
    const inHeaderBand = pt.x >= b.x && pt.x <= b.x + b.width &&
      pt.y >= b.y && pt.y <= b.y + Math.min(48, b.height);
    if (inHeaderBand) userMoved = true;
  });

  mainWindow.on('closed', () => { mainWindow = null; });
}

function sendToRenderer(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('sv:' + channel, payload);
  }
}

function pushLocalSystemMessage(text) {
  sendToRenderer('sidebar-message', { type: 'system', text, ts: nowIso() });
}

function setCollapsed(val) {
  if (isCollapsed === val) return;
  isCollapsed = val;
  let target;
  if (userMoved && mainWindow && !mainWindow.isDestroyed()) {
    // Keep the user's chosen corner: anchor the pill to the panel's
    // bottom-right corner (and vice versa) instead of snapping home.
    const cur = mainWindow.getBounds();
    const size = val ? PILL_SIZE : PANEL_SIZE;
    target = {
      x: cur.x + cur.width - size.width,
      y: cur.y + cur.height - size.height,
      width: size.width,
      height: size.height,
    };
  } else {
    target = computeBounds(val ? PILL_SIZE : PANEL_SIZE);
  }
  animateBounds(mainWindow, target, 150);
  sendToRenderer('collapsed-state', { collapsed: val });
}

// ---------------------------------------------------------------------------
// Capture engine (§6.2)
// ---------------------------------------------------------------------------
const CAPTURE_INTERVAL_MS = 2000;
const THUMB_W = 1568;
const THUMB_H = 882;
const GRID_W = 64;
const GRID_H = 36;
const HEARTBEAT_MS = 30000;
const CHANGE_BYTE_THRESHOLD = 12;
const CHANGE_PCT_MIN = 3;

let lastFrameGray = null;
let lastSavedAt = 0;
let frameSeq = 0;
let captureTimer = null;
let captureInFlight = false;
let captureFailing = false; // edge-trigger the "capture failed" notice

function downscaleGrayscale(image, w, h) {
  const small = image.resize({ width: w, height: h, quality: 'good' });
  const buf = small.toBitmap(); // raw pixel buffer, 4 bytes/px; channel order doesn't matter for averaging
  const out = new Uint8Array(w * h);
  for (let i = 0, p = 0; i < out.length && p + 2 < buf.length; i++, p += 4) {
    out[i] = (buf[p] + buf[p + 1] + buf[p + 2]) / 3;
  }
  return out;
}

// The content-protected sidebar is excluded from captures, and DWM's
// reconstruction of "what is behind it" flickers between black and real
// content whenever the sidebar repaints (its status dot pulses constantly).
// Without masking, that flicker reads as ~6% screen change every tick and
// defeats the change-detection gating. So: overwrite the grid cells covered
// by our own window with the previous frame's values — our own rectangle
// never counts as screen change.
function maskOwnWindowRegion(grid, prevGrid) {
  if (!prevGrid || !mainWindow || mainWindow.isDestroyed()) return;
  try {
    const db = screen.getPrimaryDisplay().bounds;
    const wb = mainWindow.getBounds();
    const pad = 1; // one extra cell around for AA/shadow bleed
    const x0 = Math.max(0, Math.floor((wb.x - db.x) / db.width * GRID_W) - pad);
    const x1 = Math.min(GRID_W - 1, Math.ceil((wb.x + wb.width - db.x) / db.width * GRID_W) + pad);
    const y0 = Math.max(0, Math.floor((wb.y - db.y) / db.height * GRID_H) - pad);
    const y1 = Math.min(GRID_H - 1, Math.ceil((wb.y + wb.height - db.y) / db.height * GRID_H) + pad);
    for (let gy = y0; gy <= y1; gy++) {
      for (let gx = x0; gx <= x1; gx++) {
        grid[gy * GRID_W + gx] = prevGrid[gy * GRID_W + gx];
      }
    }
  } catch (e) { /* never let masking break capture */ }
}

async function captureTick(force) {
  if (isDemo) return null; // §6.6: demo mode must not capture the screen
  if (paused && !force) return null;
  if (captureInFlight && !force) return null;
  captureInFlight = true;
  try {
    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: { width: THUMB_W, height: THUMB_H },
    });
    if (!sources || sources.length === 0) {
      throw new Error('no screen sources returned (locked session / driver issue?)');
    }
    const primaryDisplay = screen.getPrimaryDisplay();
    let source = sources.find((s) => String(s.display_id) === String(primaryDisplay.id));
    if (!source) source = sources[0];

    const thumb = source.thumbnail;
    if (!thumb || thumb.isEmpty()) {
      // e.g. secure desktop / locked screen: not a hard error, just nothing to save this tick.
      return null;
    }

    const size = thumb.getSize();
    const grayscale = downscaleGrayscale(thumb, GRID_W, GRID_H);
    maskOwnWindowRegion(grayscale, lastFrameGray);

    let changedPct = 100;
    if (lastFrameGray) {
      let diffCount = 0;
      for (let i = 0; i < grayscale.length; i++) {
        if (Math.abs(grayscale[i] - lastFrameGray[i]) > CHANGE_BYTE_THRESHOLD) diffCount++;
      }
      changedPct = (diffCount / grayscale.length) * 100;
    }
    lastFrameGray = grayscale;

    const now = Date.now();
    const isHeartbeat = lastSavedAt !== 0 && (now - lastSavedAt) >= HEARTBEAT_MS;
    const isFirstEver = lastSavedAt === 0;
    const shouldSave = force || isFirstEver || isHeartbeat || changedPct >= CHANGE_PCT_MIN;

    if (shouldSave) {
      frameSeq += 1;
      lastSavedAt = now;
      const png = thumb.toPNG();
      const tmpPath = LATEST_PNG_PATH + '.tmp';
      fs.writeFileSync(tmpPath, png);
      fs.renameSync(tmpPath, LATEST_PNG_PATH);
      const meta = {
        seq: frameSeq,
        ts: nowIso(),
        width: size.width,
        height: size.height,
        changedPct: Math.round(changedPct * 10) / 10,
      };
      atomicWriteFile(META_JSON_PATH, JSON.stringify(meta));
    }
    captureFailing = false;
    return { changedPct, saved: shouldSave, seq: frameSeq };
  } catch (err) {
    log('capture error: ' + (err && err.stack || err));
    if (!captureFailing) {
      captureFailing = true; // notify once per failure streak, not every 2s tick
      pushLocalSystemMessage('capture failed — see log');
    }
    return null;
  } finally {
    captureInFlight = false;
  }
}

// ---------------------------------------------------------------------------
// File IPC — tail to_sidebar.jsonl + claude_status.json (§6.3)
// ---------------------------------------------------------------------------
let toSidebarOffset = 0;
let toSidebarBuffer = '';
let lastStatusMtimeMs = 0;
let pollTimer = null;

function initTailCursors() {
  try {
    toSidebarOffset = fs.existsSync(TO_SIDEBAR_PATH) ? fs.statSync(TO_SIDEBAR_PATH).size : 0;
  } catch (e) { toSidebarOffset = 0; }
  toSidebarBuffer = '';
  try {
    lastStatusMtimeMs = fs.existsSync(CLAUDE_STATUS_PATH) ? fs.statSync(CLAUDE_STATUS_PATH).mtimeMs : 0;
  } catch (e) { lastStatusMtimeMs = 0; }
}

function pollToSidebar() {
  try {
    if (!fs.existsSync(TO_SIDEBAR_PATH)) return;
    const stat = fs.statSync(TO_SIDEBAR_PATH);
    if (stat.size < toSidebarOffset) {
      // file was recreated/truncated (fresh session) — start over
      toSidebarOffset = 0;
      toSidebarBuffer = '';
    }
    if (stat.size > toSidebarOffset) {
      const len = stat.size - toSidebarOffset;
      const fd = fs.openSync(TO_SIDEBAR_PATH, 'r');
      const buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, toSidebarOffset);
      fs.closeSync(fd);
      toSidebarOffset = stat.size;
      toSidebarBuffer += buf.toString('utf8');
      const lines = toSidebarBuffer.split('\n');
      toSidebarBuffer = lines.pop() || ''; // keep trailing partial line buffered
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          const msg = JSON.parse(trimmed);
          sendToRenderer('sidebar-message', msg);
        } catch (e) {
          log('malformed to_sidebar.jsonl line skipped: ' + trimmed);
        }
      }
    }
  } catch (e) {
    log('pollToSidebar error: ' + (e && e.stack || e));
  }
}

function pollClaudeStatus() {
  try {
    if (!fs.existsSync(CLAUDE_STATUS_PATH)) return;
    const stat = fs.statSync(CLAUDE_STATUS_PATH);
    if (stat.mtimeMs === lastStatusMtimeMs) return;
    lastStatusMtimeMs = stat.mtimeMs;
    const raw = fs.readFileSync(CLAUDE_STATUS_PATH, 'utf8');
    if (!raw.trim()) return;
    const data = JSON.parse(raw);
    sendToRenderer('claude-status', data);
  } catch (e) {
    // tolerate partial writes mid-read; will catch up on next poll
  }
}

// ---------------------------------------------------------------------------
// Renderer -> main actions
// ---------------------------------------------------------------------------
async function handleUserMessage(text) {
  if (typeof text !== 'string') return;
  const trimmed = text.slice(0, 2000).trim();
  if (!trimmed) return;
  // §5.2: force-capture a fresh frame before appending — but §6.2's
  // "while paused: no captures at all" wins while paused (privacy: the user
  // paused precisely because something sensitive is on screen). The message
  // then carries the seq of the last frame saved before the pause (§6.4:
  // "messages still deliver; Claude just has no fresh frames").
  if (!paused) {
    await captureTick(true);
  }
  appendJsonlLine(TO_CLAUDE_PATH, {
    type: 'user_message',
    text: trimmed,
    frameSeq: frameSeq,
    ts: nowIso(),
  });
}

function setPaused(val) {
  const changed = paused !== val;
  paused = val;
  appState.paused = paused;
  writeState();
  if (changed) {
    appendJsonlLine(TO_CLAUDE_PATH, { type: 'control', action: val ? 'pause' : 'resume', ts: nowIso() });
  }
  sendToRenderer('paused-state', { paused });
}

let ending = false;
function handleEnd() {
  if (ending) return;
  ending = true;
  appendJsonlLine(TO_CLAUDE_PATH, { type: 'control', action: 'end', ts: nowIso() });
  appState.active = false;
  writeState();
  sendToRenderer('ended', {});
  if (captureTimer) { clearInterval(captureTimer); captureTimer = null; }
  if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
  animateOpacity(mainWindow, 1, 0, 200, null);
  setTimeout(() => { app.quit(); }, 400);
}

ipcMain.on('sv:action', (_event, msg) => {
  if (!msg || typeof msg.action !== 'string') return;
  const { action, payload } = msg;
  switch (action) {
    case 'user_message':
      handleUserMessage(payload && payload.text);
      break;
    case 'pause':
      setPaused(true);
      break;
    case 'resume':
      setPaused(false);
      break;
    case 'end':
      handleEnd();
      break;
    case 'collapse':
      setCollapsed(true);
      break;
    case 'expand':
      setCollapsed(false);
      break;
    case 'open-external':
      if (payload && typeof payload.url === 'string' && /^https:\/\//i.test(payload.url)) {
        shell.openExternal(payload.url);
      }
      break;
    case 'renderer-ready':
      sendToRenderer('init-state', { paused, collapsed: isCollapsed, demo: isDemo });
      break;
    default:
      break;
  }
});

// ---------------------------------------------------------------------------
// Demo mode (§6.6)
// ---------------------------------------------------------------------------
function appendToSidebarFile(obj) {
  appendJsonlLine(TO_SIDEBAR_PATH, obj);
}

function buildLongDemoMarkdown() {
  return [
    'Here is a longer message to check wrapping, lists, and code blocks:',
    '',
    '- First item in a list',
    '- Second item with `inline code`',
    '- Third item that is intentionally a bit longer so we can see how the bubble wraps this text across multiple lines',
    '',
    '```js',
    'function hello(name) {',
    '  return `Hello, ${name}!`;',
    '}',
    '```',
    '',
    'Let me know if you want more detail on any of this.',
  ].join('\n');
}

function scheduleDemoFeed() {
  const messages = [
    { type: 'chat', text: "Hi, I can see your screen now. Ask me anything about what's on it, or pause anytime with the button up top." },
    { type: 'suggestion', text: 'The date on your poster is in two different formats — top says **"Aug 3"** and footer says **"03/08"**. Pick one for consistency.' },
    { type: 'chat', text: buildLongDemoMarkdown() },
    { type: 'system', text: 'Session ended.' },
  ];
  let i = 0;
  function pushNext() {
    if (i >= messages.length) return;
    appendToSidebarFile(Object.assign({}, messages[i], { ts: nowIso() }));
    i++;
    if (i < messages.length) setTimeout(pushNext, 1000);
  }
  setTimeout(pushNext, 800);
}

// ---------------------------------------------------------------------------
// App lifecycle
// ---------------------------------------------------------------------------
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });

  app.whenReady().then(() => {
    ensureDirs();
    initTailCursors();

    // Continue frame seq from a previous run of this session dir (e.g. app
    // relaunched after a crash without start.ps1 wiping the session), so seq
    // stays monotonic for any reader holding a cursor.
    try {
      const prevMeta = JSON.parse(fs.readFileSync(META_JSON_PATH, 'utf8'));
      if (Number.isFinite(prevMeta.seq) && prevMeta.seq > 0) frameSeq = prevMeta.seq;
    } catch (e) { /* no previous meta — start at 0 */ }

    appState.pid = process.pid;
    appState.startedAt = nowIso();
    appState.active = true;
    appState.paused = false;
    writeState();

    createWindow();

    if (!isDemo) {
      captureTimer = setInterval(() => { captureTick(false); }, CAPTURE_INTERVAL_MS);
      captureTick(false); // first frame promptly instead of waiting 2s
    }
    pollTimer = setInterval(() => { pollToSidebar(); pollClaudeStatus(); }, 300);

    if (isDemo) {
      scheduleDemoFeed();
    }

    // §6.1: recompute position on display metrics changes — but debounced,
    // because Windows emits transiently wrong workArea values while the
    // taskbar hides/shows around fullscreen apps.
    screen.on('display-metrics-changed', () => {
      if (metricsDebounceTimer) clearTimeout(metricsDebounceTimer);
      metricsDebounceTimer = setTimeout(() => {
        metricsDebounceTimer = null;
        userMoved = false; // display layout changed: re-anchor takes priority
        reanchor();
      }, 750);
    });

    // Self-heal: if something strands the window off-anchor without any
    // display event (observed once on this machine), drift back — unless the
    // user deliberately dragged the window.
    setInterval(() => {
      if (!userMoved && !animatingBounds && !ending) reanchor();
    }, 5000);
  });

  app.on('window-all-closed', () => {
    try { appState.active = false; writeState(); } catch (e) { /* ignore */ }
    app.quit();
  });

  app.on('before-quit', () => {
    try { appState.active = false; writeState(); } catch (e) { /* ignore */ }
  });
}
