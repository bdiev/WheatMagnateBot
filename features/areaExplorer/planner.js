'use strict';

/**
 * Plans the flight over a rectangle of chunks so that each of them gets loaded.
 * Flying over a chunk loads everything within `reach` chunks around it. A big
 * area is split into sections, and each is finished before the bot goes on to
 * the one beside it, row after row. A section is flown in strips from the side
 * the bot comes in by to the side the next section is on, and the next strip is
 * chosen only when the last one is flown: whatever the server held back, or the
 * map had already, is counted as it really is.
 *
 * The section is left only when all of it has loaded: what did not is flown to,
 * piece by piece, and waited for, again and again. Only a chunk that will not
 * come even so gets its last try after all the sections, and is then given up
 * on. Pure logic, no game.
 */

const MAX_TRIES = 5;
// Of them, on the spot
const SECTION_TRIES = 4;
// A section is as wide as a strip, so that one flight over it does: the strips then follow each other
// in a row. It is not to be smaller than this, though
const SECTION_SIDE = 12;
// A huge area gets bigger ones, for no more than this many to its longer side
const MAX_SECTIONS = 64;
const SKIPPED = 200;
const DONE = 255;
// An empty stretch of a strip longer than this many chunks splits it
const SPLIT_GAP = 48;
// and when it is flown to again for what did not load
const RETRY_GAP = 4;
// What a turn costs, in chunks flown
const TURN = 2;
// The end of a strip is set this much further on: what comes into sight there takes a moment to arrive,
// and the bot is not to slow down for it. All seen, it turns to the next strip before it gets there
const RUN_ON = 4;
const MAX_COVERAGE_CELLS = 40_000;

class CoveragePlanner {
  constructor({ minCX, minCZ, maxCX, maxCZ }, cells = null) {
    Object.assign(this, { minCX, minCZ, maxCX, maxCZ });
    this.cols = maxCX - minCX + 1;
    this.rows = maxCZ - minCZ + 1;
    this.total = this.cols * this.rows;
    this.cells = cells && cells.length === this.total ? Uint8Array.from(cells) : new Uint8Array(this.total);
    // How often the chunks of the last strip chosen had been flown past before
    this.pass = 0;
    this.sections = { size: Math.max(this.cols, this.rows), flipX: false, flipZ: false, current: -1 };
    this.layOut();
    this.known = 0;
    this.version = 1;
    this.recount();
  }

  // ---------- Sections

  /**
   * Splits the area. Of the ways through its sections, from either corner and
   * along either side, the one that is shortest there from chunk (cx, cz) and
   * back. Returns what to save and give to useSections().
   */
  split(cx, cz, reach) {
    const width = 2 * reach + 1;
    const size = Math.ceil(Math.max(SECTION_SIDE, Math.max(this.cols, this.rows) / MAX_SECTIONS) / width) * width;
    let best = null;
    for (const byRows of [true, false]) {
      for (const flipX of [false, true]) {
        for (const flipZ of [false, true]) {
          this.sections = { size, flipX, flipZ, current: -1, strips: true, byRows };
          this.layOut();
          const length = this.wayLength(cx - this.minCX, cz - this.minCZ);
          if (!best || length < best.length - 1) best = { length, sections: this.sections };
        }
      }
    }
    this.useSections(best.sections);
    return this.sections;
  }

  /** From a chunk through the middles of all sections and back, in chunks. */
  wayLength(x, z) {
    let length = 0;
    let at = { x, z };
    const to = place => { length += Math.hypot(place.x - at.x, place.z - at.z); at = place; };
    for (let n = 0; n < this.sectionCount; n += 1) {
      const { x0, z0, x1, z1 } = this.bounds(this.sectionAt(n));
      to({ x: (x0 + x1) / 2, z: (z0 + z1) / 2 });
    }
    to({ x, z });
    return length;
  }

  useSections(sections) {
    this.sections = sections;
    this.layOut();
    this.recount();
  }

