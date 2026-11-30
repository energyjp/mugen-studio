'use strict';
//
// THE COMPILE CHECK'S OWN PROCESS (compilecheck.js starts it; GRAIL 3.2b2).
//
//   node compilecheck-child.js <job.json>          (a checkout: plain node)
//   studio-server.exe, MUGEN_STUDIO_CHILD=compile-check, <job.json>
//                                                  (the app: sea-entry.cjs
//                                                   hands the run to main())
//
// Everything slow happens here, never in the server: reading the bundle's
// characters, the repairs the exports make (compilelayout.js), the answer
// cache, the layout for the characters the cache has no answer for, and the
// engine's own Compile (a js/wasm test build of the engine, run in this
// process with Go's wasm_exec.js). One JSON object per line on stdout:
//
//   {"t":"start","id":...}                  the engine starts on a character
//   {"t":"result","id":...,"ok":...,...}    its answer (cached: from the cache)
//   {"t":"done","checked":N,"cached":N,"ms":N}
//   {"t":"error","message":...}             this run could not go on
//
// A character that hangs or crashes the engine is the parent's to handle: it
// kills this process and starts it again with that character skipped. Answers
// already given are in the cache by then, so nothing is compiled twice.
//
// Character text is data: nothing here runs it. The engine only reads the
// layout folder, and the layout only holds text files copied out of the bundle
// (links never followed). Requires no Studio module that reads layout.js: the
// job names every path.
const fs = require('fs');
const path = require('path');
const CL = require('./compilelayout.js');

// The repair chain's own code (hitprio.repairFor and what it calls, and this
// layout): a Studio whose repairs changed answers every character afresh.
// (cnsexpr.js is only a re-export: its code is public/ikemen/cnsexpr-core.js)
const REPAIR_CODE = CL.sha(Buffer.concat(['hitprio.js', 'ailatch.js', 'straycomma.js', 'scenelib.js', 'cnsexpr.js', 'public/ikemen/cnsexpr-core.js', 'public/ikemen/scenelib-core.js', 'compilelayout.js']
  .map((f) => { try { return fs.readFileSync(path.join(__dirname, ...f.split('/'))); } catch (e) { return Buffer.from('-' + f); } })));
const say = (o) => { try { process.stdout.write(JSON.stringify(o) + '\n'); } catch (e) { /* the parent went away */ } };

// THE ANSWER CACHE: one JSON line per answer, keyed by compilelayout.charKey
// (the checker's sha256, the common files, the def, every text file's bytes,
// and the files the def opens in another shipped folder). Appended as answers
// arrive, so a killed run keeps what it learned.
function loadCache(file) {
  const map = new Map();
  let lines = 0;
  try {
    for (const l of fs.readFileSync(file, 'utf8').split('\n')) {
      if (!l) continue;
      lines++;
      try { const o = JSON.parse(l); if (o && o.k && o.v) map.set(o.k, o.v); } catch (e) { /* a torn last line */ }
    }
  } catch (e) { /* no cache yet */ }
  // Kept small: rewritten whole (then one rename) once most lines are stale.
  if (lines > 4000 && lines > map.size * 3) {
    try {
      const tmp = file + '.tmp';
      fs.writeFileSync(tmp, [...map].map(([k, v]) => JSON.stringify({ k, v })).join('\n') + '\n');
      fs.renameSync(tmp, file);
    } catch (e) { /* the long file still reads */ }
  }
  return map;
}
function appendCache(file, k, v) {
  try { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.appendFileSync(file, JSON.stringify({ k, v }) + '\n'); } catch (e) { /* answered, just not kept */ }
}

// The engine's error, split: "chars/<mount>/<file>:<line>:\n<message>".
function splitError(err) {
  const s = String(err || '');
  const m = /^([^\n]*?):(\d+):\s*\n?([\s\S]*)$/.exec(s);
  if (m) return { file: m[1].trim(), line: +m[2], message: m[3].trim().split(/\r?\n/).join(' | ') };
  return { file: null, line: null, message: s.trim().split(/\r?\n/).join(' | ') };
}

