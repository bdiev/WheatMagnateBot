'use strict';

/**
 * Plans the flight over a rectangle of chunks so that each of them gets loaded.
 * Flying over a chunk loads everything within `reach` chunks around it, so the
 * area is flown in strips along its longer side, from its edges inwards, and
 * the next strip is chosen only when the last one is flown: whatever the server
 * held back, or the map had already, is counted as it really is.
 *
 * A chunk flown past without loading waits for the next pass; after MAX_TRIES
 * it is given up on. Pure logic, no game.
 */

const MAX_TRIES = 3;
const SKIPPED = 200;
const DONE = 255;
// An empty stretch of a strip longer than this many chunks splits it
const SPLIT_GAP = 48;
const MAX_COVERAGE_CELLS = 40_000;

class CoveragePlanner {
  constructor({ minCX, minCZ, maxCX, maxCZ }, cells = null) {
    Object.assign(this, { minCX, minCZ, maxCX, maxCZ });
    this.cols = maxCX - minCX + 1;
    this.rows = maxCZ - minCZ + 1;
    this.total = this.cols * this.rows;
    this.alongX = this.cols >= this.rows;
    this.length = this.alongX ? this.cols : this.rows;
    this.lines = this.alongX ? this.rows : this.cols;
    this.cells = cells && cells.length === this.total ? Uint8Array.from(cells) : new Uint8Array(this.total);
    this.pass = 0;
    this.known = 0;
    this.version = 1;
    this.recount();
  }

  recount() {
    this.done = this.skipped = 0;
    for (const cell of this.cells) {
      if (cell === DONE) this.done += 1;
      else if (cell === SKIPPED) this.skipped += 1;
    }
    this.countPass();
  }

  /** What is left for this pass, line by line; with nothing left, the next pass begins. */
  countPass() {
    for (; this.pass < MAX_TRIES; this.pass += 1) {
      this.left = new Uint32Array(this.lines);
      let any = false;
      for (let i = 0; i < this.total; i += 1) {
        if (this.cells[i] !== this.pass) continue;
        this.left[this.alongX ? Math.floor(i / this.cols) : i % this.cols] += 1;
        any = true;
      }
      if (any) return;
    }
  }

  index(line, at) { return this.alongX ? line * this.cols + at : at * this.cols + line; }
  /** The line and the place along it of a chunk. */
  place(cx, cz) {
    return this.alongX ? { line: cz - this.minCZ, at: cx - this.minCX } : { line: cx - this.minCX, at: cz - this.minCZ };
  }
  contains(cx, cz) { return cx >= this.minCX && cx <= this.maxCX && cz >= this.minCZ && cz <= this.maxCZ; }

  /** The chunk has been seen. True when it was still missing. */
  mark(cx, cz) {
    if (!this.contains(cx, cz)) return false;
    const i = (cz - this.minCZ) * this.cols + cx - this.minCX;
    const was = this.cells[i];
    if (was === DONE) return false;
    if (was === SKIPPED) this.skipped -= 1;
    else if (was === this.pass) this.left[this.place(cx, cz).line] -= 1;
    this.cells[i] = DONE;
    this.done += 1;
    this.version += 1;
    return true;
  }

  /** The chunk is on the map already: not part of the work. */
  markKnown(cx, cz) { if (this.mark(cx, cz)) this.known += 1; }

  isMissing(cx, cz) {
    return this.contains(cx, cz) && this.cells[(cz - this.minCZ) * this.cols + cx - this.minCX] < SKIPPED;
  }

  get remaining() { return this.total - this.done - this.skipped; }
  get finished() { return this.remaining === 0; }
  get percent() {
    const work = this.total - this.known;
    return work > 0 ? Math.min(100, (work - this.remaining) / work * 100) : 100;
  }

