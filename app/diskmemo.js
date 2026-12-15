// diskmemo.js - an in-memory cache's answers kept on disk across server starts.
//
// WHY. A bundle switch is a new server process (layout.js resolves every folder
// once), so every memo that lives in a Map starts empty on every switch. On a
// 216-character bundle the Studio's first read then spent 10 s of its
// 13 s on the same three answers it had worked out the last time the bundle was
// open: the shipped copies' hit-priority repairs (hitprio.js), the Command List
// reads (cmdlist.js) and the H scan (modlib.js hScan), each on the server's one
// thread while the page waited (DEVLOG 2026-12-14). The H gallery's pair file
// (gallerydata.js, GRAIL 4.10b) solved the same thing for its pairs; this is
// that file's method for any memo.
//
// THE RULE IS THE MEMO'S OWN. An entry is [key, stamp, value]: a caller asks
// with the stamp it just worked out from the files on the disk (size and time
// of exactly the files its answer reads, as its in-memory memo already does),
// and gets the kept value only while that stamp is the same. So a file edited,
// added or deleted outside the program moves the stamp and the answer is worked
// out again, as it would be without this file. What a stamp cannot see is the
// memo's own blind spot (GRAIL 3.1, *Caches*); a store adds two of its own and
// closes both:
//   - the program changed: the file's first line names a hash of the module
//     that makes the answers and every local module its literal require()s
//     reach (codeVersionOf), so any code change drops the whole file;
//   - a data file the code reads by a path it builds (a font): named by the
//     store (`files`), hashed by its bytes or "(absent)" into the same version.
// Anything else that is fixed for one process but could differ in the next
// must not decide a kept answer; a memo with such an input is not kept here.
//
// OFF UNLESS THE SERVER TURNS IT ON (enable(), server.js). Tests, tools and
// command-line exports read and write nothing here: their answers come from the
// files, as before. MUGEN_STUDIO_NO_DISK_CACHE=1 turns it off in the server too.
//
// WHERE: <bundle>/backups/cache-<name>.json, beside the H gallery's pair file
// (the folder beside roster.json; ignored by git; writable in a build opened in
// place, since it is the Studio's record folder, never the build). Safe to
// delete: the next start works every answer out again and writes it anew.
//
// THE FILE: line 1 {"format":"studio-cache 1","name","version"}, then one entry
// per line: JSON key, TAB, JSON stamp, TAB, age, TAB, JSON value (JSON escapes
// every tab and newline, so the TAB can only be the separator). A value goes in
// only when its copy is the same value (plain objects and arrays, strings,
// finite numbers, booleans, null, undefined, Maps and Sets of string or number
// keys; no accessors, symbols, holes, loops or one object in two places);
// anything else is worked out again next start. A damaged line, a damaged or
// foreign file, or a folder that cannot be written: those answers are worked
// out again, never a failure of the caller.
//
// BOUNDED: the entries this process used come first, then older ones by how
// many saves ago they were last used; an entry unused for MAX_AGE saves is
// dropped, and the file stops at the store's maxBytes (UTF-8). Written when
// something changed: 4 s after the last new answer, and at exit; atomically,
// <file>.<pid>.tmp then a rename (the roster's retry). A temp a crash left is
// swept at the next load once its process is gone.
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const FORMAT = 'studio-cache 1';
const MAX_AGE = 20;
// Saved 2 s after the last new answer, and never later than 10 s after the
// first unsaved one: the window ends its server with a kill (TerminateProcess,
// studio-go server.go kill), which runs no 'exit' handler, so the timer is the
// save that a closed window keeps.
const SAVE_DELAY_MS = 2000;
const SAVE_MAX_MS = 10000;
let ENABLED = false;
const STORES = [];

function enable() {
  if (process.env.MUGEN_STUDIO_NO_DISK_CACHE === '1') return false;
  ENABLED = true;
  for (const S of STORES) versionNow(S);
  return true;
}
// The code's version is read when the store is made (its module's load, with
// the modules it requires at the top), not at its first answer: a file of the
// program changed on the disk after this process loaded it then names a
// version this process's answers never go under. (Hashed early is the safe way
// round: a module loaded later than the hash, changed in between, only makes
// the next start's version differ and drop the file.)
function versionNow(S) {
  if (S.version !== undefined) return;
  try { S.version = codeVersionOf(S.codeEntry, S.files); } catch (e) { S.version = null; }
}
const enabled = () => ENABLED;