// One answer as the cache keeps it: the file relative to the character's
// folder, so the same answer reads right under any mount name.
function toStored(kind, err, prefix) {
  if (kind === 'ok') return { ok: true };
  const e = splitError(err);
  let rel = null, file = e.file;
  if (file && prefix && file.toLowerCase().startsWith(prefix.toLowerCase())) { rel = file.slice(prefix.length); file = null; }
  // the message can name the layout's folder too (a missing file): never the temp name
  const message = prefix ? e.message.split(prefix).join('') : e.message;
  return { ok: false, kind: kind === 'panic' ? 'compile-panic' : 'compile-fail', rel, file, line: e.line, message };
}
function fromStored(v, c, engine, cached) {
  const base = 'chars/' + c.mount + '/';
  return {
    t: 'result', id: c.id, engine, def: base + c.def, ok: !!v.ok, cached: !!cached,
    kind: v.ok ? null : (v.kind || 'compile-fail'),
    file: v.ok ? null : (v.rel ? base + v.rel : v.file || null),
    // the line in HIS file (srcLine), the one he opens to fix it; the
    // build's copy can be longer (the repairs add lines: shipLine)
    line: v.ok ? null : (v.srcLine || v.line || null),
    shipLine: v.ok || !v.srcLine || v.srcLine === v.line ? null : v.line,
    message: v.ok ? null : String(v.message || '').replace(/\{dir\}/g, base),
  };
}

// THE SOURCE LINE of a line in a repaired file. The repairs insert whole
// lines (MUGEN's HitDef default) or change a line in place (the stray comma,
// the flag comparison), so the two texts walk together: equal lines step
// both, a run of up to 8 lines the original does not have is an insertion,
// anything else is a line changed in place.
function sourceLine(ship, orig, line) {
  const a = String(ship).split(/\r?\n/), b = String(orig).split(/\r?\n/);
  let i = 0, j = 0;
  while (j < line - 1 && j < a.length) {
    if (i < b.length && a[j] === b[i]) { i++; j++; continue; }
    let k = 1;
    while (k <= 8 && j + k < a.length && a[j + k] !== b[i]) k++;
    if (k <= 8 && j + k < a.length && j + k <= line - 1) { j += k; continue; }
    i++; j++;
  }
  return Math.max(1, Math.min(i + 1, b.length));
}

// The file in another shipped folder an engine error names, if it is one: the
// engine names it the way it opened it (the def's spelling, "../" folded).
function refFor(refs, file) {
  const want = path.posix.normalize(String(file).replace(/\\/g, '/')).replace(/^(\.\/)+/, '').toLowerCase();
  return (refs || []).find((r) => r.vpath.toLowerCase() === want) || null;
}

// A layout folder's files, one by one, then the folders they leave empty.
// A link is never followed or removed.
function removeFiles(dir) {
  let ents;
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
  for (const e of ents) {
    const p = path.join(dir, e.name);
    let st;
    try { st = fs.lstatSync(p); } catch (x) { continue; }
    if (st.isSymbolicLink()) continue;
    if (st.isDirectory()) removeFiles(p);
    else { try { fs.unlinkSync(p); } catch (x) { /* stays */ } }
  }
  try { fs.rmdirSync(dir); } catch (e) { /* not empty: something else is in it */ }
}

// The text files of a folder, read whole (the engine's data/, a screenpack).
function readParts(dir, names, vprefix) {
  const out = [];
  for (const n of names) {
    const abs = path.join(dir, n);
    let buf;
    try { buf = fs.readFileSync(abs); } catch (e) { continue; }
    out.push({ vpath: vprefix + n, buf, abs });
  }
  return out;
}
const themeNames = (dir) => {
  try { return fs.readdirSync(dir).filter((f) => /\.(cns|st|zss)$/i.test(f) && fs.statSync(path.join(dir, f)).isFile()).sort(); } catch (e) { return []; }
};

