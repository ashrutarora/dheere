const STEP = 256;

/** The waveform: draws it, and turns drags, clicks, wheels and pinches into loops, seeks and zooms. */
export class Wave {
  constructor(canvas, mini, on) {
    this.c = canvas; this.m = mini; this.on = on;
    this.from = 0; this.to = 1; this.duration = 0;
    this.loop = null; this.looping = false; this.position = 0; this.beats = []; this.saved = [];
    this.pointers = new Map();
    new ResizeObserver(() => this.draw()).observe(canvas);
    matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => this.draw());
    canvas.addEventListener('pointerdown', (e) => this.#down(e));
    canvas.addEventListener('pointermove', (e) => this.#move(e));
    for (const t of ['pointerup', 'pointercancel']) canvas.addEventListener(t, (e) => this.#up(e));
    canvas.addEventListener('wheel', (e) => {
      if (!this.duration) return;
      e.preventDefault();
      if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) this.pan((e.deltaX / canvas.clientWidth) * (this.to - this.from));
      else this.zoom(Math.exp(Math.max(-60, Math.min(60, e.deltaY)) * 0.008), this.#time(e));
    }, { passive: false });
    const jump = (e) => { const r = mini.getBoundingClientRect(), t = ((e.clientX - r.left) / r.width) * this.duration, w = this.to - this.from; this.view(t - w / 2, t + w / 2); };
    mini.addEventListener('pointerdown', (e) => { mini.setPointerCapture(e.pointerId); jump(e); });
    mini.addEventListener('pointermove', (e) => { if (e.buttons) jump(e); });
  }

  load(x, rate) {
    const n = Math.ceil(x.length / STEP), hi = new Float32Array(n), rms = new Float32Array(n);
    let top = 0.05;
    for (let i = 0; i < n; i++) {
      let m = 0, s = 0;
      const end = Math.min(x.length, (i + 1) * STEP);
      for (let j = i * STEP; j < end; j++) { const v = Math.abs(x[j]); if (v > m) m = v; s += v * v; }
      hi[i] = m; rms[i] = Math.sqrt(s / STEP); top = Math.max(top, m);
    }
    Object.assign(this, { hi, rms, top, per: rate / STEP, duration: x.length / rate, beats: [], saved: [], loop: null, position: 0 });
    this.view(0, this.duration);
  }

  view(from, to) {
    const w = Math.min(this.duration, Math.max(0.5, to - from));
    this.from = Math.max(0, Math.min(this.duration - w, from)); this.to = this.from + w;
    this.draw();
  }
  zoom(f, around = (this.from + this.to) / 2) { this.view(around - (around - this.from) * f, around + (this.to - around) * f); }
  pan(d) { this.view(this.from + d, this.to + d); }

  follow() {
    const w = this.to - this.from;
    if (this.pointers.size || (this.position >= this.from && this.position <= this.to)) return;
    this.view(this.position - w * 0.1, this.position + w * 0.9);
  }

  #x(t) { return ((t - this.from) / (this.to - this.from)) * this.c.clientWidth; }
  #time(e) { const r = this.c.getBoundingClientRect(); return Math.max(0, Math.min(this.duration, this.from + ((e.clientX - r.left) / r.width) * (this.to - this.from))); }

  #edge(e) {
    if (!this.loop) return -1;
    const x = e.clientX - this.c.getBoundingClientRect().left, reach = e.pointerType === 'mouse' ? 7 : 22;
    const d = this.loop.map((t) => Math.abs(this.#x(t) - x)), i = d[1] <= d[0] ? 1 : 0;
    return d[i] <= reach ? i : -1;
  }

  #down(e) {
    if (!this.duration || e.button) return;
    this.c.setPointerCapture(e.pointerId);
    this.pointers.set(e.pointerId, e.clientX);
    if (this.pointers.size === 2) { this.drag = null; const [a, b] = this.pointers.values(); this.pinch = { gap: Math.abs(a - b) || 1, from: this.from, to: this.to }; return; }
    const edge = this.#edge(e);
    this.drag = edge >= 0 ? { fixed: this.loop[1 - edge], moved: true } : { fixed: this.#time(e), x: e.clientX, moved: false };
  }

  #move(e) {
    if (!this.pointers.has(e.pointerId)) { this.c.style.cursor = this.#edge(e) >= 0 ? 'ew-resize' : 'text'; return; }
    this.pointers.set(e.pointerId, e.clientX);
    if (this.pinch && this.pointers.size === 2) {
      const [a, b] = this.pointers.values(), r = this.c.getBoundingClientRect(), p = this.pinch;
      const f = p.gap / Math.max(20, Math.abs(a - b)), at = p.from + (((a + b) / 2 - r.left) / r.width) * (p.to - p.from);
      this.view(at - (at - p.from) * f, at + (p.to - at) * f);
      return;
    }
    const d = this.drag;
    if (!d || (!d.moved && Math.abs(e.clientX - d.x) < 5)) return;
    d.moved = true;
    this.on.loop(d.fixed, this.#time(e), e.altKey, false);
  }

  #up(e) {
    if (!this.pointers.delete(e.pointerId)) return;
    if (this.pinch) { if (!this.pointers.size) this.pinch = null; return; }
    const d = this.drag; this.drag = null;
    if (!d || e.type === 'pointercancel') return;
    if (d.moved) this.on.loop(d.fixed, this.#time(e), e.altKey, true);
    else this.on.seek(d.fixed);
  }

  draw() { this.queued ??= requestAnimationFrame(() => { this.queued = null; this.#paint(); }); }

  #paint() {
    const css = getComputedStyle(document.documentElement), col = (n) => css.getPropertyValue(n).trim();
    const fit = (c) => {
      const d = devicePixelRatio || 1, w = c.clientWidth, h = c.clientHeight;
      if (c.width !== Math.round(w * d) || c.height !== Math.round(h * d)) { c.width = Math.round(w * d); c.height = Math.round(h * d); }
      const g = c.getContext('2d'); g.setTransform(d, 0, 0, d, 0, 0); g.clearRect(0, 0, w, h);
      return [g, w, h];
    };
    if (!this.duration || !this.c.clientWidth) return;
    const ink = col('--ink'), wave = col('--wave'), quiet = col('--wave-off'), felt = col('--felt'), wash = col('--felt-wash'), line = col('--line'), soft = col('--soft');
    const bars = (g, from, to, w, top, h, gap) => {
      const mid = top + h / 2, count = Math.floor(w / gap);
      for (let i = 0; i < count; i++) {
        const a = from + (i / count) * (to - from), b = from + ((i + 1) / count) * (to - from);
        let m = 0, r = 0;
        for (let j = Math.floor(a * this.per); j <= Math.floor(b * this.per) && j < this.hi.length; j++) { m = Math.max(m, this.hi[j]); r = Math.max(r, this.rms[j]); }
        const inside = !this.loop || !this.looping || (b > this.loop[0] && a < this.loop[1]);
        const y = Math.max(0.75, (m / this.top) ** 0.7 * h * 0.48), z = (r / this.top) ** 0.7 * h * 0.48;
        g.fillStyle = inside ? wave : quiet; g.globalAlpha = 0.45; g.fillRect(i * gap, mid - y, gap - 1, y * 2);
        g.globalAlpha = 1; g.fillRect(i * gap, mid - z, gap - 1, z * 2);
      }
    };

    const [g, w, h] = fit(this.c), ruler = 26;
    const span = this.to - this.from, step = [0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600].find((s) => (s / span) * w > 74) || 1200;
    if (this.loop) { g.fillStyle = wash; g.fillRect(this.#x(this.loop[0]), ruler, this.#x(this.loop[1]) - this.#x(this.loop[0]), h - ruler); }
    const near = (60 / (this.bpm || 120) / span) * w > 9;
    if (near) for (const b of this.beats) if (b >= this.from && b <= this.to) { g.fillStyle = line; g.fillRect(Math.round(this.#x(b)), ruler, 1, h - ruler); }
    bars(g, this.from, this.to, w, ruler + 6, h - ruler - 12, 3);
    g.font = `500 12px "Instrument Sans", sans-serif`; g.fillStyle = soft; g.textBaseline = 'middle';
    for (let t = Math.ceil(this.from / step) * step; t < this.to; t += step) {
      const x = this.#x(t); g.fillRect(Math.round(x), ruler - 5, 1, 5);
      if (x < w - 40) g.fillText(clock(t, step < 1 ? 2 : 0), x + 4, 11);
    }
    if (this.loop) for (const [i, t] of this.loop.entries()) {
      const x = Math.round(this.#x(t)); g.fillStyle = felt; g.fillRect(x - 1, ruler, 2, h - ruler);
      g.beginPath(); g.roundRect(i ? x - 11 : x - 1, ruler, 12, 26, i ? [0, 0, 0, 4] : [0, 0, 4, 0]); g.fill();
      g.fillStyle = col('--on-felt'); g.fillRect(i ? x - 7 : x + 3, ruler + 8, 1, 10); g.fillRect(i ? x - 4 : x + 6, ruler + 8, 1, 10);
    }
    const x = this.#x(this.position);
    if (x >= -1 && x <= w + 1) { g.fillStyle = ink; g.fillRect(Math.round(x) - 1, ruler - 8, 2, h); g.beginPath(); g.moveTo(x - 6, ruler - 9); g.lineTo(x + 6, ruler - 9); g.lineTo(x, ruler - 1); g.fill(); }

    const [q, mw, mh] = fit(this.m), at = (t) => (t / this.duration) * mw;
    q.fillStyle = col('--view'); q.fillRect(at(this.from), 0, at(this.to) - at(this.from), mh);
    if (this.loop) { q.fillStyle = wash; q.fillRect(at(this.loop[0]), 0, at(this.loop[1]) - at(this.loop[0]), mh); }
    bars(q, 0, this.duration, mw, 0, mh, 2);
    q.fillStyle = ink; q.fillRect(at(this.position) - 1, 0, 2, mh);
  }
}

export function clock(t, digits = 1) {
  const f = 10 ** digits, r = Math.round(t * f) / f, m = Math.floor(r / 60);
  return `${m}:${(r - m * 60).toFixed(digits).padStart(digits ? 3 + digits : 2, '0')}`;
}
export function parseClock(s) {
  const m = String(s).trim().match(/^(?:(\d+):)?(\d+(?:\.\d+)?)$/);
  return m ? (Number(m[1]) || 0) * 60 + Number(m[2]) : NaN;
}
