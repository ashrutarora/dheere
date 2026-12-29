import { FFT } from './fft.js';

const TAPS = 16, PHASES = 256;

/**
 * Plays a recording at any speed and pitch, independently.
 *
 * A phase vocoder with peak-locked phases. Both stereo channels travel through one complex FFT and
 * share the same phase rotation, so the stereo image does not wander. Around note attacks the
 * recording runs at its natural speed for a moment and the difference is made up in the sustained
 * part that follows, which keeps drums and plucked strings sharp at slow speeds.
 */
export class Stretcher {
  constructor(channels, sampleRate, onsets = [], size = 4096) {
    this.src = channels;
    this.length = channels[0].length;
    this.rate = sampleRate;
    this.onsets = onsets;
    this.N = size;
    this.H = size / 4;
    this.fft = new FFT(size);
    this.win = new Float32Array(size);
    for (let i = 0; i < size; i++) this.win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / size);
    const f = () => new Float32Array(size);
    this.xr = f(); this.xi = f(); this.pr = f(); this.pi = f(); this.yr = f(); this.yi = f();
    this.tr = f(); this.ti = f();
    this.mag = new Float32Array(size / 2 + 1);
    this.accL = f(); this.accR = f();
    this.fifo = [new Float32Array(size * 4), new Float32Array(size * 4)];

