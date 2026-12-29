import { keyName, keysAt, mono, nameChord } from './analyse.js';
import { store } from './store.js';
import { clock, parseClock, Wave } from './wave.js';

const $ = (id) => document.getElementById(id), all = (q) => [...document.querySelectorAll(q)];
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const icon = (name) => `<svg><use href="#i-${name}"/></svg>`;

let ctx, node, volume, worker, job = 0, song = null, playing = false, position = 0, x = null, rate = 44100;
let onsets = [], tempo = null, repeats = 0, counted = [], opening = 0;
const fresh = () => ({ speed: 100, pitch: 0, cents: 0, loop: null, looping: false, loops: [], bpmScale: 1 });
let st = fresh();

const wave = new Wave($('wave'), $('mini'), {
  seek: (t) => seek(t),
  loop: (a, b, free, done) => setLoop(a, b, { snap: $('snap').checked && !free, done }),
});

// ---------- sound

async function audio() {
  if (!ctx) {
    if (!window.AudioContext || !window.AudioWorkletNode) throw new Error('This browser is too old to play audio this way. Try a current Chrome, Safari, Edge or Firefox.');
    ctx = new AudioContext({ latencyHint: 'playback' });
    rate = ctx.sampleRate;
    await ctx.audioWorklet.addModule('js/worklet.js');
    node = new AudioWorkletNode(ctx, 'player', { numberOfInputs: 0, outputChannelCount: [2] });
    volume = ctx.createGain();
    node.connect(volume).connect(ctx.destination);
    node.port.onmessage = ({ data: m }) => {
      position = m.position / rate;
      if (m.loops > repeats) { repeats = m.loops; repeated(); }
      if (m.ended) setPlaying(false);
      show();
    };
    setVolume();
  }
}
const setVolume = () => { if (volume) volume.gain.value = ($('volume').value / 100) ** 2 * 1.1; fillRange($('volume'), 0); };
const send = (m) => node?.port.postMessage(m);
const ratio = () => 2 ** ((st.pitch + st.cents / 100) / 12);
const loopNow = () => (st.looping && st.loop ? st.loop.map((t) => Math.round(t * rate)) : null);

async function play() {
  if (!song || playing) return;
  await ctx.resume();
  let start = position;
  if (st.looping && st.loop && (position < st.loop[0] - 0.05 || position >= st.loop[1] - 0.02)) start = st.loop[0];
  else if (position >= wave.duration - 0.05) start = 0;
  if (start !== position) seek(start);
  let at = 0;
  if ($('count').checked) {
    const gap = 60 / (bpm() || 100) / (st.speed / 100);
    at = ctx.currentTime + 0.1 + 4 * gap;
    for (let i = 0; i < 4; i++) counted.push(click(ctx.currentTime + 0.1 + i * gap, i ? 1000 : 1500));
  }
  send({ play: true, at });
  setPlaying(true);
}
function pause() { send({ play: false }); counted.forEach((o) => { try { o.stop(); } catch { /* already finished */ } }); counted = []; setPlaying(false); }
function setPlaying(v) {
  playing = v;
  $('play').innerHTML = icon(v ? 'pause' : 'play'); $('play').setAttribute('aria-label', v ? 'Pause' : 'Play');
  navigator.mediaSession && (navigator.mediaSession.playbackState = v ? 'playing' : 'paused');
  if (!v) show();
}
function click(at, hz, len = 0.05, level = 0.4, type = 'sine') {
  const o = ctx.createOscillator(), g = ctx.createGain();
  o.type = type; o.frequency.value = hz; g.gain.setValueAtTime(0.0001, at); g.gain.exponentialRampToValueAtTime(level, at + 0.004); g.gain.exponentialRampToValueAtTime(0.0001, at + len);
  o.connect(g).connect(ctx.destination); o.start(at); o.stop(at + len + 0.02);
  return o;
}
function seek(t) { position = clamp(t, 0, wave.duration); repeats = 0; send({ seek: Math.round(position * rate) }); wave.position = position; wave.follow(); show(); }

function repeated() {
  if (!$('train').checked) return;
  const every = clamp(+$('t-every').value || 1, 1, 20), to = clamp(+$('t-to').value || 100, 25, 150);
  if (repeats % every || st.speed >= to) return;
  setSpeed(Math.min(to, st.speed + clamp(+$('t-step').value || 5, 1, 25)));
  toast(st.speed >= to ? `${st.speed}%. That is your target speed.` : `${st.speed}% now`);
}

// ---------- settings

