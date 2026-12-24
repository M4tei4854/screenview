'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Session, TIMING } = require('../src/app/session.js');

function setup() {
  const s = { clock: 0, shown: [], thinking: [], links: [], shots: 0, seen: 0 };
  s.session = new Session({
    now: () => s.clock,
    takeShot: async () => ({ id: ++s.shots }),
    encode: (shot, box) => (box ? ['whole', 'crop'] : ['whole']),
    crop: (shot, area) => ({ shot, area }),
    detector: { markSeen: () => { s.seen++; }, reset: () => {} },
    ui: {
      message: (type, text) => s.shown.push([type, text]),
      thinking: (on) => s.thinking.push(on),
      link: (on) => s.links.push(on),
    },
  });
  s.session.connect();
  return s;
}
const CHANGE = { changed: true, settled: true, box: { x: 0, y: 0, width: 0.1, height: 0.1 } };
const wait = 20 * 60000;
const settle = () => new Promise((r) => setImmediate(r));

test('a message is delivered with a picture, and the answer shows as chat', async () => {
  const s = setup();
  const first = s.session.next({ waitMs: wait });
  await s.session.userMessage('is this ok?');
  const e = await first;
  assert.deepEqual([e.reason, e.messages, e.images], ['message', ['is this ok?'], ['whole']]);
  assert.equal(s.thinking.at(-1), true);
  s.session.next({ say: 'Yes.', waitMs: wait });
  assert.deepEqual(s.shown, [['chat', 'Yes.']]);
  assert.equal(s.thinking.at(-1), false);
});

test('Claude cannot skip an answer', async () => {
  const s = setup();
  const p = s.session.next({ waitMs: wait });
  await s.session.userMessage('hello?');
  await p;
  const e = await s.session.next({ waitMs: wait });
  assert.equal(e.reason, 'answer_first');
  assert.deepEqual(e.messages, ['hello?']);
});

test('messages sent while Claude is busy arrive together', async () => {
  const s = setup();
  await s.session.userMessage('one');
  await s.session.userMessage('two');
  const e = await s.session.next({ waitMs: wait });
  assert.deepEqual(e.messages, ['one', 'two']);
});

test('a settled change wakes Claude with a crop; its comment is a suggestion', async () => {
  const s = setup();
  s.clock = TIMING.afterAnswer;
  const p = s.session.next({ waitMs: wait });
  await s.session.onTick(CHANGE, 0);
  const e = await p;
  assert.equal(e.reason, 'change');
  assert.equal(e.images.length, 2);
  assert.equal(s.seen, 1);
  s.session.next({ say: 'Two date formats.', waitMs: wait });
  assert.deepEqual(s.shown, [['suggestion', 'Two date formats.']]);
});

test('suggestions are spaced out by the code, not by good intentions', async () => {
  const s = setup();
  s.clock = TIMING.afterAnswer;
  let p = s.session.next({ waitMs: wait });
  await s.session.onTick(CHANGE, 0);
  await p;
  let woke = false;
  s.session.next({ say: 'Tip.', waitMs: wait }).then(() => { woke = true; });
  s.clock += TIMING.afterComment - 1;
  await s.session.onTick(CHANGE, 0); await settle();
  assert.equal(woke, false);
  s.clock += 1;
  await s.session.onTick(CHANGE, 0); await settle();
  assert.equal(woke, true);
});

for (const [name, block] of [
  ['paused', (s) => s.session.setPaused(true)],
  ['locked', (s) => s.session.setLocked(true)],
  ['suggestions off', (s) => s.session.setSuggestions(false)],
]) {
  test('no look at the screen while ' + name, async () => {
    const s = setup();
    s.clock = TIMING.afterAnswer;
    block(s);
    s.session.next({ waitMs: wait });
    await s.session.onTick(CHANGE, 0); await settle();
    assert.equal(s.shots, 0);
  });
}

test('no look at the screen while the user is away', async () => {
  const s = setup();
  s.clock = TIMING.afterAnswer;
  s.session.next({ waitMs: wait });
  await s.session.onTick(CHANGE, TIMING.userAwaySecs); await settle();
  assert.equal(s.shots, 0);
});

test('a message while paused is delivered without any picture', async () => {
  const s = setup();
  s.session.setPaused(true);
  const p = s.session.next({ waitMs: wait });
  await s.session.userMessage('still there?');
  const e = await p;
  assert.deepEqual([e.reason, e.paused, e.images, s.shots], ['message', true, [], 0]);
});

test('pausing between the question and its delivery drops the picture', async () => {
  const s = setup();
  await s.session.userMessage('look');
  s.session.setPaused(true);
  const e = await s.session.next({ waitMs: wait });
  assert.deepEqual(e.images, []);
});

test('pause, disconnect and end all forget the last picture', async () => {
  for (const act of ['setPaused', 'disconnect', 'end']) {
    const s = setup();
    const p = s.session.next({ waitMs: wait });
    await s.session.userMessage('x'); await p;
    assert.ok(s.session.lastShot);
    s.session[act](true);
    assert.equal(s.session.lastShot, null, act);
    assert.equal(s.session.zoom({}), null, act);
  }
});

test('an unanswered question survives a lost connection', async () => {
  const s = setup();
  const p = s.session.next({ waitMs: wait });
  await s.session.userMessage('important'); await p;
  s.session.disconnect();
  assert.equal(s.links.at(-1), false);
  s.session.connect();
  const e = await s.session.next({ waitMs: wait });
  assert.deepEqual(e.messages, ['important']);
});

test('ending wakes Claude at once', async () => {
  const s = setup();
  const p = s.session.next({ waitMs: wait });
  s.session.end();
  assert.equal((await p).reason, 'ended');
});

test('a long wait ends with "quiet"', async () => {
  const s = setup();
  const p = s.session.next({ waitMs: 1000 });
  s.clock = 1000;
  await s.session.onTick({ changed: false }, 0);
  assert.equal((await p).reason, 'quiet');
});

test('a change found during the quiet time is kept while the panel looks less often', async () => {
  const s = setup();
  let got = null;
  s.session.next({ waitMs: wait }).then((e) => { got = e; });
  await s.session.onTick(CHANGE, 5);
  s.clock += TIMING.afterAnswer;
  await s.session.onTick(undefined, 9); await settle();
  assert.equal(got && got.reason, 'change');
});

test('a change already visible in a question\'s picture is not reported again', async () => {
  const s = setup();
  const first = s.session.next({ waitMs: wait });
  await s.session.onTick(CHANGE, 5);
  await s.session.userMessage('is this ok?');
  await first;
  let got = null;
  s.session.next({ say: 'Yes.', waitMs: wait }).then((e) => { got = e; });
  s.clock += TIMING.afterAnswer;
  await s.session.onTick(undefined, 9); await settle();
  assert.equal(got, null);
});