// ---- the code's version ---------------------------------------------------------------
// A hash of `entry` and every local module its literal require() calls of a
// relative path reach, transitively (gallerydata.js codeVersionOf's walk), plus
// the named data files' bytes.
// (once per process for each entry and file list: modlib.js's walk is most of the program)
const VERSIONS = new Map();
function codeVersionOf(entry, dataFiles) {
  const k = entry + '\0' + [...(dataFiles || [])].sort().join('\0');
  if (!VERSIONS.has(k)) VERSIONS.set(k, codeVersionWalk(entry, dataFiles));
  return VERSIONS.get(k);
}
function codeVersionWalk(entry, dataFiles) {
  const h = crypto.createHash('sha256');
  const root = path.dirname(entry);
  const seen = new Set();
  const todo = [entry];
  while (todo.length) {
    const f = todo.shift();
    if (seen.has(f)) continue;
    seen.add(f);
    const src = fs.readFileSync(f);
    h.update(path.relative(root, f).replace(/\\/g, '/') + '\0');
    h.update(src);
    h.update('\0');
    if (!/\.js$/i.test(f)) continue;
    for (const m of src.toString('latin1').matchAll(/require\(\s*['"](\.{1,2}\/[^'"]*|\.{1,2})['"]\s*\)/g)) {
      const base = path.resolve(path.dirname(f), m[1]);
      const hit = [base, base + '.js', base + '.json', path.join(base, 'index.js')].find((p) => { try { return fs.statSync(p).isFile(); } catch (e) { return false; } });
      if (hit) todo.push(hit);
    }
  }
  for (const f of [...(dataFiles || [])].sort()) {
    h.update('data:' + path.relative(root, f).replace(/\\/g, '/') + '\0');
    let b = null;
    try { b = fs.readFileSync(f); } catch (e) { b = null; }
    h.update(b === null ? '(absent)' : b);
    h.update('\0');
  }
  return h.digest('hex').slice(0, 32);
}

// ---- values that copy as themselves ---------------------------------------------------
const TAG_MAP = '\u0001map', TAG_SET = '\u0001set', TAG_UNDEF = '\u0001undef';
const UNSAFE = new Error('not kept: a copy would not be the same value');
const plainKey = (k) => typeof k === 'string' || (typeof k === 'number' && Number.isFinite(k) && !Object.is(k, -0));
function encodeVal(v, seen) {
  if (v === undefined) return { [TAG_UNDEF]: 1 };
  if (v === null || typeof v === 'string' || typeof v === 'boolean') return v;
  if (typeof v === 'number') { if (!Number.isFinite(v) || Object.is(v, -0)) throw UNSAFE; return v; }
  if (typeof v !== 'object' || seen.has(v) || !Object.isExtensible(v) || Object.getOwnPropertySymbols(v).length) throw UNSAFE;
  seen.add(v);   // never removed: an object met twice (a loop, or one object in two places) is not kept
  const proto = Object.getPrototypeOf(v);
  const names = Object.getOwnPropertyNames(v);
  if (proto === Array.prototype) {
    if (names.length !== v.length + 1) throw UNSAFE;   // its items and `length`, nothing else
    const out = new Array(v.length);
    for (let i = 0; i < v.length; i++) { if (!(i in v)) throw UNSAFE; out[i] = encodeVal(v[i], seen); }
    return out;
  }
  if (proto === Map.prototype || proto === Set.prototype) {
    if (names.length) throw UNSAFE;
    if (proto === Set.prototype) { const out = []; for (const k of v) { if (!plainKey(k)) throw UNSAFE; out.push(k); } return { [TAG_SET]: out }; }
    const out = [];
    for (const [k, x] of v) { if (!plainKey(k)) throw UNSAFE; out.push([k, encodeVal(x, seen)]); }
    return { [TAG_MAP]: out };
  }
  if (proto !== Object.prototype) throw UNSAFE;
  const out = {};
  for (const k of names) {
    const d = Object.getOwnPropertyDescriptor(v, k);
    if (!d.enumerable || !('value' in d) || k === '__proto__' || k.charCodeAt(0) === 1) throw UNSAFE;
    out[k] = encodeVal(d.value, seen);
  }
  return out;
}
function decodeVal(v) {
  if (v === null || typeof v !== 'object') return v;
  if (Array.isArray(v)) { for (let i = 0; i < v.length; i++) v[i] = decodeVal(v[i]); return v; }
  const keys = Object.keys(v);
  if (keys.length === 1 && keys[0] === TAG_UNDEF) return undefined;
  if (keys.length === 1 && keys[0] === TAG_MAP) {
    if (!Array.isArray(v[TAG_MAP])) throw new Error('damaged entry');
    return new Map(v[TAG_MAP].map((e) => { if (!Array.isArray(e) || e.length !== 2 || !plainKey(e[0])) throw new Error('damaged entry'); return [e[0], decodeVal(e[1])]; }));
  }
  if (keys.length === 1 && keys[0] === TAG_SET) {
    if (!Array.isArray(v[TAG_SET]) || !v[TAG_SET].every(plainKey)) throw new Error('damaged entry');
    return new Set(v[TAG_SET]);
  }
  for (const k of keys) {
    if (k === '__proto__' || k.charCodeAt(0) === 1) throw new Error('damaged entry');
    v[k] = decodeVal(v[k]);
  }
  return v;
}

