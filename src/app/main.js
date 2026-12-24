'use strict';

/**
 * The ScreenView panel: the window, the screenshots and the private line to
 * the bridge. Screenshots exist only in this program's memory.
 *
 * For tests only:
 *   SCREENVIEW_HOME            another folder for settings and the log
 *   SCREENVIEW_PIPE            another pipe name
 *   SCREENVIEW_FAKE_SCREEN     a picture file to use instead of the real screen
 *   SCREENVIEW_FAST            =1 shortens the quiet times, only with a fake screen
 *   SCREENVIEW_ALLOW_CAPTURE   =1 makes the panel visible in screenshots
 */

const { app, BrowserWindow, screen, desktopCapturer, ipcMain, shell, nativeImage, powerMonitor } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const net = require('net');
const { ChangeDetector, toGrid, GRID_W, GRID_H } = require('./change-detector.js');
const { Session } = require('./session.js');
const { pipeName, send, onLines } = require('./pipe.js');

const HOME = process.env.SCREENVIEW_HOME || path.join(os.homedir(), '.claude', 'screenview');
const SETTINGS_PATH = path.join(HOME, 'settings.json');
const LOG_PATH = path.join(HOME, 'screenview.log');
const FAKE_SCREEN = process.env.SCREENVIEW_FAKE_SCREEN || null;

const TICK_MS = 2000;
// Each look costs about 0.2 s of processor time. When nobody has touched the mouse
// or keyboard for a few seconds, the screen rarely changes, so look less often.
const CALM_AFTER_SECS = 6;
const CALM_LOOK_MS = 10000;
const CLOSE_WHEN_ALONE_MS = 10 * 60 * 1000;

fs.mkdirSync(HOME, { recursive: true });
app.setPath('userData', path.join(HOME, 'data'));

/** Never pass message text or window contents to this. */
function log(line) {
  try {
    if (fs.existsSync(LOG_PATH) && fs.statSync(LOG_PATH).size > 512 * 1024) fs.rmSync(LOG_PATH);
    fs.appendFileSync(LOG_PATH, new Date().toISOString() + '  ' + line + '\n');
  } catch (e) { /* the log must never stop the panel */ }
}

function loadSettings() {
  try { return JSON.parse(fs.readFileSync(SETTINGS_PATH, 'utf8')); } catch (e) { return {}; }
}

function saveSettings(settings) {
  try { fs.writeFileSync(SETTINGS_PATH, JSON.stringify(settings)); } catch (e) { log('settings not saved: ' + e.message); }
}

// ---------------------------------------------------------------------------
// Window
// ---------------------------------------------------------------------------
const PANEL_SIZE = { width: 380, height: 560 };
const PILL_SIZE = { width: 180, height: 40 };
const MARGIN = 16;

let win = null;
let collapsed = false;
let lastAppliedBounds = null;
let userMoved = false;
let animatingBounds = false;
let rendererReady = false;
let waitingForRenderer = [];

function toRenderer(channel, payload) {
  if (!rendererReady) { waitingForRenderer.push([channel, payload]); return; }
  if (win && !win.isDestroyed()) win.webContents.send('sv:' + channel, payload);
}

function homeBounds(size) {
  const wa = screen.getPrimaryDisplay().workArea;
  return {
    x: Math.round(wa.x + wa.width - size.width - MARGIN),
    y: Math.round(wa.y + wa.height - size.height - MARGIN),
    width: size.width,
    height: size.height,
  };
}

function differs(a, b, tolerance) {
  return !a || !b || ['x', 'y', 'width', 'height'].some((k) => Math.abs(a[k] - b[k]) > tolerance);
}

function applyBounds(bounds) {
  if (!win || win.isDestroyed()) return;
  lastAppliedBounds = bounds;
  win.setBounds(bounds);
}

function reanchor() {
  if (!win || win.isDestroyed()) return;
  const target = homeBounds(collapsed ? PILL_SIZE : PANEL_SIZE);
  if (differs(win.getBounds(), target, 2)) applyBounds(target);
}