  /** What is left over at the end of a row is a strip of its own; runs from before that have it in the last section. */
  layOut() {
    const { size, strips } = this.sections;
    const count = length => Math.max(1, strips ? Math.ceil(length / size) : Math.round(length / size));
    this.across = count(this.cols);
    this.down = count(this.rows);
    this.sectionCount = this.across * this.down;
  }

  sectionOf(x, z) {
    const { size } = this.sections;
    return Math.min(this.down - 1, Math.floor(z / size)) * this.across + Math.min(this.across - 1, Math.floor(x / size));
  }

  /** The section's chunks, counted from the area's corner. */
  bounds(section) {
    const { size } = this.sections;
    const sx = section % this.across;
    const sz = Math.floor(section / this.across);
    return {
      x0: sx * size, z0: sz * size,
      x1: sx === this.across - 1 ? this.cols - 1 : (sx + 1) * size - 1, z1: sz === this.down - 1 ? this.rows - 1 : (sz + 1) * size - 1
    };
  }

  /** The n-th section of the way: to and fro along one side, so that the next one is always beside. */
  sectionAt(n) {
    const { flipX, flipZ } = this.sections;
    const byRows = this.sections.byRows ?? this.across <= this.down;
    const side = byRows ? this.across : this.down;
    const row = Math.floor(n / side);
    const at = row % 2 ? side - 1 - n % side : n % side;
    let sx = byRows ? at : row;
    let sz = byRows ? row : at;
    if (flipX) sx = this.across - 1 - sx;
    if (flipZ) sz = this.down - 1 - sz;
    return sz * this.across + sx;
  }

  /** Chunks of a section to fly over still: in the last round all that is missing, before it what has tries left there. */
  leftIn(section, last) {
    let count = 0;
    for (let tries = 0; tries < (last ? MAX_TRIES : SECTION_TRIES); tries += 1) count += this.left[section * MAX_TRIES + tries];
    return count;
  }

  /** Every section was finished: only what would not load in them is left. */
  get lastRound() {
    let tried = 0;
    for (let i = SECTION_TRIES; i < this.left.length; i += MAX_TRIES) tried += this.left[i];
    return tried > 0 && tried === this.remaining;
  }

  /** The section being flown, and the one after it, chosen anew when one is done; null when all is. */
  choose() {
    const last = this.lastRound;
    const has = section => section >= 0 && section < this.sectionCount && this.leftIn(section, last) > 0;
    const order = [];
    for (let n = 0; n < this.sectionCount; n += 1) order.push(this.sectionAt(n));
    const { sections } = this;
    if (!has(sections.current)) {
      // On from where it is; the ones behind were left for a reason, or given back by a restart
      const from = last && !this.roundBegun ? 0 : Math.max(0, order.indexOf(sections.current));
      this.roundBegun = last;
      sections.current = order.slice(from).find(has) ?? order.find(has) ?? -1;
    }
    if (sections.current < 0) return null;
    const place = order.indexOf(sections.current);
    return { current: sections.current, next: order.slice(place + 1).find(has) ?? order.slice(0, place).find(has) ?? -1 };
  }

  eachIn(section, visit) {
    const { x0, z0, x1, z1 } = this.bounds(section);
    for (let z = z0; z <= z1; z += 1) for (let x = x0; x <= x1; x += 1) visit(z * this.cols + x);
  }

  /** On to this section now: what is missing in it gets all its tries again. One with nothing missing is flown anew. */
  flyTo(section) {
    let missing = 0;
    this.eachIn(section, i => { if (this.cells[i] !== DONE) missing += 1; });
    this.eachIn(section, i => { if (!missing || this.cells[i] !== DONE) this.cells[i] = 0; });
    this.sections.passedOver = (this.sections.passedOver || []).filter(item => item !== section);
    this.sections.current = section;
    this.changed();
  }

  /** Leaves out what is missing in the section. */
  passOver(section) {
    this.eachIn(section, i => { if (this.cells[i] !== DONE) this.cells[i] = SKIPPED; });
    this.sections.passedOver = [...new Set([...(this.sections.passedOver || []), section])];
    this.changed();
  }

  changed() {
    this.recount();
    this.known = Math.min(this.known, this.done);
    this.version += 1;
  }

