import { findBeats, findOnsets, novelty } from './analyse.js';
import { Stretcher } from './stretch.js';
import { encodeWav } from './wav.js';

onmessage = ({ data: m }) => {
  if (m.analyse) {
    const nov = novelty(m.analyse);
    postMessage({ job: m.job, onsets: findOnsets(m.analyse, m.rate, nov), tempo: findBeats(nov, m.rate) });
  }
  if (m.render) {
    const { channels, rate, onsets, speed, pitch, center, from, to } = m.render;
    const cut = channels.map((c) => c.slice(from, to));
    const s = new Stretcher(cut, rate, onsets.filter((o) => o >= from && o < to).map((o) => o - from));
    s.speed = speed; s.setPitch(pitch); s.center = center;
    const n = Math.round((to - from) / speed), L = new Float32Array(n), R = new Float32Array(n);
    const BLOCK = 65536;
    for (let i = 0; i < n; i += BLOCK) {
      s.process(L.subarray(i, i + BLOCK), R.subarray(i, i + BLOCK));
      postMessage({ job: m.job, progress: Math.min(1, (i + BLOCK) / n) });
    }
    const wav = encodeWav([L, R], rate);
    postMessage({ job: m.job, wav }, [wav]);
  }
};