function animate(duration, step, done) {
  const steps = Math.max(1, Math.round(duration / 16));
  let i = 0;
  const timer = setInterval(() => {
    i++;
    if (!win || win.isDestroyed()) { clearInterval(timer); return; }
    step(i / steps);
    if (i >= steps) { clearInterval(timer); if (done) done(); }
  }, 16);
}

function setCollapsed(value) {
  if (collapsed === value) return;
  collapsed = value;
  const size = value ? PILL_SIZE : PANEL_SIZE;
  const from = win.getBounds();
  const to = userMoved
    ? { x: from.x + from.width - size.width, y: from.y + from.height - size.height, width: size.width, height: size.height }
    : homeBounds(size);
  animatingBounds = true;
  animate(150, (t) => applyBounds({
    x: Math.round(from.x + (to.x - from.x) * t),
    y: Math.round(from.y + (to.y - from.y) * t),
    width: Math.round(from.width + (to.width - from.width) * t),
    height: Math.round(from.height + (to.height - from.height) * t),
  }), () => setTimeout(() => { animatingBounds = false; }, 100));
  toRenderer('collapsed-state', { collapsed });
}

function createWindow() {
  win = new BrowserWindow({
    width: PANEL_SIZE.width,
    height: PANEL_SIZE.height,
    frame: false,
    transparent: true,
    hasShadow: false,
    resizable: false,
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
  win.setMenu(null);
  win.setAlwaysOnTop(true, 'screen-saver');
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  win.setContentProtection(process.env.SCREENVIEW_ALLOW_CAPTURE !== '1');
  applyBounds(homeBounds(PANEL_SIZE));

  win.once('ready-to-show', () => {
    win.setOpacity(0);
    win.showInactive();
    animate(200, (t) => win.setOpacity(Math.min(1, t)));
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());

  // Windows sometimes pushes topmost windows around when an app goes full
  // screen. Only a move with the cursor on the header counts as the user's.
  win.on('move', () => {
    if (animatingBounds) return;
    const b = win.getBounds();
    if (!differs(b, lastAppliedBounds, 8)) return;
    const pt = screen.getCursorScreenPoint();
    if (pt.x >= b.x && pt.x <= b.x + b.width && pt.y >= b.y && pt.y <= b.y + Math.min(48, b.height)) userMoved = true;
  });
  win.on('closed', () => { win = null; });
}

// ---------------------------------------------------------------------------
// Screenshots
// ---------------------------------------------------------------------------
async function capture(width, height) {
  if (FAKE_SCREEN) {
    const img = nativeImage.createFromPath(FAKE_SCREEN);
    return img.isEmpty() ? null : img.resize({ width, height, quality: 'best' });
  }
  const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width, height } });
  const id = String(screen.getPrimaryDisplay().id);
  const source = sources.find((s) => String(s.display_id) === id) || sources[0];
  return source && !source.thumbnail.isEmpty() ? source.thumbnail : null;
}

let captureFailing = false;
async function safely(work) {
  try {
    const result = await work();
    captureFailing = false;
    return result;
  } catch (e) {
    if (!captureFailing) log('screenshot failed: ' + e.message);
    captureFailing = true;
    return null;
  }
}

function takeShot() {
  return safely(() => {
    const d = screen.getPrimaryDisplay();
    return capture(Math.round(d.size.width * d.scaleFactor), Math.round(d.size.height * d.scaleFactor));
  });
}

function toPicture(img, longEdge) {
  const { width, height } = img.getSize();
  const scale = longEdge / Math.max(width, height);
  const sized = scale < 1 ? img.resize({ width: Math.round(width * scale), height: Math.round(height * scale), quality: 'best' }) : img;
  return { data: sized.toJPEG(88).toString('base64'), mime: 'image/jpeg' };
}

