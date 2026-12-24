'use strict';
/**
 * Plays a scripted session against the real Claude, with drawn screens
 * instead of the real one. It uses your Claude plan.
 *
 *   1. Close ScreenView.
 *   2. node tests/live/live.js <empty folder> questions     (or: changes)
 *   3. In Claude Code, type /screenview-on. It connects to this test panel.
 *
 * Read the answers yourself: the script only measures time, it can't tell
 * whether they are any good.
 */
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

const appDir = path.join(__dirname, '..', '..', 'src', 'app');
const home = path.resolve(process.argv[2]);
const group = process.argv[3];
const { pipeName } = require(path.join(appDir, 'pipe.js'));
const trace = path.join(home, 'trace.jsonl');
const screenFile = path.join(home, 'screen.png');
fs.mkdirSync(home, { recursive: true });
fs.rmSync(trace, { force: true });
spawnSync('python', [path.join(__dirname, 'screens.py'), path.join(home, 'screens')], { stdio: 'inherit' });

const GROUPS = {
  questions: [
    ['ask', 'desktop', 'help me find the epic games launcher on my desktop'],
    ['ask', 'text', 'Verifică textul de pe ecran, te rog.'],
    ['ask', 'bank', 'is everything ok on this page?'],
  ],
  changes: [
    ['change', 'poster-empty'],
    ['change', 'poster-wrong'],
    ['change', 'boring'],
    ['change', 'orders'],
    ['ask', 'orders', 'which pack has more images?'],
  ],
};
const STEPS = GROUPS[group];

const env = Object.assign({}, process.env, {
  SCREENVIEW_HOME: home,
  SCREENVIEW_FAKE_SCREEN: screenFile,
  SCREENVIEW_FAST: '1',
  SCREENVIEW_ALLOW_CAPTURE: '1',
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const show = (name) => { fs.copyFileSync(path.join(home, 'screens', name + '.png'), screenFile + '.tmp'); fs.renameSync(screenFile + '.tmp', screenFile); };
const read = () => (fs.existsSync(trace) ? fs.readFileSync(trace, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
async function until(from, test, seconds) {
  const stop = Date.now() + seconds * 1000;
  while (Date.now() < stop) {
    const hit = read().slice(from).find(test);
    if (hit) return hit;
    await sleep(100);
  }
  return null;
}
const say = (text) => new Promise((r) => { const s = net.connect(pipeName(), () => s.end(JSON.stringify({ cmd: 'test-message', text }) + '\n', r)); });

(async () => {
  show(group === 'changes' ? 'desktop' : STEPS[0][1]);
  delete env.ELECTRON_RUN_AS_NODE;
  spawn(require(path.join(appDir, 'node_modules', 'electron')), [appDir], { env, detached: true, stdio: 'ignore' }).unref();
  console.log('The test panel is open. Type /screenview-on in Claude Code.');
  if (!(await until(0, (e) => e.what === 'next', 180))) { console.log('Claude never connected.'); process.exit(1); }
  await sleep(3000); // the panel's first look, so that there is something to compare with

  for (const [kind, name, text] of STEPS) {
    const from = read().length;
    const started = Date.now();
    show(name);
    if (kind === 'ask') { await sleep(300); await say(text); }
    const woke = await until(from, (e) => e.what === (kind === 'ask' ? 'message' : 'change'), 40);
    const reply = woke && (await until(from, (e) => e.what === 'next' && e.t >= woke.t, 60));
    const zooms = read().slice(from).filter((e) => e.what === 'zoom').length;
    const secs = reply ? ((reply.t - (kind === 'ask' ? started + 300 : woke.t)) / 1000).toFixed(1) + ' s' : 'NO REPLY';
    console.log(`\n[${kind}] ${name}${text ? ': ' + text : ''}\n  ${secs}, ${zooms} zoom(s)\n  ` + (reply ? (reply.text || '(said nothing)').replace(/\n/g, '\n  ') : ''));
    await sleep(500);
  }
  spawnSync(process.execPath, [path.join(appDir, 'bridge.js'), '--stop'], { env });
})();