// Run the engine's Compile (the checker wasm) over a list, in this process.
// cwd is the layout's root (the engine opens chars/... and data/... from it).
async function runWasm(job, listFile, env, onLine) {
  const realFs = require('fs');
  const wfs = Object.assign({}, realFs);
  let buf = '';
  const take = (b) => {
    buf += Buffer.from(b).toString('utf8');
    let i;
    while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); onLine(l); }
  };
  let errTail = '';
  wfs.writeSync = (fd, b, ...rest) => {
    if (fd === 1) { take(b); return b.length; }
    if (fd === 2) { errTail = (errTail + Buffer.from(b).toString('utf8')).slice(-4000); return b.length; }
    return realFs.writeSync(fd, b, ...rest);
  };
  wfs.write = (fd, b, offset, length, position, cb) => {
    if (fd === 1 || fd === 2) {
      const part = Buffer.from(b.subarray(offset, offset + length));
      if (fd === 1) take(part); else errTail = (errTail + part.toString('utf8')).slice(-4000);
      cb(null, length);
      return;
    }
    return realFs.write(fd, b, offset, length, position, cb);
  };
  globalThis.fs = wfs;
  globalThis.path = path;
  if (!globalThis.TextEncoder) globalThis.TextEncoder = require('util').TextEncoder;
  if (!globalThis.TextDecoder) globalThis.TextDecoder = require('util').TextDecoder;
  if (!globalThis.crypto) globalThis.crypto = require('crypto').webcrypto;
  if (!globalThis.Go) require(job.wasmExec);
  const go = new globalThis.Go();
  go.argv = ['compile-check.wasm', '-test.run', '^TestCharCompileCheck$', '-test.timeout', '0', '-test.count', '1'];
  go.env = Object.assign({ TMPDIR: require('os').tmpdir() }, env, { CHECK_LIST: listFile });
  let code = 0;
  go.exit = (c) => { code = c; };
  const { instance } = await WebAssembly.instantiate(realFs.readFileSync(job.wasm), go.importObject);
  await go.run(instance);
  if (buf) onLine(buf);
  return { code, errTail };
}