    this.speed = 1;
    this.pitch = 1;          // frequency ratio
    this.center = 0;         // -1 quietens what sits in the middle of the mix, +1 keeps only that
    this.loop = null;        // [start, end] in samples
    this.loops = 0;
    this.#makeKernel(1);
    this.seek(0);
  }

  seek(sample) {
    this.pos = this.ideal = Math.max(0, Math.min(sample, this.length));
    this.fresh = true;
    this.hold = 0;
    this.accL.fill(0); this.accR.fill(0);
    this.fill = TAPS / 2;    // silent history for the interpolator
    this.read = TAPS / 2;
    this.fifo[0].fill(0); this.fifo[1].fill(0);
    this.ended = false;
    this.skip = this.N / 2;  // the first half window only fades in, so drop it
  }

  setPitch(ratio) {
    if (ratio === this.pitch) return;
    this.pitch = ratio;
    this.#makeKernel(Math.min(1, 1 / ratio));
  }

  /** Where in the recording the sound now leaving `process` comes from. */
  get position() {
    const lag = (this.fill - this.read) * (this.speed / this.pitch);
    let p = this.ideal - lag;
    if (this.loop && p < this.loop[0] && this.ideal >= this.loop[0] && this.loops) p += this.loop[1] - this.loop[0];
    return Math.max(0, Math.min(this.length, p));
  }

  /** Fills the two output arrays. Returns false once the recording is over. */
  process(outL, outR) {
    const r = this.pitch, [fl, fr] = this.fifo, k = this.kernel;
    for (let i = 0; i < outL.length; i++) {
      while (this.read + TAPS / 2 + 1 >= this.fill) {
        if (this.ended) { outL.fill(0, i); outR.fill(0, i); return false; }
        this.#frame();
      }
      const base = Math.floor(this.read);
      if (r === 1 && this.read === base) { outL[i] = fl[base]; outR[i] = fr[base]; }
      else {
        const at = Math.min(PHASES - 1, ((this.read - base) * PHASES) | 0) * TAPS;
        let l = 0, q = 0;
        for (let t = 0; t < TAPS; t++) {
          const w = k[at + t], j = base - TAPS / 2 + 1 + t;
          l += fl[j] * w; q += fr[j] * w;
        }
        outL[i] = l; outR[i] = q;
      }
      this.read += r;
    }
    return true;
  }

  #makeKernel(cut) {
    this.kernel = new Float32Array(PHASES * TAPS);
    for (let p = 0; p < PHASES; p++) {
      let sum = 0;
      for (let t = 0; t < TAPS; t++) {
        const x = t - TAPS / 2 + 1 - (p + 0.5) / PHASES;
        const s = x === 0 ? cut : Math.sin(Math.PI * cut * x) / (Math.PI * x);
        const w = 0.5 + 0.5 * Math.cos((Math.PI * x) / (TAPS / 2 + 0.5));
        sum += this.kernel[p * TAPS + t] = s * w;
      }
      for (let t = 0; t < TAPS; t++) this.kernel[p * TAPS + t] /= sum;
    }
  }

  /** Windowed samples around `centre` into re/im (left/right), faded out from `limit` onwards. */
  #grab(centre, re, im, limit = Infinity) {
    const { N, win, src, length } = this, L = src[0], R = src[1] || src[0];
    const from = Math.round(centre) - N / 2;
    for (let i = 0; i < N; i++) {
      const s = from + i;
      if (s < 0 || s >= length || s >= limit) { re[i] = im[i] = 0; continue; }
      const w = s > limit - 64 ? win[i] * (limit - s) / 64 : win[i];
      re[i] = L[s] * w; im[i] = R[s] * w;
    }
  }

  #nextOnset(after) {
    let lo = 0, hi = this.onsets.length;
    while (lo < hi) { const m = (lo + hi) >> 1; this.onsets[m] > after ? hi = m : lo = m + 1; }
    return lo < this.onsets.length ? this.onsets[lo] : Infinity;
  }

  #frame() {
    const { N, H, fft, xr, xi, pr, pi, yr, yi, tr, ti, mag } = this, half = N / 2;
    const stretch = this.speed / this.pitch;
    const natural = Math.abs(stretch - 1) < 1e-6;
    const ahead = this.#nextOnset(this.pos + 1);

    // Until an attack is reached, keep it out of the window so it does not leak out early.
    this.#grab(this.pos, xr, xi, !natural && stretch < 1 && ahead - this.pos < half ? ahead : Infinity);
    fft.forward(xr, xi);

    if (this.fresh) {
      yr.set(xr); yi.set(xi);
      this.fresh = false;
    } else {
      this.#grab(this.pos - H, pr, pi);
      fft.forward(pr, pi);
      for (let k = 0; k <= half; k++) {
        const m = (N - k) & (N - 1);
        mag[k] = xr[k] * xr[k] + xi[k] * xi[k] + xr[m] * xr[m] + xi[m] * xi[m];
      }
      let start = 0, peak = 0;
      const lock = (end) => {
        // How far the last output frame had turned from the recording at this peak.
        const m = (N - peak) & (N - 1);
        let c = yr[peak] * pr[peak] + yi[peak] * pi[peak] + yr[m] * pr[m] + yi[m] * pi[m];
        let s = yi[peak] * pr[peak] - yr[peak] * pi[peak] - yi[m] * pr[m] + yr[m] * pi[m];
        const g = Math.hypot(c, s);
        if (g > 1e-12) { c /= g; s /= g; } else { c = 1; s = 0; }
        for (let k = start; k < end; k++) {
          const q = (N - k) & (N - 1);
          tr[k] = xr[k] * c - xi[k] * s; ti[k] = xi[k] * c + xr[k] * s;
          if (q !== k) { tr[q] = xr[q] * c + xi[q] * s; ti[q] = xi[q] * c - xr[q] * s; }
        }
      };
      let last = -1;
      for (let k = 0; k <= half; k++) {
        const v = mag[k];
        if (v < (mag[k - 1] ?? 0) || v < (mag[k - 2] ?? 0) || v <= (mag[k + 1] ?? 0) || v <= (mag[k + 2] ?? 0)) continue;
        if (last >= 0) {
          let cut = last;
          for (let j = last; j <= k; j++) if (mag[j] < mag[cut]) cut = j;
          peak = last; lock(cut); start = cut;
        }
        last = k;
      }
      peak = Math.max(0, last); lock(half + 1);
      yr.set(tr); yi.set(ti);
    }

    tr.set(yr); ti.set(yi);
    if (this.center) this.#centre(tr, ti);
    fft.inverse(tr, ti);
    this.#emit(tr, ti);
    this.#advance(stretch, natural);
  }

  /** Quietens or isolates sound that is equal in both channels, usually the lead vocal. */
  #centre(re, im) {
    const N = this.N, lo = Math.round((130 * N) / this.rate), hi = Math.round((9000 * N) / this.rate);
    for (let k = this.center > 0 ? 0 : lo; k <= (this.center > 0 ? N / 2 : hi); k++) {
      const m = (N - k) & (N - 1);
      const lr = (re[k] + re[m]) / 2, li = (im[k] - im[m]) / 2;
      const rr = (im[k] + im[m]) / 2, ri = (re[m] - re[k]) / 2;
      const e = lr * lr + li * li + rr * rr + ri * ri;
      const same = e > 1e-12 ? Math.max(0, (2 * (lr * rr + li * ri)) / e) : 0;
      const s8 = same ** 8;
      const g = this.center < 0 ? 1 - s8 : k < lo || k > hi ? 0 : s8;
      re[k] *= g; im[k] *= g;
      if (m !== k) { re[m] *= g; im[m] *= g; }
    }
  }

  #emit(re, im) {
    const { N, H, win, accL, accR, fifo } = this, g = 1 / (N * 1.5); // squared Hann windows at 75% overlap add up to 1.5
    for (let i = 0; i < N; i++) { accL[i] += re[i] * win[i] * g; accR[i] += im[i] * win[i] * g; }
    if (this.fill + H > fifo[0].length) {
      const keep = Math.floor(this.read) - TAPS;
      for (const f of fifo) f.copyWithin(0, keep, this.fill);
      this.fill -= keep; this.read -= keep;
    }
    if (this.skip >= H) this.skip -= H;
    else {
      fifo[0].set(accL.subarray(0, H), this.fill); fifo[1].set(accR.subarray(0, H), this.fill);
      this.fill += H;
    }
    accL.copyWithin(0, H); accL.fill(0, N - H);
    accR.copyWithin(0, H); accR.fill(0, N - H);
  }

  #advance(stretch, natural) {
    const step = this.H * stretch;
    this.ideal += step;
    if (this.loop && this.ideal >= this.loop[1] && this.loop[1] - this.loop[0] > this.H) {
      this.ideal = this.loop[0] + ((this.ideal - this.loop[1]) % (this.loop[1] - this.loop[0]));
      this.pos = this.ideal; this.fresh = true; this.hold = 0; this.loops++;
      return;
    }
    if (this.ideal >= this.length + this.N / 2) { this.ended = true; return; }
    if (natural) { this.pos = this.ideal; return; }
    if (this.hold > 0) { this.hold--; this.pos += this.H; return; }
    const pull = Math.max(-0.5 * step, Math.min(0.5 * step, (this.ideal - this.pos - step) * 0.3));
    let next = this.pos + step + pull;
    const onset = this.#nextOnset(this.pos + 1);
    if (next >= onset - 1 && Math.abs(onset - this.ideal) < this.N) {
      next = onset; this.fresh = true;
      this.hold = stretch < 1 ? 2 : 0;
    }
    this.pos = next;
  }
}
