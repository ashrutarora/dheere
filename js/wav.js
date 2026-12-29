/** 16-bit WAV file from float channels. */
export function encodeWav(channels, rate) {
  const n = channels[0].length, c = channels.length, buf = new ArrayBuffer(44 + n * c * 2), v = new DataView(buf);
  const text = (at, s) => [...s].forEach((ch, i) => v.setUint8(at + i, ch.charCodeAt(0)));
  text(0, 'RIFF'); v.setUint32(4, 36 + n * c * 2, true); text(8, 'WAVEfmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, c, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * c * 2, true); v.setUint16(32, c * 2, true); v.setUint16(34, 16, true);
  text(36, 'data'); v.setUint32(40, n * c * 2, true);
  for (let i = 0, at = 44; i < n; i++) for (let ch = 0; ch < c; ch++, at += 2) v.setInt16(at, Math.max(-1, Math.min(1, channels[ch][i])) * 32767, true);
  return buf;
}
