'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { ChangeDetector, toGrid, GRID_W, GRID_H } = require('../src/app/change-detector.js');

const blank = () => new Uint8Array(GRID_W * GRID_H).fill(200);
function paint(grid, x, y, w, h, value) {
  const out = grid.slice();
  for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) out[j * GRID_W + i] = value;
  return out;
}
const run = (d, frames, mask) => frames.map((f) => d.tick(f, mask || null));

test('a still screen never counts as changed', () => {
  const d = new ChangeDetector();
  const out = run(d, Array(20).fill(blank()));
  assert.ok(out.every((r) => !r.changed));
});

test('one typed line is noticed once typing stops (v1 missed this)', () => {
  const d = new ChangeDetector();
  let page = blank();
  d.tick(page, null);
  for (let n = 1; n <= 8; n++) { page = paint(page, 20, 30, n * 4, 1, 150); d.tick(page, null); }
  const out = run(d, [page, page, page]);
  assert.ok(out[2].changed, 'cells: ' + out[2].cells);
  assert.ok(out[2].settled);
  assert.ok(Math.abs(out[2].box.y - 30 / GRID_H) < 0.001);
});

test('slow changes add up instead of being forgotten', () => {
  const d = new ChangeDetector();
  let page = blank();
  d.tick(page, null);
  let last;
  for (let n = 0; n < 12; n++) {
    page = paint(page, 10 + n * 3, 50, 3, 1, 120);
    last = d.tick(page, null);
    last = d.tick(page, null);
  }
  assert.ok(last.changed);
});

test('the clock ticking over is too small to matter', () => {
  const d = new ChangeDetector();
  d.tick(blank(), null);
  const out = run(d, Array(5).fill(paint(blank(), 120, 70, 4, 1, 60)));
  assert.ok(out.every((r) => !r.changed));
});

test('a playing video is ignored, and work next to it is still noticed', () => {
  const d = new ChangeDetector();
  const video = (n, base) => paint(base, 0, 8, 64, 40, n % 2 ? 40 : 160);
  let n = 0;
  for (; n < 12; n++) d.tick(video(n, blank()), null);
  d.markSeen();
  const during = [];
  for (; n < 30; n++) during.push(d.tick(video(n, blank()), null));
  assert.ok(during.every((r) => !r.changed), 'the video itself must not wake Claude');

  const withText = paint(blank(), 80, 20, 36, 1, 90);
  let last;
  for (let k = 0; k < 4; k++, n++) last = d.tick(video(n, withText), null);
  assert.ok(last.changed && last.settled);
  assert.ok(last.box.x >= 0.6, 'the crop is the text, not the video');
});

test('a screen that is still scrolling is not settled', () => {
  const d = new ChangeDetector();
  d.tick(blank(), null);
  const out = run(d, [paint(blank(), 0, 0, 128, 72, 100)]);
  assert.ok(out[0].changed && !out[0].settled);
});

test('our own panel never counts', () => {
  const d = new ChangeDetector();
  const mask = { x0: 100, y0: 40, x1: 127, y1: 71 };
  d.tick(blank(), mask);
  const out = run(d, Array(4).fill(paint(blank(), 100, 40, 28, 32, 0)), mask);
  assert.ok(out.every((r) => !r.changed));
});

test('after markSeen the same change is not reported again', () => {
  const d = new ChangeDetector();
  d.tick(blank(), null);
  const page = paint(blank(), 10, 10, 40, 4, 50);
  assert.ok(run(d, [page, page, page])[2].changed);
  d.markSeen();
  assert.ok(!d.tick(page, null).changed);
});

test('toGrid averages the pixels of each cell', () => {
  const w = 640, h = 360;
  const bmp = Buffer.alloc(w * h * 4, 255);
  for (let y = 0; y < 5; y++) for (let x = 0; x < 5; x++) bmp.fill(0, (y * w + x) * 4, (y * w + x) * 4 + 4);
  const g = toGrid(bmp, w, h);
  assert.equal(g[0], 0);
  assert.equal(g[1], 255);
});