// ---- one store ------------------------------------------------------------------------
// opts: { codeEntry: the module that makes the answers (its __filename),
//         files: [absolute data files the answers depend on], maxBytes }
function store(name, opts) {
  if (!/^[a-z0-9-]+$/.test(name)) throw new Error('diskmemo: a store name is [a-z0-9-]');
  const o = opts || {};
  const S = {
    name, codeEntry: o.codeEntry, files: o.files || [], maxBytes: o.maxBytes || 64 * 1024 * 1024,
    loaded: false, file: null, version: undefined,
    disk: null,          // the file as this process last read or wrote it: { sig (size@mtime), hash }
    // key -> { stamp, age, raw (the JSON value as written) | null, value, encoded, used, line }
    entries: new Map(),
    dirty: false, timer: null, warned: false,
    reads: 0, puts: 0,   // this process: answers read from the file, answers written to it
  };
  STORES.push(S);
  if (ENABLED) versionNow(S);
  return {
    // The kept answer for `key` while `stamp` is the one it was kept under; a
    // fresh copy each call (decoded from the file's text). undefined: none.
    get(key, stamp) {
      if (!ENABLED || typeof key !== 'string' || typeof stamp !== 'string') return undefined;
      load(S);
      const e = S.entries.get(key);
      if (!e || e.stamp !== stamp || e.raw === null) return undefined;
      let val;
      try { val = decodeVal(JSON.parse(e.raw)); } catch (err) { S.entries.delete(key); return undefined; }
      if (!e.used) { e.used = true; if (e.age) S.dirty = true; }
      S.reads++;
      return val;
    },
    // Keep `value` for `key` under `stamp`. The value is encoded now, so a
    // caller may change its own copy afterwards.
    put(key, stamp, value) {
      if (!ENABLED || typeof key !== 'string' || typeof stamp !== 'string') return;
      load(S);
      let raw;
      try { raw = JSON.stringify(encodeVal(value, new Set())); } catch (err) { S.entries.delete(key); return; }
      const old = S.entries.get(key);
      if (old && old.stamp === stamp && old.raw === raw) { if (!old.used) { old.used = true; if (old.age) S.dirty = true; } return; }
      S.entries.set(key, { stamp, age: 0, raw, used: true });
      S.puts++;
      S.dirty = true;
      schedule(S);
    },
    file: () => { load(S); return S.file; },
    flush: () => save(S),
  };
}

function cacheFile(name) {
  try { return path.join(path.dirname(require('./layout.js').dir('roster.json')), 'backups', 'cache-' + name + '.json'); } catch (e) { return null; }
}

function load(S) {
  if (S.loaded) return;
  S.loaded = true;
  S.file = cacheFile(S.name);
  versionNow(S);
  if (!S.file || !S.version) return;
  sweep(S.file);
  const r = readFile(S);
  if (r) S.entries = r;
}
const fileSig = (file) => { try { const st = fs.statSync(file); return st.size + '@' + st.mtimeMs; } catch (e) { return null; } };
const hashText = (text) => crypto.createHash('sha1').update(text).digest('hex');
// The file's entries (a Map, none of them used yet), or null: absent, damaged,
// another store's, or another version's. Notes what was read in S.disk.
function readFile(S) {
  const sig = fileSig(S.file);
  let text;
  try { text = fs.readFileSync(S.file, 'utf8'); } catch (e) { return null; }
  S.disk = { sig, hash: hashText(text) };
  const out = new Map();
  const lines = text.split('\n');
  let head = null;
  try { head = JSON.parse(lines[0]); } catch (e) { return null; }
  if (!head || head.format !== FORMAT || head.name !== S.name || head.version !== S.version) return null;
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    if (!line) continue;
    const a = line.indexOf('\t'), b = a < 0 ? -1 : line.indexOf('\t', a + 1), c = b < 0 ? -1 : line.indexOf('\t', b + 1);
    if (c < 0) continue;
    try {
      const key = JSON.parse(line.slice(0, a)), stamp = JSON.parse(line.slice(a + 1, b)), age = Number(line.slice(b + 1, c));
      if (typeof key !== 'string' || typeof stamp !== 'string' || !Number.isInteger(age) || age < 0) continue;
      out.set(key, { stamp, age, raw: line.slice(c + 1), used: false });
    } catch (e) { /* a damaged line: that answer is worked out again */ }
  }
  return out;
}

