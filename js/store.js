/** Songs and their loops, kept in this browser only. */
const open = () => new Promise((ok, no) => {
  const r = indexedDB.open('dheere', 1);
  r.onupgradeneeded = () => { r.result.createObjectStore('songs', { keyPath: 'id' }); r.result.createObjectStore('files'); };
  r.onsuccess = () => ok(r.result);
  r.onerror = () => no(r.error);
});
let db;
async function run(names, mode, fn) {
  const tx = (await (db ??= open())).transaction(names, mode), req = fn(...names.map((n) => tx.objectStore(n)));
  return new Promise((ok, no) => { tx.oncomplete = () => ok(req?.result); tx.onerror = tx.onabort = () => no(tx.error); });
}
export const store = {
  all: () => run(['songs'], 'readonly', (s) => s.getAll()),
  get: (id) => run(['songs'], 'readonly', (s) => s.get(id)),
  put: (song) => run(['songs'], 'readwrite', (s) => s.put(song)),
  // Raw bytes, not a Blob: Safari cannot always store those.
  file: (id) => run(['files'], 'readonly', (f) => f.get(id)),
  add: (song, bytes) => run(['songs', 'files'], 'readwrite', (s, f) => { s.put(song); f.put(bytes, song.id); }),
  remove: (id) => run(['songs', 'files'], 'readwrite', (s, f) => { s.delete(id); f.delete(id); }),
};