  /**
   * The next strip from chunk (cx, cz), or null when all is flown:
   * { lo, hi } its lines, { from, to } its ends, as chunks: start, end.
   */
  next(cx, cz, reach) {
    if (this.finished) return null;
    if (!this.left.some(count => count > 0)) this.countPass();
    if (this.pass >= MAX_TRIES) return null;
    const here = this.place(cx, cz);
    let first = 0;
    while (!this.left[first]) first += 1;
    let last = this.lines - 1;
    while (!this.left[last]) last -= 1;
    const width = 2 * reach + 1;
    const fromStart = Math.abs(here.line - first) <= Math.abs(here.line - last);
    const lo = fromStart ? first : Math.max(first, last - width + 1);
    const hi = fromStart ? Math.min(last, first + width - 1) : last;

    const pieces = [];
    for (let at = 0; at < this.length; at += 1) {
      let wanted = false;
      for (let line = lo; line <= hi && !wanted; line += 1) wanted = this.cells[this.index(line, at)] === this.pass;
      if (!wanted) continue;
      const piece = pieces[pieces.length - 1];
      if (piece && at - piece.to <= SPLIT_GAP) piece.to = at;
      else pieces.push({ from: at, to: at });
    }
    const away = piece => Math.min(Math.abs(piece.from - here.at), Math.abs(piece.to - here.at));
    const piece = pieces.reduce((best, item) => (away(item) < away(best) ? item : best));
    const forward = Math.abs(piece.from - here.at) <= Math.abs(piece.to - here.at);
    const middle = Math.round((lo + hi) / 2);
    const chunk = at => (this.alongX
      ? { cx: this.minCX + at, cz: this.minCZ + middle }
      : { cx: this.minCX + middle, cz: this.minCZ + at });
    return {
      lo, hi, middle, from: piece.from, to: piece.to, forward,
      start: chunk(forward ? piece.from : piece.to), end: chunk(forward ? piece.to : piece.from)
    };
  }

  /** Cells of the strip still missing between two places along it, and how many were looked at. */
  missingIn(leg, from, to) {
    let missing = 0;
    let looked = 0;
    for (let at = Math.max(leg.from, Math.min(from, to)); at <= Math.min(leg.to, Math.max(from, to)); at += 1) {
      for (let line = leg.lo; line <= leg.hi; line += 1) {
        looked += 1;
        if (this.cells[this.index(line, at)] < SKIPPED) missing += 1;
      }
    }
    return { missing, looked };
  }

  /**
   * The strip is flown. What is missing in it waits for the next pass. Returns
   * the reach it really had: the furthest line to both sides of which most loaded.
   */
  finish(leg) {
    const seen = new Map();
    for (let line = leg.lo; line <= leg.hi; line += 1) {
      const side = Math.abs(line - leg.middle);
      const count = seen.get(side) || { loaded: 0, all: 0 };
      for (let at = leg.from; at <= leg.to; at += 1) {
        const i = this.index(line, at);
        count.all += 1;
        if (this.cells[i] >= SKIPPED) { count.loaded += 1; continue; }
        if (this.cells[i] === this.pass) this.left[line] -= 1;
        this.cells[i] += 1;
        if (this.cells[i] >= MAX_TRIES) { this.cells[i] = SKIPPED; this.skipped += 1; }
      }
      seen.set(side, count);
    }
    this.version += 1;
    let reach = -1;
    for (const [side, { loaded, all }] of [...seen].sort((a, b) => a[0] - b[0])) {
      if (loaded < all * 0.8) break;
      reach = side;
    }
    return reach;
  }

  /** The flown-over grid as the site takes it. */
  coverage() {
    const cell = Math.max(1, Math.ceil(Math.sqrt(this.total / MAX_COVERAGE_CELLS)));
    const cols = Math.ceil(this.cols / cell);
    const rows = Math.ceil(this.rows / cell);
    const counts = new Uint32Array(cols * rows);
    for (let z = 0, i = 0; z < this.rows; z += 1) {
      const row = Math.floor(z / cell) * cols;
      for (let x = 0; x < this.cols; x += 1, i += 1) if (this.cells[i] === DONE) counts[row + Math.floor(x / cell)] += 1;
    }
    const bits = Buffer.alloc(Math.ceil(counts.length / 8));
    counts.forEach((count, i) => {
      const size = Math.min(cell, this.cols - (i % cols) * cell) * Math.min(cell, this.rows - Math.floor(i / cols) * cell);
      if (count * 2 >= size) bits[i >> 3] |= 1 << (i & 7);
    });
    return { version: this.version, cell, minCX: this.minCX, minCZ: this.minCZ, cols, rows, bits: bits.toString('base64') };
  }
}

module.exports = { CoveragePlanner, MAX_TRIES };