function fillRange(el, zero) {
  const f = (v) => ((v - el.min) / (el.max - el.min)) * 100, a = f(zero ?? el.min), b = f(el.value), len = Math.abs(b - a), at = Math.min(a, b);
  el.style.setProperty('--len', `${len}%`); el.style.setProperty('--at', len >= 100 ? '0' : `${(at / (100 - len)) * 100}%`);
}
function setSpeed(v) {
  st.speed = clamp(Math.round(v), 25, 150);
  $('speed').value = st.speed; $('speed-out').value = `${st.speed}%`; fillRange($('speed'), 100);
  all('[data-speed]').forEach((b) => b.setAttribute('aria-pressed', +b.dataset.speed === st.speed));
  send({ speed: st.speed / 100 }); showTempo(); remember();
}
function setPitch(semis, cents = st.cents) {
  st.pitch = clamp(Math.round(semis), -12, 12); st.cents = clamp(Math.round(cents) || 0, -50, 50);
  $('pitch').value = st.pitch; $('cents').value = st.cents; fillRange($('pitch'), 0);
  const n = Math.abs(st.pitch);
  $('pitch-out').value = n ? `${n} ${n > 1 ? 'semitones' : 'semitone'} ${st.pitch > 0 ? 'up' : 'down'}` : st.cents ? `${st.cents > 0 ? '+' : '−'}${Math.abs(st.cents)} cents` : 'As recorded';
  send({ pitch: ratio() }); remember();
}
function setCenter(v) { all('[data-center]').forEach((b) => b.setAttribute('aria-pressed', +b.dataset.center === v)); send({ center: v }); st.center = v; }

const bpm = () => (tempo ? tempo.bpm * st.bpmScale : 0);
function beatTimes() {
  if (!tempo) return [];
  const b = tempo.beats;
  if (st.bpmScale === 2) return b.flatMap((t, i) => (i + 1 < b.length ? [t, (t + b[i + 1]) / 2] : [t]));
  if (st.bpmScale === 0.5) return b.filter((_, i) => i % 2 === 0);
  return b;
}
function showTempo(finding) {
  $('bpm').value = finding ? 'Finding the beat' : tempo ? `${Math.round(bpm())} bpm${st.speed !== 100 ? `, now ${Math.round((bpm() * st.speed) / 100)}` : ''}` : 'No steady beat found';
  all('[data-bpm]').forEach((b) => { b.hidden = !tempo; b.disabled = st.bpmScale * b.dataset.bpm > 2 || st.bpmScale * b.dataset.bpm < 0.5; });
  $('snap').disabled = !tempo && !finding;
  wave.beats = beatTimes(); wave.bpm = bpm(); wave.draw();
}
const nearestBeat = (t) => {
  const b = wave.beats; let best = t, d = 60 / (bpm() || 60) / 1.9;
  for (const v of b) if (Math.abs(v - t) < d) { d = Math.abs(v - t); best = v; }
  return best;
};

function setLoop(a, b, { snap = false, done = true } = {}) {
  if (snap) { a = nearestBeat(a); b = nearestBeat(b); }
  [a, b] = [clamp(Math.min(a, b), 0, wave.duration), clamp(Math.max(a, b), 0, wave.duration)];
  if (b - a < 0.1) { if (snap && done) return setLoop(a, a + 60 / (bpm() || 60)); if (b - a < 0.05) return; }
  st.loop = [a, b]; st.looping = true; showLoop();
  if (!done) return;
  repeats = 0; send({ loop: loopNow() });
  if (position < a || position >= b) seek(a);
  remember();
}
function clearLoop() { st.loop = null; st.looping = false; send({ loop: null }); showLoop(); remember(); }
function toggleLoop() {
  if (!st.loop) return toast('Drag across the waveform to choose a loop first');
  st.looping = !st.looping; send({ loop: loopNow() }); showLoop(); remember();
  if (st.looping && (position < st.loop[0] || position >= st.loop[1])) seek(st.loop[0]);
}
function showLoop() {
  wave.loop = st.loop; wave.looping = st.looping; wave.draw();
  $('loop').setAttribute('aria-pressed', st.looping);
  for (const [i, id] of ['from', 'to'].entries()) if (document.activeElement !== $(id)) $(id).value = st.loop ? clock(st.loop[i], 2) : '';
  $('hint').classList.toggle('gone', !!st.loop);
  $('keep').disabled = !st.loop || st.loops.some(same);
  $('export').lastElementChild.textContent = st.looping ? 'Save loop as WAV' : 'Save song as WAV';
  all('#loops li').forEach((li, i) => li.classList.toggle('on', !!st.loops[i] && same(st.loops[i])));
}
const same = (l) => st.loop && Math.abs(l.a - st.loop[0]) < 0.01 && Math.abs(l.b - st.loop[1]) < 0.01;

