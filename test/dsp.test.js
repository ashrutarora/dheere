import test from 'node:test';
import assert from 'node:assert/strict';
import { FFT } from '../js/fft.js';
import { Stretcher } from '../js/stretch.js';
import { findBeats, findOnsets, keyName, keysAt, nameChord, novelty } from '../js/analyse.js';
import { encodeWav } from '../js/wav.js';

const RATE = 44100;
const make = (sec, f) => Float32Array.from({ length: Math.round(sec * RATE) }, (_, i) => f(i / RATE, i));
const tone = (hz, sec = 3, a = 0.4) => make(sec, (t) => a * Math.sin(2 * Math.PI * hz * t));

function render(ch, { speed = 1, pitch = 1, onsets = [], center = 0, sec, loop } = {}) {
  const s = new Stretcher(ch, RATE, onsets);
  s.speed = speed; s.setPitch(pitch); s.center = center; s.loop = loop ?? null;
  const max = Math.round((sec ?? ch[0].length / RATE / speed + 0.5) * RATE);
  const L = new Float32Array(max), R = new Float32Array(max);
  let n = 0;
  const l = new Float32Array(128), r = new Float32Array(128);
  while (n + 128 <= max) { const more = s.process(l, r); L.set(l, n); R.set(r, n); n += 128; if (!more) break; }
  return { L: L.subarray(0, n), R: R.subarray(0, n), s };
}
const rms = (x, a = 0, b = x.length) => { let s = 0; for (let i = a; i < b; i++) s += x[i] ** 2; return Math.sqrt(s / (b - a)); };
function pitchOf(x) { // strongest frequency, refined between bins
  const n = 32768, f = new FFT(n), re = new Float32Array(n), im = new Float32Array(n), at = (x.length - n) >> 1;
  for (let i = 0; i < n; i++) re[i] = x[at + i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n));
  f.forward(re, im);
  const m = (k) => Math.log(Math.hypot(re[k], im[k]) + 1e-12);
  let k = 1; for (let i = 2; i < n / 2; i++) if (m(i) > m(k)) k = i;
  const d = (m(k + 1) - m(k - 1)) / (2 * (2 * m(k) - m(k - 1) - m(k + 1)));
  let e = 0, p = 0; for (let i = 1; i < n / 2; i++) { const q = re[i] ** 2 + im[i] ** 2; e += q; if (Math.abs(i - k) <= 4) p += q; }
  return { hz: ((k + d) * RATE) / n, purity: p / e };
}

test('normal speed and pitch returns the recording unchanged', () => {
  const x = make(2, (t) => 0.3 * Math.sin(2 * Math.PI * 220 * t) + 0.2 * Math.sin(2 * Math.PI * 1333 * t));
  const { L } = render([x, x]);
  let worst = 0;
  for (let i = 4096; i < RATE; i++) worst = Math.max(worst, Math.abs(L[i] - x[i]));
  assert.ok(worst < 1e-4, `off by ${worst}`);
});

for (const speed of [0.25, 0.5, 0.75, 1.25]) test(`speed ${speed} keeps pitch, level and purity, and has the right length`, () => {
  const x = tone(440), { L } = render([x, x], { speed });
  const { hz, purity } = pitchOf(L);
  assert.ok(Math.abs(1200 * Math.log2(hz / 440)) < 1, `${hz} Hz`);
  assert.ok(purity > 0.999, `purity ${purity}`);
  const mid = L.length >> 1;
  assert.ok(Math.abs(rms(L, mid - 20000, mid + 20000) / (0.4 / Math.SQRT2) - 1) < 0.03);
  const end = L.findLastIndex((v) => Math.abs(v) > 0.05) / RATE;
  assert.ok(Math.abs(end - 3 / speed) < 0.12, `lasted ${end}`);
});

for (const semis of [-12, -5, 1, 7, 12]) test(`pitch ${semis} semitones is in tune and keeps the length`, () => {
  const x = tone(440), { L } = render([x, x], { pitch: 2 ** (semis / 12) });
  const { hz, purity } = pitchOf(L);
  assert.ok(Math.abs(1200 * Math.log2(hz / 440) - semis * 100) < 1, `${hz} Hz`);
  assert.ok(purity > 0.995, `purity ${purity}`);
  const end = L.findLastIndex((v) => Math.abs(v) > 0.05) / RATE;
  assert.ok(Math.abs(end - 3) < 0.12, `lasted ${end}`);
});

test('attacks stay sharp at half speed, with no echo before or doubling after', () => {
  const hits = [0.5, 1, 1.5, 2, 2.5];
  const x = make(3, (t) => hits.reduce((s, h) => s + (t >= h ? 0.7 * Math.exp(-(t - h) * 60) * Math.sin(2 * Math.PI * 900 * (t - h)) : 0), 0));
  const onsets = findOnsets(x, RATE);
  assert.equal(onsets.length, 5);
  onsets.forEach((o, i) => assert.ok(Math.abs(o / RATE - hits[i]) < 0.004, `onset ${o / RATE}`));
  const { L } = render([x, x], { speed: 0.5, onsets });
  for (const h of hits.slice(0, 4)) {
    const at = Math.round(h * 2 * RATE);
    let peak = 0, where = 0;
    for (let i = at - 3000; i < at + 5000; i++) if (Math.abs(L[i]) > peak) { peak = Math.abs(L[i]); where = i; }
    assert.ok(Math.abs(where - at) < 0.03 * RATE, `hit moved ${(where - at) / RATE}s`);
    assert.ok(peak > 0.5, `peak fell to ${peak}`);
    assert.ok(rms(L, where - 1600, where - 300) < 0.02 * peak, 'early echo');
    let second = 0; for (let i = where + 3500; i < where + 8000; i++) second = Math.max(second, Math.abs(L[i]));
    assert.ok(second < 0.12 * peak, `doubled at ${second / peak}`);
  }
});

