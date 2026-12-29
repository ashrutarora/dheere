import { Stretcher } from './stretch.js';

class Player extends AudioWorkletProcessor {
  constructor() {
    super();
    this.on = false; this.gain = 0; this.tick = 0; this.startAt = 0;
    this.port.onmessage = ({ data: m }) => {
      if (m.load) {
        const old = this.s;
        this.s = new Stretcher(m.load, sampleRate);
        if (old) { this.s.speed = old.speed; this.s.setPitch(old.pitch); this.s.center = old.center; }
        this.on = false; this.gain = 0;
      }
      const s = this.s;
      if (!s) return;
      if (m.onsets) s.onsets = m.onsets;
      if ('loop' in m) s.loop = m.loop;
      if (m.speed) s.speed = m.speed;
      if (m.pitch) s.setPitch(m.pitch);
      if ('center' in m) s.center = m.center;
      if ('seek' in m) { s.seek(m.seek); s.loops = 0; this.gain = 0; this.tell(); }
      if ('play' in m) { this.on = m.play; this.startAt = m.at || 0; }
    };
  }

  tell(ended = false) {
    this.port.postMessage({ position: this.s.position, loops: this.s.loops, ended });
  }

  process(_, [out]) {
    const L = out[0], R = out[1] || (this.spare ??= new Float32Array(128));
    if (!this.s || currentTime < this.startAt || (!this.on && this.gain === 0)) return true;
    const more = this.s.process(L, R), to = this.on ? 1 : 0;
    for (let i = 0; i < L.length; i++) { // short fades so starting and stopping never click
      this.gain += Math.max(-0.004, Math.min(0.004, to - this.gain));
      L[i] *= this.gain; R[i] *= this.gain;
    }
    if (!more && this.on) { this.on = false; this.gain = 0; this.tell(true); }
    else if (++this.tick % 8 === 0) this.tell();
    return true;
  }
}
registerProcessor('player', Player);