async function main(argv) {
  const t0 = Date.now();
  const job = JSON.parse(fs.readFileSync(argv[0], 'utf8'));
  // every path absolute before the chdir below
  const abs = (p) => (p ? path.resolve(p) : p);
  for (const k of ['work', 'cacheFile', 'wasm', 'wasmExec', 'data', 'root']) job[k] = abs(job[k]);
  for (const c of job.chars || []) if (c.folder) c.folder = abs(c.folder);
  for (const m of job.mounts || []) if (m.folder) m.folder = abs(m.folder);
  if (job.states2 && job.states2.abs) job.states2.abs = abs(job.states2.abs);
  if (job.theme && job.theme.dir) job.theme.dir = abs(job.theme.dir);
  const engine = job.engine;
  const cache = loadCache(job.cacheFile);
  const folderMode = job.mode === 'folder';
  const root = folderMode ? job.root : job.work;
  fs.mkdirSync(job.work, { recursive: true });
  // the engine opens chars/... and data/... relative to where it runs
  process.chdir(root);

  // ---- what every character compiles with ---------------------------------
  let parts = [];
  if (folderMode) {
    parts = readParts(path.join(root, 'data'), CL.COMMON_DATA, 'data/');
    if (job.states2) parts.push(...readParts(root, [job.states2], ''));
    if (job.motif) {
      const mdir = path.posix.dirname(job.motif);
      parts.push(...readParts(path.join(root, ...mdir.split('/')), themeNames(path.join(root, ...mdir.split('/'))), mdir + '/'));
    }
  } else {
    // the engine's data/ text files into the layout, every run (they are few)
    for (const f of CL.textFiles(job.data)) {
      const to = path.join(root, 'data', ...f.rel.split('/'));
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.copyFileSync(f.abs, to);
    }
    parts = readParts(job.data, CL.COMMON_DATA, 'data/');
    if (job.states2 && job.states2.abs) {
      let b = null;
      try { b = fs.readFileSync(job.states2.abs); } catch (e) { b = null; }
      if (b) { parts.push({ vpath: job.states2.vpath, buf: b }); CL.writeFiles(root, [{ vpath: job.states2.vpath, buf: b }]); }
    }
    if (job.theme && job.theme.dir && job.motif) {
      const mdir = path.posix.dirname(job.motif);
      const names = themeNames(job.theme.dir);
      const tp = readParts(job.theme.dir, names, mdir + '/');
      parts.push(...tp);
      CL.writeFiles(root, tp);
      // a file the screenpack no longer has must not linger in its folder here
      const keep = new Set(names.map((n) => n.toLowerCase()));
      for (const n of themeNames(path.join(root, ...mdir.split('/')))) {
        if (!keep.has(n.toLowerCase())) { try { fs.unlinkSync(path.join(root, ...mdir.split('/'), n)); } catch (e) { /* stays */ } }
      }
    }
  }
  const ckey = CL.commonKey(job.wasmSha + (job.asWritten ? ':as-written' : ''), parts);

  // ---- the character folders this build ships (compilelayout findInBuild) --
  // A bundle: the roster's (the job names them, excluded ones too). A build
  // folder: what its chars/ holds.
  const views = new Map();   // mount lowercased -> folderView (+ defs)
  if (folderMode) {
    let ents = [];
    try { ents = fs.readdirSync(path.join(root, 'chars'), { withFileTypes: true }); } catch (e) { ents = []; }
    for (const e of ents) if (e.isDirectory() && !views.has(e.name.toLowerCase())) views.set(e.name.toLowerCase(), CL.folderView(e.name, path.join(root, 'chars', e.name)));
  } else {
    for (const m of job.mounts || []) {
      if (!m || !m.mount || !m.folder || views.has(String(m.mount).toLowerCase())) continue;
      // only the files the build ships of it (the exports' keep filter), read
      // the first time a def opens a file there (most folders: never)
      let rule;
      const keep = (rel) => {
        if (rule === undefined) rule = CL.keepRule(m.folder, m.defs || []);
        return rule ? rule(rel) : true;
      };
      views.set(String(m.mount).toLowerCase(), Object.assign(CL.folderView(String(m.mount), m.folder, keep), { defs: m.defs || [] }));
    }
  }
  const mountOf = (name) => views.get(String(name).toLowerCase()) || null;
  // A run that was killed (a character that hung) leaves its layout behind.
  // Under a character's own name that is a file of a folder some earlier run
  // shipped: maybe one this roster does not ship, maybe a file that folder no
  // longer has or the build no longer keeps. The engine would find it there
  // and pass a character the game cannot load, so every such file goes (one
  // by one, links never followed, only in the work folder) and this run
  // writes again the ones it reads. One run at a time per work folder
  // (compilecheck.run), so no other run is using them.
  if (!folderMode) {
    let ents = [];
    try { ents = fs.readdirSync(path.join(root, 'chars'), { withFileTypes: true }); } catch (e) { ents = []; }
    for (const e of ents) {
      if (!e.isDirectory() || /^[0-9a-f]{20}$/.test(e.name)) continue;
      removeFiles(path.join(root, 'chars', e.name));
    }
  }
  const sameDir = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
  const ownView = (c, src) => {
    if (!folderMode) for (const v of views.values()) if (sameDir(v.dir, src)) return v;
    return CL.folderView(c.mount, src);
  };
  // A shipped folder's files as the build ships them: the first repair answer
  // for each file over the defs the roster loads it with, in roster order (the
  // website build's overlay keeps the first; vfslib charFixes). Once a run.
  const repairsOf = new Map();
  const shippedRef = (r) => {
    const v = mountOf(r.mount);
    if (!folderMode && !job.asWritten && v) {
      let rep = repairsOf.get(v.mount.toLowerCase());
      if (!rep) {
        rep = new Map();
        for (const d of v.defs || []) {
          try { for (const [k, h] of CL.repairedTexts(v.dir, d)) if (!rep.has(k)) rep.set(k, h); } catch (e) { /* that def's repairs are not made */ }
        }
        repairsOf.set(v.mount.toLowerCase(), rep);
      }
      const h = rep.get(String(r.rel).toLowerCase());
      if (h) return { buf: Buffer.from(h.text, 'latin1'), repaired: h.text };
    }
    return { buf: fs.readFileSync(r.abs), repaired: null };
  };
  // the quick key's word on a shipped folder a character reads: its defs and
  // every text file's path, size and time (its repairs read them all)
  const folderStamp = new Map();
  const stampOf = (m) => {
    const k = m.toLowerCase();
    if (!folderStamp.has(k)) {
      const v = mountOf(m);
      folderStamp.set(k, v ? ['mount', v.mount, (v.defs || []).join('|'), ...CL.textFiles(v.dir).map((f) => f.rel + '\0' + f.size + '\0' + f.mtimeMs)].join('\n') : 'mount\n' + m);
    }
    return folderStamp.get(k);
  };

  // ---- each character: the cache first -----------------------------------
  const todo = [];
  let cachedN = 0;
  for (const c of job.chars) {
    if (job.skip && job.skip[c.id]) { say(Object.assign({ t: 'result', id: c.id, engine }, job.skip[c.id])); continue; }
    const src = folderMode ? path.join(root, 'chars', c.mount) : c.folder;
    let st = null;
    try { st = fs.statSync(path.join(src, c.def)); } catch (e) { st = null; }
    if (!st) {
      say(fromStored({ ok: false, kind: 'missing-def', message: 'the character\'s .def is not there (' + c.def + ')' }, c, engine, false));
      continue;
    }
    // the files its def opens in a shipped folder other than its layout's own
    let refs = [];
    try { refs = CL.crossFiles(src, c.def, { own: ownView(c, src), mountOf }); } catch (e) { refs = []; }
    const bigRefs = refs.filter((r) => r.size >= CL.MAX_TEXT).map((r) => r.vpath);
    // each answer says which other folders it read (compilecheck.readersOf:
    // when the check leaves one of them out, this character goes with it)
    const needs = refs.map((r) => ({ mount: r.mount, vpath: r.vpath }));
    const withNeeds = (o) => (needs.length && o.ok ? Object.assign(o, { needs }) : o);
    // THE QUICK KEY (a bundle only): every file's path, size and time, the
    // def, the common files and the repair code itself, and for a file in
    // another shipped folder its path in the build and that folder's stamp.
    // Nothing changed since the last answer = that answer, with nothing read
    // or repaired (a cached re-read of a 220-character bundle took ~10 s
    // without it, all of it reading and repairing).
    let quick = null;
    if (!folderMode) {
      const big0 = [];
      const stats = CL.textFiles(src, big0).map((f) => f.rel + '\0' + f.size + '\0' + f.mtimeMs);
      if (!big0.length && !bigRefs.length) {
        const refStats = refs.map((r) => 'ref\0' + r.vpath.toLowerCase() + '\0' + r.size + '\0' + r.mtimeMs);
        const mounts = [...new Set(refs.map((r) => r.mount))].map(stampOf);
        quick = 'q3:' + CL.sha(Buffer.from([ckey, REPAIR_CODE, String(c.def).toLowerCase(), ...stats, ...refStats, ...mounts].join('\n')));
        const qhit = cache.get(quick);
        if (qhit) { cachedN++; say(withNeeds(fromStored(qhit, c, engine, true))); continue; }
      }
    }
    let files;
    const big = [];
    let repaired = null;
    try {
      files = folderMode
        ? CL.textFiles(src, big).map((f) => ({ rel: f.rel, buf: fs.readFileSync(f.abs) }))
        : (({ files: fl, big: bg, repaired: rp }) => { big.push(...bg); repaired = rp; return fl; })(CL.shippedFiles(src, c.def, { asWritten: !!job.asWritten }));
    } catch (e) {
      say({ t: 'result', id: c.id, engine, def: 'chars/' + c.mount + '/' + c.def, ok: null, kind: 'unread', message: String(e && e.message || e) });
      continue;
    }
    big.push(...bigRefs);
    // a text file too big to read whole: no verdict, so it stays in the build
    if (big.length) {
      say({ t: 'result', id: c.id, engine, def: 'chars/' + c.mount + '/' + c.def, ok: null, kind: 'too-big',
        message: 'not checked: ' + big.slice(0, 3).join(', ') + (big.length > 3 ? ' and more' : '') + ' (' + (CL.MAX_TEXT >> 20) + ' MB or more)' });
      continue;
    }
    let refFiles;
    try { refFiles = refs.map((r) => Object.assign({}, r, shippedRef(r))); } catch (e) {
      say({ t: 'result', id: c.id, engine, def: 'chars/' + c.mount + '/' + c.def, ok: null, kind: 'unread', message: String(e && e.message || e) });
      continue;
    }
    const key = CL.charKey(ckey, c.def, files, refFiles);
    const hit = cache.get(key);
    if (hit) {
      cachedN++;
      if (quick) appendCache(job.cacheFile, quick, hit);
      say(withNeeds(fromStored(hit, c, engine, true)));
      continue;
    }
    todo.push({ c, key, quick, files, src, repaired, refs: refFiles, withNeeds });
  }

  // ---- the engine, for the rest ------------------------------------------
  const written = [];
  if (todo.length) {
    const lines = [];
    const byIdx = new Map();
    const refsWritten = new Set();
    todo.forEach((x, i) => {
      x.dir = folderMode ? 'chars/' + x.c.mount + '/' : 'chars/' + x.key.slice(0, 20) + '/';
      if (!folderMode) {
        for (const f of x.files) {
          const abs = path.join(root, ...x.dir.split('/').filter(Boolean), ...f.rel.split('/'));
          fs.mkdirSync(path.dirname(abs), { recursive: true });
          fs.writeFileSync(abs, f.buf);
          written.push(abs);
        }
        // a file in another shipped folder: at the path the engine opens
        // (chars/<that mount>/...), once (every character reads the same copy)
        for (const r of x.refs) {
          if (refsWritten.has(r.vpath.toLowerCase())) continue;
          refsWritten.add(r.vpath.toLowerCase());
          const abs = path.join(root, ...r.vpath.split('/'));
          // never outside chars/ of the work folder
          const inside = path.relative(path.join(root, 'chars'), abs);
          if (!inside || inside.startsWith('..') || path.isAbsolute(inside)) continue;
          fs.mkdirSync(path.dirname(abs), { recursive: true });
          fs.writeFileSync(abs, r.buf);
          written.push(abs);
        }
      }
      x.files = null;
      lines.push(x.dir + x.c.def + '\t' + i);
      byIdx.set(String(i), x);
    });
    const listFile = path.join(job.work, 'check-list-' + process.pid + '.txt');
    fs.writeFileSync(listFile, lines.join('\n') + '\n');
    written.push(listFile);
    const env = {};
    if (job.states2) env.CHECK_STATES2 = folderMode ? job.states2 : job.states2.vpath;
    if (job.motif) env.CHECK_MOTIF = job.motif;
    let r;
    try {
      r = await runWasm(job, listFile, env, (l) => {
        let o;
        try { o = JSON.parse(l); } catch (e) { return; }
        const x = byIdx.get(String(o.id));
        if (!x) return;
        if (o.t === 'start') { say({ t: 'start', id: x.c.id }); return; }
        if (o.t !== 'ok' && o.t !== 'fail' && o.t !== 'panic') return;
        const v = toStored(o.t, o.error, x.dir);
        // a repaired file: the line in his own file too
        const rp = v.rel && v.line && x.repaired && x.repaired.get(String(v.rel).toLowerCase());
        if (rp) {
          try { v.srcLine = sourceLine(rp.text, fs.readFileSync(path.join(x.src, ...String(v.rel).split('/')), 'latin1'), v.line); } catch (e) { /* the build's line it is */ }
        }
        // a file in another shipped folder: named as the build has it, and its
        // line in that folder's own file
        const ref = v.file && refFor(x.refs, v.file);
        if (ref) {
          v.file = ref.vpath;
          if (ref.repaired && v.line) {
            try { v.srcLine = sourceLine(ref.repaired, fs.readFileSync(ref.abs, 'latin1'), v.line); } catch (e) { /* the build's line it is */ }
          }
        }
        appendCache(job.cacheFile, x.key, v);
        if (x.quick) appendCache(job.cacheFile, x.quick, v);
        say(x.withNeeds(fromStored(v, x.c, engine, false)));
      });
    } finally {
      // only the files this run wrote, one by one, then their now-empty folders
      const dirs = new Set();
      for (const f of written) {
        try { fs.unlinkSync(f); } catch (e) { /* litter in TEMP, not a failure */ }
        for (let d = path.dirname(f); d.length > job.work.length && d.startsWith(job.work); d = path.dirname(d)) dirs.add(d);
      }
      for (const d of [...dirs].sort((a, b) => b.length - a.length)) { try { fs.rmdirSync(d); } catch (e) { /* not empty: something else is in it */ } }
    }
    if (r && r.code !== 0) say({ t: 'error', message: 'the checker ended with code ' + r.code + (r.errTail ? ': ' + r.errTail.trim().split(/\r?\n/).slice(-3).join(' | ') : '') });
  }
  say({ t: 'done', checked: todo.length, cached: cachedN, ms: Date.now() - t0 });
}

// The whole run, then exit (the Go runtime leaves nothing pending, but a
// stray handle must not keep the process past its answer).
function run(argv) {
  main(argv).then(() => process.exit(0), (e) => { say({ t: 'error', message: String(e && e.stack || e) }); process.exit(1); });
}
if (require.main === module) run(process.argv.slice(2));
module.exports = { main, run, splitError, toStored, fromStored, sourceLine, refFor };