function listLoops() {
  $('loops').replaceChildren(...st.loops.map((l) => {
    const li = document.createElement('li'), name = document.createElement('input'), go = document.createElement('button'), kill = document.createElement('button');
    name.value = l.name; name.setAttribute('aria-label', 'Loop name'); name.oninput = () => { l.name = name.value; remember(); };
    go.className = 'go'; go.textContent = `${clock(l.a, 0)} at ${l.speed}%`; go.setAttribute('aria-label', `Practise ${l.name}`);
    go.onclick = () => { setSpeed(l.speed); setLoop(l.a, l.b); seek(l.a); fit(); };
    kill.className = 'kill'; kill.innerHTML = icon('x'); kill.setAttribute('aria-label', `Remove ${l.name}`);
    kill.onclick = () => { st.loops.splice(st.loops.indexOf(l), 1); listLoops(); remember(); };
    li.append(name, go, kill); return li;
  }));
  showLoop();
}
function keepLoop() {
  if (!st.loop || st.loops.some(same)) return;
  let n = st.loops.length + 1; while (st.loops.some((l) => l.name === `Loop ${n}`)) n++;
  st.loops.push({ name: `Loop ${n}`, a: st.loop[0], b: st.loop[1], speed: st.speed });
  st.loops.sort((p, q) => p.a - q.a); listLoops(); remember();
}
function fit() {
  if (st.loop && !(wave.from > 0 && Math.abs(wave.to - wave.from - (st.loop[1] - st.loop[0]) * 1.3) < 0.1)) { const pad = (st.loop[1] - st.loop[0]) * 0.15; wave.view(st.loop[0] - pad, st.loop[1] + pad); }
  else wave.view(0, wave.duration);
}

// ---------- notes