  /** The sections as the site shows them: one letter each, row by row. */
  sectionState() {
    let done = 0;
    let deferred = 0;
    const passedOver = new Set(this.sections.passedOver);
    const after = this.finished ? null : this.choose();
    const cells = Array.from({ length: this.sectionCount }, (_, section) => {
      const left = this.leftIn(section, false);
      const waits = this.left[section * MAX_TRIES + SECTION_TRIES];
      if (!left && !waits) {
        if (passedOver.has(section)) return 's';
        done += 1;
        return 'c';
      }
      if (!left) deferred += 1;
      return section === after?.current ? 'a' : section === after?.next ? 'n' : left ? 'o' : 'd';
    });
    return {
      size: this.sections.size, cols: this.across, rows: this.down, count: this.sectionCount, done, deferred, skipped: passedOver.size,
      originX: this.minCX, originZ: this.minCZ, cells: cells.join('')
    };
  }

  // ---------- Chunks

  recount() {
    this.done = this.skipped = 0;
    // What is missing in each section, by how often it was flown past
    this.left = new Uint32Array(this.sectionCount * MAX_TRIES);
    for (let i = 0; i < this.total; i += 1) {
      const cell = this.cells[i];
      if (cell === DONE) this.done += 1;
      else if (cell === SKIPPED) this.skipped += 1;
      else this.left[this.sectionOf(i % this.cols, Math.floor(i / this.cols)) * MAX_TRIES + cell] += 1;
    }
  }

  contains(cx, cz) { return cx >= this.minCX && cx <= this.maxCX && cz >= this.minCZ && cz <= this.maxCZ; }