/** Cuts out part of a picture. The area is in fractions (0..1) of the screen. */
function cut(shot, area, minWidth, minHeight) {
  const { width: W, height: H } = shot.getSize();
  const w = Math.min(W, Math.max(minWidth, Math.round(area.width * W)));
  const h = Math.min(H, Math.max(minHeight, Math.round(area.height * H)));
  const cx = (area.x + area.width / 2) * W;
  const cy = (area.y + area.height / 2) * H;
  return shot.crop({
    x: Math.round(Math.min(W - w, Math.max(0, cx - w / 2))),
    y: Math.round(Math.min(H - h, Math.max(0, cy - h / 2))),
    width: w,
    height: h,
  });
}

function encode(shot, box) {
  if (!box || box.width * box.height > 0.4) return [toPicture(shot, 1568)];
  const padded = { x: box.x - 0.02, y: box.y - 0.03, width: box.width + 0.04, height: box.height + 0.06 };
  return [toPicture(shot, 800), toPicture(cut(shot, padded, 640, 360), 1400)];
}

function zoomInto(shot, area) {
  const pct = (v, fallback) => Math.min(100, Math.max(0, Number.isFinite(v) ? v : fallback)) / 100;
  const part = cut(shot, { x: pct(area.x, 0), y: pct(area.y, 0), width: pct(area.width, 30), height: pct(area.height, 30) }, 320, 180);
  const { width } = part.getSize();
  return toPicture(width < 900 ? part.resize({ width: Math.min(1200, width * 2), quality: 'best' }) : part, 1568);
}

/** The cells our own panel covers. Windows leaves it out of screenshots, but the gap flickers. */
function panelMask() {
  if (FAKE_SCREEN || !win || win.isDestroyed()) return null;
  const d = screen.getPrimaryDisplay().bounds;
  const b = win.getBounds();
  return {
    x0: Math.floor(((b.x - d.x) / d.width) * GRID_W) - 2,
    x1: Math.ceil(((b.x + b.width - d.x) / d.width) * GRID_W) + 2,
    y0: Math.floor(((b.y - d.y) / d.height) * GRID_H) - 2,
    y1: Math.ceil(((b.y + b.height - d.y) / d.height) * GRID_H) + 2,
  };
}

// ---------------------------------------------------------------------------
// Conversation
// ---------------------------------------------------------------------------
const detector = new ChangeDetector();
let greeted = false;
let aloneSince = Date.now();

const session = new Session({
  now: () => Date.now(),
  takeShot,
  encode,
  crop: zoomInto,
  detector,
  log,
  trace: FAKE_SCREEN
    ? (what, text) => fs.appendFileSync(path.join(HOME, 'trace.jsonl'), JSON.stringify({ t: Date.now(), what, text }) + '\n')
    : undefined,
  timing: FAKE_SCREEN && process.env.SCREENVIEW_FAST === '1' ? { afterAnswer: 3000, afterComment: 3000, afterSilence: 3000 } : {},
  ui: {
    message: (type, text) => toRenderer('message', { type, text, ts: Date.now() }),
    thinking: (on) => toRenderer('thinking', { on }),
    link: (on) => {
      aloneSince = on ? null : Date.now();
      toRenderer('link', { connected: on });
      if (!on) return;
      toRenderer('message', {
        type: greeted ? 'system' : 'chat',
        text: greeted ? 'Connected again.' : 'I can see your screen now. Ask me anything about it, and press pause when something is private.',
        ts: Date.now(),
      });
      greeted = true;
    },
  },
});

let ticking = false;
let lastLook = 0;
async function tick() {
  if (ticking || session.ended) return;
  ticking = true;
  try {
    const idle = FAKE_SCREEN ? 0 : powerMonitor.getSystemIdleTime();
    let change = null;
    if (session.canLook && session.suggestions && idle < 120) {
      change = undefined;
      if (idle < CALM_AFTER_SECS || Date.now() - lastLook >= CALM_LOOK_MS) {
        lastLook = Date.now();
        const small = await safely(() => capture(640, 360));
        if (small && session.canLook) {
          const { width, height } = small.getSize();
          change = detector.tick(toGrid(small.toBitmap(), width, height), panelMask());
        }
      }
    }
    await session.onTick(change, idle);
    if (aloneSince && Date.now() - aloneSince > CLOSE_WHEN_ALONE_MS) {
      log('closed: nobody connected for 10 minutes');
      end();
    }
  } catch (e) {
    log('tick failed: ' + e.message);
  } finally {
    ticking = false;
  }
}