// A temp file a process left between its write and its rename: removed once
// that process is gone (gallerydata.js persistSweep).
function sweep(file) {
  const dir = path.dirname(file), base = path.basename(file) + '.';
  let names;
  try { names = fs.readdirSync(dir); } catch (e) { return; }
  for (const n of names) {
    const m = n.startsWith(base) && /^(\d+)(?:-\d+)?\.tmp$/.exec(n.slice(base.length));
    if (!m || Number(m[1]) === process.pid || pidAlive(Number(m[1]))) continue;
    try { require('./lifebars.js').rmFile(path.join(dir, n)); } catch (e) { /* left for the next start */ }
  }
}
function pidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

function schedule(S) {
  const now = Date.now();
  if (!S.firstUnsaved) S.firstUnsaved = now;
  if (S.timer) clearTimeout(S.timer);
  S.timer = setTimeout(() => { S.timer = null; save(S); }, Math.max(0, Math.min(SAVE_DELAY_MS, S.firstUnsaved + SAVE_MAX_MS - now)));
  if (S.timer.unref) S.timer.unref();
}

function save(S) {
  if (S.timer) { clearTimeout(S.timer); S.timer = null; }
  if (!ENABLED || !S.loaded || !S.dirty || !S.file || !S.version) return;
  S.firstUnsaved = 0;
  // ANOTHER PROCESS WROTE IT since this one read it (two Studio servers on one
  // bundle, a tool): its answers this process does not hold are kept too,
  // rather than the last writer's alone. Ours win where both have a key.
  const sig = fileSig(S.file);
  if (sig && (!S.disk || S.disk.sig !== sig)) {
    const theirs = readFile(S);
    if (theirs) for (const [key, e] of theirs) if (!S.entries.has(key)) S.entries.set(key, e);
  }
  const used = [], rest = [];
  for (const [key, e] of S.entries) {
    if (e.used) used.push([key, e]);
    else if (e.age + 1 <= MAX_AGE) rest.push([key, e]);
  }
  rest.sort((x, y) => x[1].age - y[1].age);
  const lines = [JSON.stringify({ format: FORMAT, name: S.name, version: S.version })];
  let bytes = Buffer.byteLength(lines[0]) + 1;
  const kept = new Map();
  for (const [key, e] of [...used, ...rest]) {
    const age = e.used ? 0 : e.age + 1;
    const line = JSON.stringify(key) + '\t' + JSON.stringify(e.stamp) + '\t' + age + '\t' + e.raw;
    const size = Buffer.byteLength(line) + 1;
    if (bytes + size > S.maxBytes) continue;   // a smaller one may still fit
    bytes += size;
    lines.push(line);
    kept.set(key, { stamp: e.stamp, age, raw: e.raw, used: e.used });
  }
  const text = lines.join('\n') + '\n';
  const hash = hashText(text);
  // the same bytes as the file already holds (a store at its size cap drops the
  // same answers every start): nothing to write
  if (S.disk && S.disk.hash === hash && S.disk.sig === fileSig(S.file)) { S.entries = kept; S.dirty = false; return; }
  const tid = (() => { try { return require('worker_threads').threadId; } catch (e) { return 0; } })();
  const tmp = S.file + '.' + process.pid + (tid ? '-' + tid : '') + '.tmp';
  try {
    fs.mkdirSync(path.dirname(S.file), { recursive: true });
    fs.writeFileSync(tmp, text);
    for (let i = 0; ; i++) {
      try { fs.renameSync(tmp, S.file); break; } catch (e) {
        if (i >= 5 || !['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) throw e;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
      }
    }
    // what is on the disk now: an entry used here stays used (age 0) for a later save
    S.entries = kept;
    S.dirty = false;
    S.disk = { sig: fileSig(S.file), hash };
  } catch (e) {
    try { require('./lifebars.js').rmFile(tmp); } catch (e2) { /* the write's own error is the one to say */ }
    if (!S.warned) { S.warned = true; console.warn('Studio cache: ' + S.name + ' was not saved (' + e.message + ')'); }
  }
}

// At exit - a bundle switch closes the server's stdin and it exits - whatever
// changed since the last save. (A closed window kills the server, which runs
// no handler: the timer above is what keeps those answers.)
process.on('exit', () => { for (const S of STORES) { try { save(S); } catch (e) { /* never the exit's failure */ } } });

// Every store's unsaved answers, now (studioindex.js's worker, after each job).
function flushAll() { for (const S of STORES) { try { save(S); } catch (e) { /* never the caller's failure */ } } }

module.exports = { enable, enabled, store, flushAll, codeVersionOf, encodeVal, decodeVal, FORMAT, MAX_AGE, _test: { STORES, saveStore: save } };