  /** The chunk has been seen. True when it was still missing. */
  mark(cx, cz) {
    if (!this.contains(cx, cz)) return false;
    const i = (cz - this.minCZ) * this.cols + cx - this.minCX;
    const was = this.cells[i];
    if (was === DONE) return false;
    if (was === SKIPPED) this.skipped -= 1;
    else this.left[this.sectionOf(cx - this.minCX, cz - this.minCZ) * MAX_TRIES + was] -= 1;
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
   * { lo, hi } its lines, { from, to } its ends, and as chunks: start, end.
   * In a section flown for the first time it is the first strip of the shortest
   * way through the section and on to the next one; to what did not load the
   * bot flies piece by piece, the nearest first.
   */
  next(cx, cz, reach) {
    const chosen = this.finished ? null : this.choose();
    if (!chosen) return null;
    const section = chosen.current * MAX_TRIES;
    this.pass = 0;
    while (!this.left[section + this.pass]) this.pass += 1;
    const here = { x: cx - this.minCX, z: cz - this.minCZ };
    const strip = this.pass ? this.missedPiece(chosen.current, here, reach) : this.shortestWay(chosen, here, reach);
    const { alongX, lo, hi, middle, from, to, forward, start, end } = strip;
    const chunk = at => (alongX ? { cx: this.minCX + at, cz: this.minCZ + middle } : { cx: this.minCX + middle, cz: this.minCZ + at });
    return { alongX, lo, hi, middle, from, to, forward, start: chunk(start), end: chunk(end), retry: this.pass };
  }

  /** The nearest piece that waits for its next try. */
  missedPiece(section, here, reach) {
    const { x0, z0, x1, z1 } = this.bounds(section);
    const alongX = x1 - x0 >= z1 - z0;
    const [line0, line1, at0, at1] = alongX ? [z0, z1, x0, x1] : [x0, x1, z0, z1];
    const [line, place] = alongX ? [here.z, here.x] : [here.x, here.z];
    const waits = (l, at) => this.cells[alongX ? l * this.cols + at : at * this.cols + l] === this.pass;
    const wanted = l => { for (let at = at0; at <= at1; at += 1) if (waits(l, at)) return true; return false; };
    let first = line0;
    while (!wanted(first)) first += 1;
    let last = line1;
    while (!wanted(last)) last -= 1;
    const width = 2 * reach + 1;
    const fromFirst = Math.abs(line - first) <= Math.abs(line - last);
    const lo = fromFirst ? first : Math.max(first, last - width + 1);
    const hi = fromFirst ? Math.min(last, first + width - 1) : last;
    const pieces = [];
    for (let at = at0; at <= at1; at += 1) {
      let any = false;
      for (let l = lo; l <= hi && !any; l += 1) any = waits(l, at);
      if (!any) continue;
      const piece = pieces[pieces.length - 1];
      if (piece && at - piece.to <= RETRY_GAP) piece.to = at;
      else pieces.push({ from: at, to: at });
    }
    const away = piece => Math.min(Math.abs(piece.from - place), Math.abs(piece.to - place));
    const { from, to } = pieces.reduce((best, item) => (away(item) < away(best) ? item : best));
    const forward = Math.abs(from - place) <= Math.abs(to - place);
    return { alongX, lo, hi, middle: Math.round((lo + hi) / 2), from, to, forward, start: forward ? from : to, end: forward ? to : from };
  }

  /**
   * Flies the section on paper: along either side, beginning at either edge and
   * either end, with the strips in the way or pushed over to the far side. The
   * shortest wins, the way on to the next section counted in.
   */
  shortestWay({ current, next }, here, reach) {
    const box = this.bounds(current);
    const ahead = next >= 0 ? this.bounds(next) : null;
    const cols = box.x1 - box.x0 + 1;
    const open = new Uint8Array(cols * (box.z1 - box.z0 + 1));
    for (let z = box.z0, i = 0; z <= box.z1; z += 1) for (let x = box.x0; x <= box.x1; x += 1, i += 1) if (this.cells[z * this.cols + x] === 0) open[i] = 1;
    let best = null;
    for (const alongX of [true, false]) {
      for (const up of [true, false]) {
        for (const forward of [true, false]) {
          for (const beyond of [false, true]) {
            const way = this.onPaper({ box, cols, open: open.slice(), here, reach, alongX, up, forward, beyond }, ahead, best?.cost ?? Infinity);
            if (way && way.cost < (best?.cost ?? Infinity)) best = way;
          }
        }
      }
    }
    return best.strip;
  }

  /** One of these ways, with its length in chunks; null as soon as it is longer than most. */
  onPaper({ box, cols, open, here, reach, alongX, up, forward, beyond }, ahead, most) {
    const width = 2 * reach + 1;
    const [line0, line1, at0, at1] = alongX ? [box.z0, box.z1, box.x0, box.x1] : [box.x0, box.x1, box.z0, box.z1];
    const index = (line, at) => (alongX ? (line - box.z0) * cols + at - box.x0 : (at - box.z0) * cols + line - box.x0);
    let [line, place] = alongX ? [here.z, here.x] : [here.x, here.z];
    let cost = 0;
    let first = null;
    let edge = up ? line0 : line1;
    const step = up ? 1 : -1;
    const inside = l => l >= line0 && l <= line1;
    for (;;) {
      const wanted = l => { for (let at = at0; at <= at1; at += 1) if (open[index(l, at)]) return true; return false; };
      while (inside(edge) && !wanted(edge)) edge += step;
      if (!inside(edge)) break;
      let far = Math.min(line1, Math.max(line0, edge + step * (width - 1)));
      while (far !== edge && !wanted(far)) far -= step;
      const lo = Math.min(edge, far);
      const hi = Math.max(edge, far);
      // Any line between these has the whole strip in sight
      const low = hi - reach;
      const high = lo + reach;
      const middle = beyond ? (up ? high : low) : Math.min(high, Math.max(low, line));
      let from = at0;
      while (!this.openAcross(open, index, lo, hi, from)) from += 1;
      let to = at1;
      while (!this.openAcross(open, index, lo, hi, to)) to -= 1;
      // Of a long way over nothing new only the near side is flown
      let piece = { from, to };
      if (to - from > SPLIT_GAP) piece = this.nearPiece(open, index, lo, hi, from, to, place);
      // What loads is round: this far before the strip's ends their corners are in sight as well
      const side = Math.max(middle - lo, hi - middle);
      const short = Math.min(Math.floor(Math.sqrt(Math.max(0, (reach - 1) ** 2 - Math.max(0, side - 1) ** 2))), Math.floor((piece.to - piece.from) / 2));
      const way = first ? Math.abs(place - piece.from) <= Math.abs(place - piece.to) : forward;
      const [near, last] = way ? [piece.from, piece.to] : [piece.to, piece.from];
      // From anywhere this near to it the strip's beginning is in sight
      const start = Math.min(near + short, Math.max(near - short, place));
      const on = way ? 1 : -1;
      const end = (last - start) * on > short ? last - on * short : start;
      cost += Math.hypot(line - middle, place - start) + Math.abs(end - start) + TURN;
      if (cost > most) return null;
      first ||= { alongX, lo, hi, middle, from: piece.from, to: piece.to, forward: way, start, end: end + on * Math.min(RUN_ON, short) };
      for (let l = lo; l <= hi; l += 1) for (let at = piece.from; at <= piece.to; at += 1) open[index(l, at)] = 0;
      line = middle;
      place = end;
    }
    if (!first) return null;
    if (ahead) {
      const [x, z] = alongX ? [place, line] : [line, place];
      cost += Math.hypot(Math.max(ahead.x0 - x, 0, x - ahead.x1), Math.max(ahead.z0 - z, 0, z - ahead.z1));
    }
    return { cost, strip: first };
  }

  openAcross(open, index, lo, hi, at) {
    for (let line = lo; line <= hi; line += 1) if (open[index(line, at)]) return true;
    return false;
  }

  nearPiece(open, index, lo, hi, from, to, place) {
    const pieces = [{ from, to: from }];
    for (let at = from; at <= to; at += 1) {
      if (!this.openAcross(open, index, lo, hi, at)) continue;
      const piece = pieces[pieces.length - 1];
      if (at - piece.to <= SPLIT_GAP) piece.to = at;
      else pieces.push({ from: at, to: at });
    }
    const away = piece => Math.min(Math.abs(piece.from - place), Math.abs(piece.to - place));
    return pieces.reduce((best, item) => (away(item) < away(best) ? item : best));
  }

  /** The place along a strip of a chunk. */
  along(leg, cx, cz) { return leg.alongX ? cx - this.minCX : cz - this.minCZ; }

  index(leg, line, at) { return leg.alongX ? line * this.cols + at : at * this.cols + line; }

  /** Cells of the strip still missing between two places along it, and how many were looked at. */
  missingIn(leg, from, to) {
    let missing = 0;
    let looked = 0;
    for (let at = Math.max(leg.from, Math.min(from, to)); at <= Math.min(leg.to, Math.max(from, to)); at += 1) {
      for (let line = leg.lo; line <= leg.hi; line += 1) {
        looked += 1;
        if (this.cells[this.index(leg, line, at)] < SKIPPED) missing += 1;
      }
    }
    return { missing, looked };
  }

  /**
   * The strip is flown. What is missing in it waits for its next try. Returns
   * the reach it really had: the furthest line to both sides of which most loaded.
   */
  finish(leg) {
    const seen = new Map();
    for (let line = leg.lo; line <= leg.hi; line += 1) {
      const side = Math.abs(line - leg.middle);
      const count = seen.get(side) || { loaded: 0, all: 0 };
      for (let at = leg.from; at <= leg.to; at += 1) {
        const i = this.index(leg, line, at);
        count.all += 1;
        if (this.cells[i] >= SKIPPED) { count.loaded += 1; continue; }
        const section = this.sectionOf(i % this.cols, Math.floor(i / this.cols)) * MAX_TRIES;
        this.left[section + this.cells[i]] -= 1;
        this.cells[i] += 1;
        if (this.cells[i] < MAX_TRIES) this.left[section + this.cells[i]] += 1;
        else { this.cells[i] = SKIPPED; this.skipped += 1; }
      }
      seen.set(side, count);
    }
    this.version += 1;
    const sides = [...seen].sort((a, b) => a[0] - b[0]);
    // The ones nearer than any of the strip are taken to have loaded
    let reach = sides[0][0] - 1;
    for (const [side, { loaded, all }] of sides) {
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
