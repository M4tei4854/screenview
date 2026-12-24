'use strict';

/**
 * Decides whether the screen has changed in a way worth showing Claude.
 *
 * The screen is reduced to a 128 x 72 grid of brightness values. Every tick is
 * compared with two older grids: the previous tick (is something moving right
 * now?) and the last one Claude was shown (has anything built up since then?).
 * Areas that move all the time, such as a video, are left out of both.
 */

const GRID_W = 128;
const GRID_H = 72;
const TILE = 8;
const TILES_X = GRID_W / TILE;
const TILES_Y = GRID_H / TILE;

const CELL_THRESHOLD = 12;     // brightness difference (0-255) that counts as changed
const TILE_ACTIVE_CELLS = 6;   // changed cells that make a tile "moving" this tick
const BUSY_DECAY = 0.8;
const BUSY_LIMIT = 0.35;       // above this, a tile is treated as a video or animation
const MOVING_CELLS = 10;       // fewer than this per tick means the screen is at rest
const SETTLE_TICKS = 2;
const MIN_CHANGED_CELLS = 28;  // about one line of text

/** Average brightness per cell from a raw 4-bytes-per-pixel bitmap. */
function toGrid(bitmap, width, height) {
  const sums = new Float64Array(GRID_W * GRID_H);
  const counts = new Uint32Array(GRID_W * GRID_H);
  for (let y = 0; y < height; y++) {
    const row = Math.min(GRID_H - 1, Math.floor((y * GRID_H) / height)) * GRID_W;
    for (let x = 0; x < width; x++) {
      const cell = row + Math.min(GRID_W - 1, Math.floor((x * GRID_W) / width));
      const p = (y * width + x) * 4;
      sums[cell] += (bitmap[p] + bitmap[p + 1] + bitmap[p + 2]) / 3;
      counts[cell]++;
    }
  }
  const grid = new Uint8Array(GRID_W * GRID_H);
  for (let i = 0; i < grid.length; i++) grid[i] = counts[i] ? sums[i] / counts[i] : 0;
  return grid;
}

class ChangeDetector {
  constructor() { this.reset(); }

  reset() {
    this.prev = null;
    this.seen = null;
    this.busy = new Float32Array(TILES_X * TILES_Y);
    this.quietTicks = 0;
  }

  /** Call when Claude has been shown the current screen. */
  markSeen() {
    if (this.prev) this.seen = this.prev.slice();
  }

  /**
   * @param {Uint8Array} grid  from toGrid()
   * @param {{x0:number,y0:number,x1:number,y1:number}|null} mask  cells covered by our own panel
   * @returns {{changed:boolean, settled:boolean, cells:number, box:object|null}}
   *          box is in fractions of the screen (0..1)
   */
  tick(grid, mask) {
    const cur = grid.slice();
    if (!this.prev) {
      this.prev = cur;
      this.seen = cur.slice();
      return { changed: false, settled: false, cells: 0, box: null };
    }
    if (mask) {
      for (let y = Math.max(0, mask.y0); y <= Math.min(GRID_H - 1, mask.y1); y++) {
        for (let x = Math.max(0, mask.x0); x <= Math.min(GRID_W - 1, mask.x1); x++) {
          const i = y * GRID_W + x;
          cur[i] = this.prev[i];
          this.seen[i] = this.prev[i];
        }
      }
    }

    const movedPerTile = new Uint16Array(this.busy.length);
    this._eachCell((i, tile) => {
      if (Math.abs(cur[i] - this.prev[i]) > CELL_THRESHOLD) movedPerTile[tile]++;
    });

    let moving = 0;
    for (let t = 0; t < this.busy.length; t++) {
      const active = movedPerTile[t] >= TILE_ACTIVE_CELLS ? 1 : 0;
      this.busy[t] = this.busy[t] * BUSY_DECAY + active * (1 - BUSY_DECAY);
      if (this.busy[t] < BUSY_LIMIT) moving += movedPerTile[t];
    }
    this.quietTicks = moving < MOVING_CELLS ? this.quietTicks + 1 : 0;

    let cells = 0;
    let x0 = GRID_W, y0 = GRID_H, x1 = -1, y1 = -1;
    this._eachCell((i, tile, x, y) => {
      if (this.busy[tile] >= BUSY_LIMIT) return;
      if (Math.abs(cur[i] - this.seen[i]) <= CELL_THRESHOLD) return;
      cells++;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    });
    this.prev = cur;

    return {
      changed: cells >= MIN_CHANGED_CELLS,
      settled: this.quietTicks >= SETTLE_TICKS,
      cells,
      box: cells
        ? { x: x0 / GRID_W, y: y0 / GRID_H, width: (x1 - x0 + 1) / GRID_W, height: (y1 - y0 + 1) / GRID_H }
        : null,
    };
  }

  _eachCell(fn) {
    for (let y = 0; y < GRID_H; y++) {
      const tileRow = Math.floor(y / TILE) * TILES_X;
      for (let x = 0; x < GRID_W; x++) fn(y * GRID_W + x, tileRow + Math.floor(x / TILE), x, y);
    }
  }
}

module.exports = { ChangeDetector, toGrid, GRID_W, GRID_H };