test('a loop repeats, counts, and reports a position inside itself', () => {
  const x = tone(330, 4), loop = [RATE, 2 * RATE], s = new Stretcher([x, x], RATE);
  s.loop = loop; s.seek(RATE); s.speed = 0.8;
  const l = new Float32Array(128), r = new Float32Array(128);
  for (let i = 0; i < (RATE * 6) / 128; i++) {
    assert.ok(s.process(l, r));
    assert.ok(s.position >= loop[0] - 4200 && s.position <= loop[1] + 1100, `at ${s.position}`);
  }
  assert.equal(s.loops, 4);
});

test('stereo sides stay apart, and centre controls act only on the centre', () => {
  const v = tone(500, 2), g = tone(1500, 2);
  const L = v.map((a, i) => a + g[i]), R = v.map((a, i) => a - g[i]);
  const plain = render([L, R], { speed: 0.7 });
  const mid = plain.L.map((a, i) => (a + plain.R[i]) / 2), side = plain.L.map((a, i) => (a - plain.R[i]) / 2);
  assert.ok(Math.abs(pitchOf(mid).hz - 500) < 1 && pitchOf(mid).purity > 0.999);
  assert.ok(Math.abs(pitchOf(side).hz - 1500) < 1 && pitchOf(side).purity > 0.999);
  assert.ok(Math.abs(pitchOf(render([L, R], { center: -1 }).L).hz - 1500) < 1);
  assert.ok(pitchOf(render([L, R], { center: -1 }).L).purity > 0.99);
  assert.ok(Math.abs(pitchOf(render([L, R], { center: 1 }).L).hz - 500) < 1);
});

for (const bpm of [72, 96, 120, 143]) test(`finds ${bpm} beats a minute`, () => {
  const p = 60 / bpm;
  let seed = 1; const noise = () => ((seed = (seed * 16807) % 2147483647) / 1073741823.5) - 1;
  const x = make(20, (t) => { const d = t % p, e = t % (p / 2); return 0.8 * Math.exp(-d * 30) * Math.sin(2 * Math.PI * 70 * d) + 0.15 * Math.exp(-e * 90) * noise(); });
  const b = findBeats(novelty(x), RATE);
  assert.ok(Math.abs(b.bpm - bpm) < 0.7, `${b.bpm}`);
  const off = b.beats.slice(2, -2).map((t) => Math.abs(((t + p / 2) % p) - p / 2));
  assert.ok(Math.max(...off) < 0.04, `beat off by ${Math.max(...off)}`);
});

test('silence has no beat, no notes and no chord', () => {
  const x = new Float32Array(RATE * 6);
  assert.equal(findBeats(novelty(x), RATE), null);
  assert.equal(findOnsets(x, RATE).length, 0);
  assert.equal(nameChord(keysAt(x, RATE, RATE)), '');
});

const chord = (...keys) => make(1, (t) => keys.reduce((s, k) => { const f = 440 * 2 ** ((k - 48) / 12); for (let h = 1; h <= 6; h++) s += (0.15 / h ** 1.3) * Math.sin(2 * Math.PI * f * h * t); return s; }, 0));
for (const [name, ...keys] of [['C', 39, 43, 46], ['Am', 36, 39, 43], ['G7', 34, 38, 41, 44], ['Dm', 29, 32, 36], ['Em7', 31, 34, 38, 41]]) test(`names ${name} and lights its keys`, () => {
  const k = keysAt(chord(...keys), RATE, RATE / 2);
  for (const n of keys) assert.ok(k[n] > 0.18, `${keyName(n)} is dark`);
  assert.equal(nameChord(k), name);
});

test('single notes light one key across the piano', () => {
  for (const key of [19, 27, 36, 48, 60, 72]) {
    const k = keysAt(chord(key), RATE, RATE / 2);
    assert.equal(k.indexOf(Math.max(...k)), key);
    assert.ok([...k].filter((v) => v > 0.3).length === 1, `${keyName(key)}: ${[...k].flatMap((v, i) => (v > 0.3 ? keyName(i) : []))}`);
  }
});

test('key names and WAV header', () => {
  assert.deepEqual([keyName(0), keyName(39), keyName(48), keyName(87)], ['A0', 'C4', 'A4', 'C8']);
  const v = new DataView(encodeWav([new Float32Array(10), new Float32Array(10)], 48000));
  assert.equal(v.byteLength, 84); assert.equal(v.getUint32(24, true), 48000); assert.equal(v.getUint16(22, true), 2);
});

test('runs far faster than real time', () => {
  const x = tone(440, 20), t = performance.now();
  render([x, x], { speed: 0.5, pitch: 1.1 });
  const ratio = 40000 / (performance.now() - t);
  assert.ok(ratio > 10, `only ${ratio.toFixed(1)}x`);
});
