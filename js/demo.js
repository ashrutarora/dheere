import { encodeWav } from './wav.js';

/** A short original tune, made from scratch so there is something to try without a file. */
export function demoSong(rate = 44100) {
  const beat = 60 / 96, bars = 12, n = Math.round((bars * 4 * beat + 1.5) * rate);
  const L = new Float32Array(n), R = new Float32Array(n);
  let seed = 7;
  const noise = () => ((seed = (seed * 16807) % 2147483647) / 1073741823.5) - 1;
  const hz = (k) => 440 * 2 ** ((k - 48) / 12);
  const pluck = (at, key, len, gain, pan, soft = 0.5) => {
    const period = rate / hz(key), size = Math.floor(period - 0.5), frac = period - 0.5 - size;
    const line = new Float32Array(size + 1);
    let lp = 0, prev = 0;
    for (let i = 0; i <= size; i++) line[i] = lp += soft * (noise() - lp);
    const from = Math.round(at * rate), end = Math.min(n, from + Math.round(len * rate));
    for (let i = from, p = 0; i < end; i++, p = (p + 1) % (size + 1)) {
      const a = line[p], b = line[(p + 1) % (size + 1)], v = a * frac + b * (1 - frac);
      line[p] = ((v + prev) / 2) * 0.9965; prev = v;
      const g = gain * Math.min(1, (end - i) / (0.03 * rate));
      L[i] += v * g * (1 - pan); R[i] += v * g * (1 + pan);
    }
  };
  const hit = (at, len, f) => { const from = Math.round(at * rate); for (let i = 0; i < len * rate && from + i < n; i++) { const v = f(i / rate); L[from + i] += v; R[from + i] += v; } };
  const kick = (at) => hit(at, 0.25, (t) => 0.55 * Math.exp(-t * 18) * Math.sin(2 * Math.PI * (48 * t + 2.2 * (1 - Math.exp(-t * 40)))));
  const hat = (at, g) => { let last = 0; hit(at, 0.06, (t) => { const v = noise(), h = v - last; last = v; return g * h * Math.exp(-t * 90); }); };
  const chords = [[36, 39, 43, 48], [32, 36, 39, 44], [39, 43, 46, 51], [34, 38, 41, 46]], bass = [12, 8, 15, 10];
  const lead = [[0, 60], [1, 63], [1.5, 62], [2, 60], [3, 58], [4, 56], [5, 60], [6, 55], [8, 58], [9, 55], [9.5, 58], [10, 63], [12, 62], [13, 58], [14, 53], [15, 55]];
  for (let bar = 0; bar < bars; bar++) {
    const t = bar * 4 * beat, c = chords[bar % 4];
    [0, 1, 2, 3, 2, 1, 2, 3].forEach((s, i) => pluck(t + (i * beat) / 2, c[s], 1.6, 0.2, i % 2 ? 0.7 : -0.7));
    [0, 1.5, 2, 3.5].forEach((b) => pluck(t + b * beat, bass[bar % 4], beat, 0.55, 0, 0.12));
    if (bar >= 2) { kick(t); kick(t + 2 * beat); for (let i = 0; i < 8; i++) hat(t + (i * beat) / 2, i % 2 ? 0.035 : 0.06); }
  }
  for (let pass = 1; pass < bars / 4; pass++) lead.forEach(([b, k], i) => pluck((pass * 16 + b) * beat, k, ((lead[i + 1]?.[0] ?? 16) - b) * beat, 0.42, 0, 0.8));
  let top = 0;
  for (let i = 0; i < n; i++) top = Math.max(top, Math.abs(L[i]), Math.abs(R[i]));
  for (let i = 0; i < n; i++) { L[i] *= 0.85 / top; R[i] *= 0.85 / top; }
  return new Blob([encodeWav([L, R], rate)], { type: 'audio/wav' });
}