const piano = [];
for (let k = 0; k < 88; k++) {
  const b = document.createElement('button'), name = keyName(k);
  b.className = /[#b]/.test(name) ? 'black' : ''; b.tabIndex = -1; b.setAttribute('aria-label', name);
  if (/^C\d/.test(name)) b.textContent = name;
  b.onclick = async () => { await audio(); await ctx.resume(); click(ctx.currentTime, 440 * 2 ** ((k - 48) / 12), 1.4, 0.35, 'triangle'); };
  piano.push(b);
}
$('piano').append(...piano);
const middle = () => { const s = $('piano').parentElement; s.scrollLeft = (s.scrollWidth - s.clientWidth) * 0.45; };
let lastNotes = 0;
function showNotes(force) {
  const now = performance.now();
  if (!x || (!force && now - lastNotes < 90)) return;
  lastNotes = now;
  const keys = keysAt(x, rate, position * rate), shift = st.pitch, on = [];
  piano.forEach((b, k) => { const v = keys[k - shift] || 0; b.style.setProperty('--v', v ? (0.35 + 0.65 * v).toFixed(2) : 0); if (v > 0.25) on.push(keyName(k)); });
  $('notes').textContent = on.slice(0, 8).join('  ');
  const moved = Float32Array.from(keys, (_, k) => keys[k - shift] || 0);
  $('chord').value = nameChord(moved);
}
function show() {
  wave.position = position; if (playing) wave.follow(); wave.draw();
  $('time').value = clock(position); showNotes(!playing);
}

// ---------- files

async function openSong(blob, name, known = false) {
  const turn = ++opening;
  pause(); $('songs').hidePopover?.(); $('problem').textContent = '';
  $('busy-name').textContent = name; document.body.dataset.state = 'busy';
  try {
    await audio();
    let buf;
    const bytes = await blob.arrayBuffer();
    try { buf = await ctx.decodeAudioData(bytes.slice(0)); }
    catch { throw new Error(`Could not read “${name}”. It may be copy-protected or in a format this browser does not know. MP3, M4A and WAV files work everywhere.`); }
    if (turn !== opening) return;
    if (buf.duration < 0.5) throw new Error(`“${name}” is too short to practise.`);
    const ch = Array.from({ length: Math.min(2, buf.numberOfChannels) }, (_, i) => buf.getChannelData(i).slice());
    x = ch.length > 1 ? mono(ch) : ch[0].slice();
    const id = `${name}:${blob.size}`;
    const saved = await store.get(id).catch(() => null);
    song = { id, name, added: saved?.added ?? Date.now() }; songBlob = blob;
    st = { ...fresh(), ...saved?.state }; onsets = []; tempo = null; repeats = 0; position = 0;
    send({ load: ch, loop: null });
    document.body.dataset.state = 'work'; middle();
    $('title').textContent = name.replace(/\.[^.]+$/, ''); document.title = `${$('title').textContent} · Dheere`;
    wave.load(x, rate); setCenter(0); setSpeed(st.speed); setPitch(st.pitch, st.cents); listLoops(); send({ loop: loopNow() });
    seek(st.looping && st.loop ? st.loop[0] : 0); showTempo(true);
    if ('mediaSession' in navigator) navigator.mediaSession.metadata = new MediaMetadata({ title: $('title').textContent, artist: 'Dheere' });
    analyse();
    if (!known) store.add({ ...song, state: structuredClone(st) }, bytes).then(listSongs).catch(noRoom);
  } catch (e) {
    if (turn !== opening) return;
    document.body.dataset.state = song ? 'work' : 'empty';
    song ? toast(e.message, 6000) : ($('problem').textContent = e.message);
  }
}
function analyse() {
  worker ??= new Worker('js/worker.js', { type: 'module' });
  const mine = ++job;
  worker.onmessage = ({ data: m }) => {
    if (m.job !== mine || !m.onsets) return;
    onsets = m.onsets; tempo = m.tempo; send({ onsets }); showTempo();
  };
  worker.postMessage({ analyse: x, rate, job: mine });
}

let timer, songBlob;
const noRoom = () => toast('This browser has no room to keep the song. You can still practise it now.', 6000);
function remember() {
  if (!song) return;
  clearTimeout(timer);
  const entry = { ...song, state: structuredClone(st) };
  timer = setTimeout(() => store.put(entry).catch(() => {}), 400);
}
async function listSongs() {
  const songs = (await store.all().catch(() => [])).sort((a, b) => b.added - a.added);
  $('songs-btn').hidden = !songs.length;
  $('song-list').replaceChildren(...songs.map((s) => {
    const li = document.createElement('li'), go = document.createElement('button'), kill = document.createElement('button');
    go.textContent = s.name.replace(/\.[^.]+$/, ''); go.onclick = async () => { const bytes = await store.file(s.id).catch(() => null); bytes ? openSong(new Blob([bytes]), s.name, true) : toast('That song is no longer stored. Open the file again.'); };
    kill.className = 'kill'; kill.innerHTML = icon('x'); kill.setAttribute('aria-label', `Remove ${s.name}`);
    kill.onclick = async () => { if (song?.id === s.id) clearTimeout(timer); await store.remove(s.id); listSongs(); };
    li.append(go, kill); return li;
  }));
}

async function exportWav() {
  const b = $('export'), label = b.lastElementChild, before = label.textContent, range = loopNow();
  b.disabled = true; label.textContent = 'Preparing';
  const w = new Worker('js/worker.js', { type: 'module' });
  try {
    const buf = await ctx.decodeAudioData(await songBlob.arrayBuffer());
    const channels = Array.from({ length: Math.min(2, buf.numberOfChannels) }, (_, i) => buf.getChannelData(i));
    const wav = await new Promise((ok, no) => {
      w.onerror = () => no(new Error()); w.onmessage = ({ data: m }) => (m.wav ? ok(m.wav) : (label.textContent = `Saving ${Math.round(m.progress * 100)}%`));
      w.postMessage({ render: { channels, rate, onsets, speed: st.speed / 100, pitch: ratio(), center: st.center || 0, from: range?.[0] ?? 0, to: range?.[1] ?? buf.length } });
    });
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([wav], { type: 'audio/wav' }));
    a.download = `${song.name.replace(/\.[^.]+$/, '')} ${st.speed}%.wav`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  } catch { toast('Could not save that. Try a shorter loop.', 5000); }
  w.terminate(); b.disabled = false; label.textContent = before;
}

// ---------- wiring

let toastTimer;
function toast(text, ms = 2500) { $('toast').textContent = text; $('toast').classList.add('on'); clearTimeout(toastTimer); toastTimer = setTimeout(() => $('toast').classList.remove('on'), ms); }
const toggle = () => (playing ? pause() : play());