function end() {
  if (session.ended) return;
  log('session ended');
  session.end();
  toRenderer('ended', {});
  animate(200, (t) => win.setOpacity(Math.max(0, 1 - t)));
  setTimeout(() => app.quit(), 400);
}

// ---------------------------------------------------------------------------
// The line to the bridge
// ---------------------------------------------------------------------------
let claude = null;

function onConnection(socket) {
  socket.on('error', () => {});
  socket.on('close', () => {
    if (socket !== claude) return;
    claude = null;
    if (!session.ended) { log('Claude disconnected'); session.disconnect(); }
  });
  onLines(socket, async (msg) => {
    const answer = (body) => send(socket, Object.assign({ id: msg.id }, body));
    if (msg.cmd === 'stop') { end(); return; }
    if (msg.cmd === 'hello') {
      if (claude || session.ended) { answer({ busy: true }); return; }
      claude = socket;
      log('Claude connected');
      session.connect();
      answer({ busy: false });
      return;
    }
    if (FAKE_SCREEN && msg.cmd === 'test-message') {
      toRenderer('message', { type: 'user', text: msg.text, ts: Date.now() });
      session.userMessage(msg.text);
      return;
    }
    if (socket !== claude) return;
    if (msg.cmd === 'next') answer(await session.next({ say: msg.say, waitMs: msg.waitMs }));
    if (msg.cmd === 'zoom') answer({ image: session.zoom(msg.area || {}) });
  });
}

// ---------------------------------------------------------------------------
// Buttons
// ---------------------------------------------------------------------------
const ACTIONS = {
  'user_message': (p) => {
    const text = String(p.text || '').slice(0, 2000).trim();
    if (text) session.userMessage(text);
  },
  'pause': (p) => {
    session.setPaused(!!p.on);
    toRenderer('paused-state', { paused: session.paused });
  },
  'suggestions': (p) => {
    session.setSuggestions(!!p.on);
    detector.reset();
    saveSettings({ suggestions: session.suggestions });
    toRenderer('suggest-state', { on: session.suggestions });
  },
  'collapse': () => setCollapsed(true),
  'expand': () => setCollapsed(false),
  'end': () => end(),
  'open-external': (p) => { if (/^https:\/\//i.test(String(p.url))) shell.openExternal(p.url); },
  'renderer-ready': () => {
    rendererReady = true;
    toRenderer('init-state', { suggestions: session.suggestions });
    waitingForRenderer.splice(0).forEach(([channel, payload]) => toRenderer(channel, payload));
  },
};
ipcMain.on('sv:action', (_e, msg) => {
  if (msg && Object.hasOwn(ACTIONS, msg.action)) ACTIONS[msg.action](msg.payload || {});
});

// ---------------------------------------------------------------------------
// Start and stop
// ---------------------------------------------------------------------------
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.whenReady().then(() => {
    session.setSuggestions(loadSettings().suggestions !== false);
    createWindow();
    net.createServer(onConnection)
      .on('error', (e) => { log('pipe failed: ' + e.message); app.quit(); })
      .listen(pipeName());
    log('panel opened, version ' + app.getVersion());

    setInterval(tick, TICK_MS);
    setInterval(() => { if (!userMoved && !animatingBounds && !session.ended) reanchor(); }, 5000);

    let settle = null;
    screen.on('display-metrics-changed', () => {
      clearTimeout(settle);
      settle = setTimeout(() => { userMoved = false; reanchor(); }, 750);
    });
    powerMonitor.on('lock-screen', () => session.setLocked(true));
    powerMonitor.on('unlock-screen', () => session.setLocked(false));
  });
  app.on('window-all-closed', () => app.quit());
}
