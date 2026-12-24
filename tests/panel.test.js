'use strict';
/**
 * Opens the real panel through the real bridge and talks to it the way Claude
 * Code does. Uses a drawn picture instead of the screen, and its own folder
 * and pipe, so it neither sees the real screen nor disturbs a real session.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');

const BRIDGE = path.join(__dirname, '..', 'src', 'app', 'bridge.js');
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'screenview-test-'));
const fake = path.join(home, 'screen.png');
const env = Object.assign({}, process.env, {
  SCREENVIEW_HOME: home,
  SCREENVIEW_PIPE: '\\\\.\\pipe\\screenview-test-' + process.pid,
  SCREENVIEW_FAKE_SCREEN: fake,
  SCREENVIEW_FAST: '1',
  ELECTRON_RUN_AS_NODE: '1', // what the Claude app hands down; the bridge must cope
});

function png(width, height, pixel) {
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) raw.fill(pixel(x, y), y * (width * 3 + 1) + 1 + x * 3, y * (width * 3 + 1) + 4 + x * 3);
  }
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(zlib.crc32(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0); head.writeUInt32BE(height, 4); head[8] = 8; head[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const draw = (withBox) => {
  fs.writeFileSync(fake + '.tmp', png(1280, 720, (x, y) => (withBox && x > 900 && x < 1200 && y > 100 && y < 160 ? 20 : 230)));
  fs.renameSync(fake + '.tmp', fake);
};

class Client {
  constructor() {
    this.p = spawn(process.execPath, [BRIDGE], { env, stdio: ['pipe', 'pipe', 'inherit'] });
    this.id = 0; this.waiting = new Map(); let buf = '';
    this.p.stdout.on('data', (d) => {
      buf += d; const lines = buf.split('\n'); buf = lines.pop();
      for (const l of lines) { const m = JSON.parse(l); this.waiting.get(m.id)(m); }
    });
  }
  request(method, params) {
    const id = ++this.id;
    return new Promise((r) => { this.waiting.set(id, r); this.p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); });
  }
  async call(name, args = {}) { return (await this.request('tools/call', { name, arguments: args })).result.content; }
  close() { return new Promise((r) => { this.p.once('exit', r); this.p.stdin.end(); }); }
}
function userWrites(text) {
  const s = net.connect(env.SCREENVIEW_PIPE, () => s.end(JSON.stringify({ cmd: 'test-message', text }) + '\n'));
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const filesUnder = (dir) => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => path.join(f.parentPath, f.name));

test('the whole thing, from opening to closing', { timeout: 120000 }, async (t) => {
  draw(false);
  let c = new Client();
  t.after(() => spawnSync(process.execPath, [BRIDGE, '--stop'], { env }));

  await t.test('introduces itself with exactly two tools', async () => {
    const init = await c.request('initialize', { protocolVersion: '2025-06-18' });
    assert.equal(init.result.serverInfo.name, 'screenview');
    assert.deepEqual((await c.request('tools/list')).result.tools.map((x) => x.name), ['next', 'zoom']);
  });

  await t.test('opens the panel and delivers a message with a picture', async () => {
    const started = Date.now();
    const waiting = c.call('next');
    await sleep(3500);
    userWrites('Salut, e bine așa?');
    const [text, picture] = await waiting;
    assert.match(text.text, /Salut, e bine așa\?/);
    assert.equal(picture.mimeType, 'image/jpeg');
    assert.ok(picture.data.length > 1000);
    t.diagnostic('first answerable message after ' + (Date.now() - started) + ' ms');
  });

  await t.test('refuses to go on without an answer', async () => {
    assert.match((await c.call('next'))[0].text, /not answered/);
  });

  await t.test('zooms into the last picture', async () => {
    const [img] = await c.call('zoom', { x: 70, y: 10, width: 25, height: 20 });
    assert.equal(img.type, 'image');
  });

  await t.test('shows a change up close, after the quiet time', async () => {
    const waiting = c.call('next', { say: 'Da.' });
    await sleep(2500);
    draw(true);
    const content = await waiting;
    assert.match(content[0].text, /The screen changed/);
    assert.equal(content.length, 3, 'whole screen and close-up');
  });

  await t.test('a lost connection is noticed, and the panel is reused', async () => {
    const pending = c.call('next');
    userWrites('mai esti?');
    await pending;
    const code = await c.close();
    assert.equal(code, 0);
    await sleep(500);
    c = new Client();
    assert.match((await c.call('next'))[0].text, /mai esti\?/);
  });

  await t.test('a second session is turned away', async () => {
    const other = new Client();
    assert.match((await other.call('next'))[0].text, /already running/);
    await other.close();
  });

  await t.test('--stop closes the panel and tells Claude', async () => {
    const waiting = c.call('next', { say: 'Da, sunt aici.' });
    await sleep(300);
    const stop = spawnSync(process.execPath, [BRIDGE, '--stop'], { env, encoding: 'utf8' });
    assert.match(stop.stdout, /is closed/);
    assert.match((await waiting)[0].text, /session is over/);
    assert.match((await c.call('next'))[0].text, /over/);
    const again = spawnSync(process.execPath, [BRIDGE, '--stop'], { env, encoding: 'utf8' });
    assert.match(again.stdout, /was not running/);
    await c.close();
  });

  await t.test('no picture was written to disk, and the log holds no message text', async () => {
    await sleep(1000);
    const isPicture = (f) => { const b = fs.readFileSync(f); return b.subarray(1, 4).toString() === 'PNG' || b.readUInt16BE(0) === 0xffd8; };
    const pictures = filesUnder(home).filter((f) => f !== fake && fs.statSync(f).size > 100 && isPicture(f));
    assert.deepEqual(pictures, []);
    const log = fs.readFileSync(path.join(home, 'screenview.log'), 'utf8');
    assert.ok(!/Salut|mai esti|sunt aici/.test(log));
    t.diagnostic(log);
  });
});