$('open').onclick = $('open2').onclick = () => $('file').click();
$('file').onchange = (e) => { const f = e.target.files[0]; if (f) openSong(f, f.name); e.target.value = ''; };
$('demo').onclick = async () => { const { demoSong } = await import('./demo.js'); openSong(demoSong(), 'Example tune.wav'); };
$('play').onclick = toggle; $('loop').onclick = toggleLoop; $('keep').onclick = keepLoop; $('export').onclick = exportWav;
$('start').onclick = () => seek(st.looping && st.loop ? st.loop[0] : 0);
$('speed').oninput = (e) => setSpeed(+e.target.value);
$('pitch').oninput = (e) => setPitch(+e.target.value);
$('cents').onchange = (e) => setPitch(st.pitch, +e.target.value);
$('volume').oninput = setVolume;
$('train').onchange = () => { $('train-set').classList.toggle('off', !$('train').checked); if ($('train').checked && !st.looping) toast(st.loop ? 'Turn the loop on to use this' : 'Choose a loop to use this'); };
all('[data-speed]').forEach((b) => (b.onclick = () => setSpeed(+b.dataset.speed)));
all('[data-cents]').forEach((b) => (b.onclick = () => setPitch(st.pitch, st.cents + +b.dataset.cents)));
all('[data-center]').forEach((b) => (b.onclick = () => setCenter(+b.dataset.center)));
all('[data-bpm]').forEach((b) => (b.onclick = () => { st.bpmScale *= +b.dataset.bpm; showTempo(); remember(); }));
all('[data-zoom]').forEach((b) => (b.onclick = () => (b.dataset.zoom === 'fit' ? fit() : wave.zoom(+b.dataset.zoom, position >= wave.from && position <= wave.to ? position : undefined))));
for (const [i, id] of ['from', 'to'].entries()) $(id).onchange = () => {
  const t = parseClock($(id).value), l = st.loop ? [...st.loop] : [0, wave.duration];
  if (!$(id).value.trim()) clearLoop();
  else if (!(t >= 0 && t <= wave.duration)) toast(`Type a time up to ${clock(wave.duration)}, like 1:04.5`);
  else { l[i] = t; if (l[1] - l[0] < 0.1) toast('The loop has to end after it starts'); else setLoop(...l); }
  $(id).blur(); showLoop();
};
addEventListener('keydown', (e) => {
  if (document.body.dataset.state !== 'work' || e.metaKey || e.ctrlKey || e.altKey) return;
  const el = e.target, typing = el.matches?.('input:not([type=range]):not([type=checkbox])'), slider = el.matches?.('input[type=range]');
  if (typing) { if (e.key === 'Enter') el.blur(); return; }
  if (e.key === ' ' && el.matches?.('button:not(#play), input[type=checkbox]') && el.matches(':focus-visible')) return;
  if (slider && e.key.startsWith('Arrow')) return;
  const run = { ' ': toggle, l: toggleLoop, s: keepLoop, f: fit, Home: () => $('start').click(), ArrowLeft: () => seek(position - 2), ArrowRight: () => seek(position + 2), ArrowUp: () => setSpeed(st.speed + 5), ArrowDown: () => setSpeed(st.speed - 5), '-': () => setPitch(st.pitch - 1), '=': () => setPitch(st.pitch + 1), '+': () => setPitch(st.pitch + 1),
    '[': () => setLoop(position, st.loop && st.loop[1] > position + 0.1 ? st.loop[1] : wave.duration), ']': () => position > 0.1 && setLoop(st.loop && st.loop[0] < position - 0.1 ? st.loop[0] : 0, position), Escape: clearLoop }[e.key.length === 1 ? e.key.toLowerCase() : e.key];
  if (run) { e.preventDefault(); run(); }
});
// After a mouse click, give the keyboard back to the player so Space always means play.
addEventListener('click', (e) => { if (e.detail) e.target.closest?.('button, input[type=checkbox], input[type=range]')?.blur(); });
let depth = 0;
const files = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
addEventListener('dragenter', (e) => { if (files(e)) { depth++; document.body.classList.add('drop'); } });
addEventListener('dragleave', (e) => { if (files(e) && --depth <= 0) { depth = 0; document.body.classList.remove('drop'); } });
addEventListener('dragover', (e) => files(e) && e.preventDefault());
addEventListener('drop', (e) => { if (!files(e)) return; e.preventDefault(); depth = 0; document.body.classList.remove('drop'); const f = e.dataTransfer.files[0]; if (f) openSong(f, f.name); });
if ('mediaSession' in navigator) for (const [a, f] of [['play', play], ['pause', pause], ['seekbackward', () => seek(position - 2)], ['seekforward', () => seek(position + 2)]]) navigator.mediaSession.setActionHandler(a, f);

$('train-set').classList.add('off'); fillRange($('volume'), 0); listSongs();
document.fonts?.ready.then(() => wave.draw());
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js');
