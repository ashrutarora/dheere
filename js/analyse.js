import { FFT } from './fft.js';

const SIZE = 1024, HOP = 512;

export function mono(channels) {
  if (channels.length === 1) return channels[0];
  const [l, r] = channels, out = new Float32Array(l.length);
  for (let i = 0; i < l.length; i++) out[i] = (l[i] + r[i]) / 2;
  return out;
}

/** How much new sound appears at each step of the recording. `.bass` favours kick drums and bass notes. */
export function novelty(x) {
  const fft = new FFT(SIZE), frames = Math.max(0, Math.floor((x.length - SIZE) / HOP) + 1);
  const out = new Float32Array(frames), bass = (out.bass = new Float32Array(frames)), win = new Float32Array(SIZE);
  for (let i = 0; i < SIZE; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / SIZE);
  const re = new Float32Array(SIZE), im = new Float32Array(SIZE);
  let prev = new Float32Array(SIZE / 2), cur = new Float32Array(SIZE / 2);
  for (let f = 0; f < frames; f++) {
    for (let i = 0; i < SIZE; i++) { re[i] = x[f * HOP + i] * win[i]; im[i] = 0; }
    fft.forward(re, im);
    let flux = 0, low = 0;
    for (let k = 1; k < SIZE / 2; k++) {
      cur[k] = Math.log1p(20 * Math.hypot(re[k], im[k]) / 16);
      const d = cur[k] - prev[k];
      if (d > 0) { flux += d; low += d / (1 + (k / 6) ** 2); }
    }
    out[f] = f ? flux : 0; bass[f] = f ? low : 0;
    [prev, cur] = [cur, prev];
  }
  return out;
}

/** Sample positions where notes or drum hits start. */
export function findOnsets(x, rate, nov = novelty(x)) {
  const out = [], w = 10;
  let max = 0;
  for (const v of nov) max = Math.max(max, v);
  for (let f = 1; f < nov.length - 1; f++) {
    const v = nov[f];
    if (v < nov[f - 1] || v <= nov[f + 1] || v < max * 0.08) continue;
    let sum = 0, n = 0;
    for (let j = Math.max(0, f - w); j <= Math.min(nov.length - 1, f + w); j++) { sum += nov[j]; n++; }
    if (v < (sum / n) * 1.8) continue;
    // The hop is too coarse to place an attack, so find the steepest energy rise nearby.
    const a = Math.max(64, f * HOP - HOP), b = Math.min(x.length - 64, f * HOP + SIZE);
    let at = a, best = -1;
    for (let s = a; s < b; s += 16) {
      let before = 1e-6, after = 1e-6;
      for (let i = 1; i <= 64; i++) { before += x[s - i] ** 2; after += x[s + i - 1] ** 2; }
      const rise = (after - before) * Math.min(20, after / before);
      if (rise > best) { best = rise; at = s; }
    }
    at = Math.max(0, at - 32);
    if (!out.length || at - out.at(-1) > rate * 0.06) out.push(at);
  }
  return out;
}

/** Tempo and beat positions (in seconds). Returns null when there is no steady pulse to find. */
export function findBeats(nov, rate) {
  const fps = rate / HOP, n = nov.length;
  if (n < fps * 4) return null;
  const env = new Float32Array(n), w = Math.round(fps * 0.4);
  if (nov.bass) {
    const avg = (a) => a.reduce((s, v) => s + v, 0) / n || 1, a = avg(nov), b = avg(nov.bass);
    nov = nov.map((v, i) => (0.35 * v) / a + nov.bass[i] / b);
  }
  let run = 0;
  for (let i = 0; i < n + w; i++) {
    if (i < n) run += nov[i];
    if (i - 2 * w - 1 >= 0) run -= nov[i - 2 * w - 1];
    if (i - w >= 0 && i - w < n) env[i - w] = Math.max(0, nov[i - w] - run / (2 * w + 1));
  }
  let sd = 0;
  for (const v of env) sd += v * v;
  sd = Math.sqrt(sd / n);
  if (!(sd > 1e-6)) return null;
  for (let i = 0; i < n; i++) env[i] /= sd;

  const lo = Math.floor((fps * 60) / 220), hi = Math.ceil((fps * 60) / 50);
  const ac = new Float32Array(hi * 2 + 2);
  for (let lag = lo; lag < ac.length && lag < n; lag++) {
    let s = 0;
    for (let i = lag; i < n; i++) s += env[i] * env[i - lag];
    ac[lag] = s / (n - lag);
  }
  let lag = 0, best = 0;
  for (let l = lo; l <= hi; l++) {
    const score = (ac[l] + 0.5 * Math.max(ac[2 * l], ac[2 * l - 1], ac[2 * l + 1])) * Math.exp(-0.5 * (Math.log2((60 * fps) / l / 110) / 0.9) ** 2);
    if (score > best) { best = score; lag = l; }
  }
  // When every other beat is much weaker, the true beat is the slower one.
  for (const l of [2 * lag - 1, 2 * lag, 2 * lag + 1]) if (l <= hi && ac[l] > 1.2 * ac[lag]) { lag = l; break; }
  if (!lag || ac[lag] < 0.12) return null;

  // Dynamic programming: beats like strong onsets, and like being one period apart.
  const score = new Float32Array(n), from = new Int32Array(n).fill(-1);
  for (let i = 0; i < n; i++) {
    let top = 0;
    for (let j = i - 2 * lag; j <= i - Math.round(lag / 2); j++) {
      if (j < 0) continue;
      const v = score[j] - 100 * Math.log((i - j) / lag) ** 2;
      if (v > top) { top = v; from[i] = j; }
    }
    score[i] = env[i] + top;
  }
  let at = n - 1;
  for (let i = Math.max(0, n - 2 * lag); i < n; i++) if (score[i] > score[at]) at = i;
  const beats = [];
  for (; at >= 0; at = from[at]) beats.push((at * HOP + SIZE / 2) / rate);
  beats.reverse();
  if (beats.length < 4) return null;
  // Least-squares slope: far finer than the hop size.
  const m = beats.length, mid = (m - 1) / 2, avg = beats.reduce((a, b) => a + b) / m;
  let num = 0, den = 0;
  beats.forEach((b, i) => { num += (i - mid) * (b - avg); den += (i - mid) ** 2; });
  return { bpm: 60 / (num / den), beats };
}

const HZ = Float64Array.from({ length: 88 }, (_, k) => 440 * 2 ** ((k - 48) / 12));

/**
 * Loudness of each piano key (0 = A0, 87 = C8) around one moment, 0 to 1.
 * Finds the note that explains most of the sound, takes away that note with its overtones, and
 * repeats on what is left. Without the taking away, one bass string looks like a whole chord.
 */
export function keysAt(x, rate, sample, size = 16384) {
  const fft = (keysAt.fft ??= new FFT(size)), re = new Float32Array(size), im = new Float32Array(size);
  const from = Math.round(sample) - size / 2, out = new Float32Array(88);
  for (let i = 0; i < size; i++) re[i] = (x[from + i] || 0) * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / size));
  fft.forward(re, im);
  const mag = new Float32Array(size / 2), bin = size / rate;
  let loud = 0;
  for (let k = 1; k < size / 2; k++) { const m = Math.hypot(re[k], im[k]) * (4 / size); loud = Math.max(loud, m); mag[k] = Math.sqrt(m); }
  if (loud < 1e-3) return out;

  const range = (hz) => { const c = hz * bin, w = Math.max(1, c * 0.02); return [Math.max(1, Math.round(c - w)), Math.min(size / 2 - 1, Math.round(c + w))]; };
  const near = (hz) => { let m = 0; const [a, b] = range(hz); for (let k = a; k <= b; k++) if (mag[k] > m) m = mag[k]; return m; };
  const count = (f) => Math.min(16, Math.floor(Math.min(6000, rate / 2 - 200) / f));
  const parts = (key) => Array.from({ length: Math.max(1, count(HZ[key])) }, (_, h) => near(HZ[key] * (h + 1)));
  let first = 0;
  for (let round = 0; round < 8; round++) {
    let best = 0, pick = -1, partials;
    for (let key = 0; key < 88; key++) {
      const f = HZ[key], p = parts(key);
      if (p[0] < 0.12 * Math.sqrt(loud)) continue; // the note itself has to be there, not just its overtones
      let s = 0;
      for (let h = 0; h < p.length; h++) s += (p[h] * (f + 27)) / ((h + 1) * f + 320);
      if (s > best) { best = s; pick = key; partials = p; }
    }
    first ||= best;
    if (pick < 0 || best < first * 0.3) break;
    out[pick] = Math.max(out[pick], best / first);
    partials.forEach((v, h) => {
      if (!v) return;
      const around = (partials[h - 1] ?? v) + v + (partials[h + 1] ?? v), keep = h ? 1 - Math.min(1, around / 3 / v) : 0;
      const [a, b] = range(HZ[pick] * (h + 1));
      for (let k = Math.max(1, a - 2); k <= Math.min(size / 2 - 1, b + 2); k++) mag[k] *= keep;
    });
  }
  return out;
}

const NAMES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
const SHAPES = [['', [0, 4, 7]], ['m', [0, 3, 7]], ['7', [0, 4, 7, 10]], ['maj7', [0, 4, 7, 11]], ['m7', [0, 3, 7, 10]], ['dim', [0, 3, 6]], ['sus4', [0, 5, 7]], ['5', [0, 7]]];

export const keyName = (key) => NAMES[(key + 9) % 12] + Math.floor((key + 9) / 12);

/** Best-fitting chord name for a set of key loudnesses, or '' when nothing fits well. */
export function nameChord(keys) {
  const pc = new Float32Array(12);
  let bass = -1;
  keys.forEach((v, k) => { if (v) { pc[(k + 9) % 12] += v; if (bass < 0 && v > 0.3) bass = (k + 9) % 12; } });
  const total = Math.hypot(...pc);
  if (!total || pc.filter((v) => v > 0.12 * total).length < 2) return '';
  let best = 0, name = '';
  for (let root = 0; root < 12; root++) for (const [suffix, notes] of SHAPES) {
    let dot = 0;
    for (const n of notes) dot += pc[(root + n) % 12];
    const s = dot / (total * Math.sqrt(notes.length)) + (root === bass ? 0.06 : 0);
    if (s > best) { best = s; name = NAMES[root] + suffix; }
  }
  return best > 0.78 ? name : '';
}
