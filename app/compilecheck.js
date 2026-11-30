'use strict';
//
// THE COMPILE CHECK (GRAIL 3.2b2): will the engine a build ships load each
// character? One character that does not compile ends the whole game on load
// (select screen, H Gallery), so a build leaves it out and says so, and the
// Characters page and E-Select mark it before any export.
//
// THE OWNER'S RULES (2026-11-29):
//   - A character that will not compile on an engine is LEFT OUT of the builds
//     that use that engine, and told about: an export notes line and a desktop
//     log line. Not warn-only, not a stopped export.
//   - His roster is NEVER changed by the check. No exclude flag, not moved to
//     On Disk, not E-Select's Not in build: the character keeps its place and
//     the verdict is its own state, per engine. leftOutRoster() below makes the
//     build's copy of the roster, in memory, and only the build reads it.
//   - Per engine, because the compilers differ: the website, its lite build and
//     Test in Browser run the web engine (the fork, 28ff6c7b, which reads
//     "! =" like MUGEN); the Desktop export ships upstream's 07c692fb zip, an
//     older and stricter compiler. Two checkers, each the engine's own Compile
//     built from exactly that compiler (tools/build-compile-checkers.js).
//   - Left out = E-Select's exclude with the cell kept: its select.def cell
//     becomes an unused cell (dummyslot) so everyone keeps their place, and it
//     drops out of everything else the build makes from the roster (the H
//     Gallery's pairs, the Scene Viewer, the online lists ride on select.def).
//   - A checker that is missing or crashes is LOUD (a notes line and a log
//     line that the check did not run), never a silent pass.
//
// WHERE THE WORK HAPPENS: compilecheck-child.js, a process of its own (plain
// node in a checkout; in the app, studio-server.exe started again with
// MUGEN_STUDIO_CHILD=compile-check, which sea-entry.cjs hands to the child
// module). The server only spawns it and reads its lines, so a big bundle
// never holds the server, and a checker that hangs or crashes on one
// character is killed and started again past it (that character then gets no
// verdict, and the notes say so). Answers are cached by content (the checker's
// sha256, the common files and every text file of the character as the build
// ships it, and any file its .def opens in another folder the build ships -
// Divesim's st1 = chars/Dhalsim/States/Normal.st), in TEMP, so a re-read or a
// re-export compiles only what changed.
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { spawn } = require('child_process');
const layout = require('./layout.js');
const CL = require('./compilelayout.js');

const ENGINES = {
  web: { file: 'compile-check-web.wasm', word: 'Website' },
  desktop: { file: 'compile-check-desktop.wasm', word: 'Desktop' },
};
const MANIFEST = 'compile-checkers.json';

// The two .wasm sit beside the engine zip: app/Dependencies in a portable
// copy, the program folder in a checkout (both gitignored build products).
function checkerDirs() {
  const out = [];
  for (const d of [process.env.MUGEN_STUDIO_CHECKERS, layout.DEPS, layout.APP]) if (d && !out.includes(d)) out.push(d);
  return out;
}
const SHA_SEEN = new Map();   // wasm path -> { stamp, sha }
function fileSha(p) {
  const st = fs.statSync(p);
  const stamp = st.size + '@' + st.mtimeMs;
  const hit = SHA_SEEN.get(p);
  if (hit && hit.stamp === stamp) return hit.sha;
  const sha = crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
  SHA_SEEN.set(p, { stamp, sha });
  return sha;
}
// -> { wasm, sha256 } or { missing: why }
function checker(engine) {
  const e = ENGINES[engine];
  if (!e) return { missing: 'no such engine: ' + engine };
  for (const d of checkerDirs()) {
    const wasm = path.join(d, e.file);
    if (!fs.existsSync(wasm)) continue;
    let man = null;
    try { man = JSON.parse(fs.readFileSync(path.join(d, MANIFEST), 'utf8')); } catch (x) { man = null; }
    const want = man && man[engine] && man[engine].sha256;
    let sha;
    try { sha = fileSha(wasm); } catch (x) { return { missing: e.file + ' could not be read (' + x.message + ')' }; }
    if (!want) return { missing: MANIFEST + ' is missing beside ' + e.file + ' (run tools/build-compile-checkers.js)' };
    if (want !== sha) return { missing: e.file + ' is not the checker ' + MANIFEST + ' records (run tools/build-compile-checkers.js again)' };
    return { wasm, sha256: sha, compiler: man[engine].compiler || '' };
  }
  return { missing: e.file + ' is not in this copy of the Studio (download the Studio again, or run tools/build-compile-checkers.js in a checkout)' };
}

const tmpBase = () => path.join(os.tmpdir(), 'mugen-studio-compile-check');
const wasmExec = () => path.join(layout.dir('public'), 'ikemen', 'wasm_exec.js');

// The engine's data/ each checker compiles with: the website engine's own
// (the engine checkout's data/, which the web build serves), and for the
// desktop the zip's data/, unpacked once per zip into TEMP.
function engineData(engine) {
  // a suite run from a worktree (no engine checkout or zip beside it) names them
  const forced = process.env['MUGEN_STUDIO_ENGINE_DATA_' + String(engine).toUpperCase()];
  if (forced) return fs.existsSync(path.join(forced, 'common.const')) ? { dir: forced } : { missing: 'no common.const in ' + forced };
  if (engine === 'web') {
    const d = path.join(layout.IKEMEN_SRC, 'data');
    return fs.existsSync(path.join(d, 'common.const')) ? { dir: d } : { missing: 'the web engine\'s data folder is not there (' + d + ')' };
  }
  const zip = layout.engineZip();
  if (!zip || !fs.existsSync(zip)) return { missing: 'no Ikemen_GO-modern-input-windows.zip to read the desktop engine\'s data/ from' };
  let zsha;
  try { zsha = fileSha(zip); } catch (e) { return { missing: 'the engine zip could not be read (' + e.message + ')' }; }
  const dir = path.join(tmpBase(), 'desktop-data-' + zsha.slice(0, 16));
  const marker = path.join(dir, '.complete');
  if (fs.existsSync(marker)) return { dir: path.join(dir, 'data') };
  const zr = require('./desktop.js').zipRead;
  const all = zr(zip, []);
  if (!all) return { missing: path.basename(zip) + ' could not be read as a zip' };
  const wanted = [...all.names].filter((n) => /^data\/.+\.[a-z0-9]+$/i.test(n) && !CL.SKIP.test(n));
  const got = zr(zip, wanted);
  if (!got || !got.files.size) return { missing: path.basename(zip) + ' has no data/ text files' };
  for (const [n, buf] of got.files) {
    const to = path.join(dir, ...n.split('/'));
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.writeFileSync(to, buf);
  }
  fs.writeFileSync(marker, path.basename(zip) + '\n' + zsha + '\n');
  return { dir: path.join(dir, 'data') };
}

// THE BUILD'S COPY OF THE ROSTER with these characters left out (ids are
// mountAs). His roster.json is never written: this is a copy in memory, for
// one build.
//   - a character on the grid: its entry becomes { kind: 'dummy' }, an unused
//     cell (dummyslot, motif-core buildCharacterLines), exactly what E-Select
//     leaves when it excludes a character with its cell kept (modlib
//     setCharProps keepCell) - every other cell keeps its place. Its lock
//     label stays on the cell (the desktop select.def writes locks).
//   - an off-grid character (exclude = 1) takes no cell: its entry just goes.
//   - a member of a slot block that keeps other members: it goes, the block
//     keeps its cell; the last member of a block leaves one unused cell.
// Nothing else changes, so a build without anyone left out is byte-identical
// to one made before the check existed.
function leftOutRoster(roster, ids) {
  const out = Object.assign({}, roster);
  const leave = new Set([].concat(ids || []).map((x) => String(x).toLowerCase()));
  if (!leave.size) return out;
  const chars = (roster && roster.chars) || [];
  const gone = (c) => !!c && !c.kind && leave.has(String(c.mountAs || c.folder || '').toLowerCase());
  const offGrid = (c) => !!c && !c.kind && /^\s*1/.test(String(c.exclude == null ? '' : c.exclude));
  const next = [];
  for (let i = 0; i < chars.length; i++) {
    const c = chars[i];
    if (c && c.slot && !c.kind) {
      const block = [];
      while (i < chars.length && chars[i] && chars[i].slot === c.slot && !chars[i].kind) block.push(chars[i++]);
      i--;
      const kept = block.filter((m) => !gone(m));
      if (kept.length) next.push(...kept);
      else if (block.some((m) => !offGrid(m))) next.push(Object.assign({ kind: 'dummy' }, block[0].locked ? { locked: block[0].locked } : {}));
      continue;
    }
    if (!gone(c)) { next.push(c); continue; }
    if (offGrid(c)) continue;
    next.push(Object.assign({ kind: 'dummy' }, c.locked ? { locked: c.locked } : {}));
  }
  out.chars = next;
  return out;
}

// The job for a bundle's characters, as the build would ship them.
function bundleJob(engine, roster, opts) {
  const chk = checker(engine);
  if (chk.missing) return { problem: chk.missing };
  const data = engineData(engine);
  if (data.missing) return { problem: data.missing };
  const cache = layout.dir('cache');
  const chars = CL.rosterDefs(roster).map((c) => ({ id: c.id, mount: c.mount, folder: path.join(cache, c.folder), def: c.def }));
  // every folder the build ships (excluded ones too): a def may open a file in
  // another one (Divesim's st1 = chars/Dhalsim/States/Normal.st)
  const mounts = CL.shippedMounts(roster).map((m) => ({ mount: m.mount, folder: path.join(cache, m.folder), defs: m.defs }));
  let states2 = null;
  const cs = roster && roster.commonStates;
  if (cs && cs.file && cs.vpath) states2 = { abs: path.join(layout.dir('engine'), cs.file), vpath: String(cs.vpath).replace(/\\/g, '/') };
  let theme = null, motif = null;
  if (roster && roster.motif) {
    const m = String(roster.motif).replace(/\\/g, '/');
    const folder = m.split('/').slice(-2, -1)[0];
    const dir = folder ? path.join(layout.dir('themes'), folder) : '';
    if (dir && fs.existsSync(dir)) { theme = { dir, folder }; motif = m; }
  }
  const tag = crypto.createHash('sha1').update(String(layout.CONTENT || layout.dir('cache'))).digest('hex').slice(0, 10);
  return { job: {
    engine, mode: 'bundle', wasm: chk.wasm, wasmSha: chk.sha256, wasmExec: wasmExec(),
    work: path.join(tmpBase(), engine + '-' + tag), cacheFile: path.join(tmpBase(), 'answers-' + engine + '.jsonl'),
    chars, mounts, data: data.dir, states2, theme, motif, asWritten: !!(opts && opts.asWritten),
  } };
}

// The job for a build folder an export just wrote (the desktop export: the
// real copy, its own data/ and screenpack). chars: [{ id, mount, def }].
function folderJob(engine, root, chars, roster) {
  const chk = checker(engine);
  if (chk.missing) return { problem: chk.missing };
  const cs = roster && roster.commonStates;
  const states2 = cs && cs.vpath && fs.existsSync(path.join(root, ...String(cs.vpath).split('/'))) ? String(cs.vpath) : null;
  let motif = null;
  if (roster && roster.motif && fs.existsSync(path.join(root, ...String(roster.motif).split('/')))) motif = String(roster.motif);
  return { job: {
    engine, mode: 'folder', root, wasm: chk.wasm, wasmSha: chk.sha256, wasmExec: wasmExec(),
    work: path.join(tmpBase(), engine + '-folder'), cacheFile: path.join(tmpBase(), 'answers-' + engine + '.jsonl'),
    chars, states2, motif,
  } };
}

// How the child is started: in a checkout, this Node on the .js; in the app,
// the app's own exe (a Node single-executable cannot run a .js it is handed:
// it always runs its embedded entry, sea-entry.cjs, which sends this
// environment variable's runs to compilecheck-child.js).
function childCommand() {
  let sea = false;
  try { sea = require('node:sea').isSea(); } catch (e) { sea = false; }
  if (sea || process.env.MUGEN_STUDIO_FORCE_SEA_CHILD === '1') return { cmd: process.execPath, args: [], env: { MUGEN_STUDIO_CHILD: 'compile-check' } };
  return { cmd: process.execPath, args: [path.join(__dirname, 'compilecheck-child.js')], env: {} };
}

// RUN A JOB: -> Promise<{ results: Map(id -> verdict), problems: [], checked,
// cached, ms }>. A verdict: { ok: true } | { ok: false, kind, def, file, line,
// message } | { ok: null, kind: 'timeout' | 'crash' | 'unread', message }.
//   perCharMs   no answer from the engine for this long: that character hangs
//   startMs     before the engine starts (reading, hashing, the cache)
//   totalMs     the whole run
//   child       { cmd, args } to start instead (the suite's stand-in checker)
//
// ONE RUN AT A TIME PER WORK FOLDER. Two runs of a bundle (the background
// check and an export's) share job.work: each child lays its characters out
// there and takes its files back out one by one when it ends, and the job file
// is named by this process and the round. Side by side, the first to finish
// took out files the other had yet to compile, which then failed on "open
// <file>: No such file or directory" - left out of the build, and kept in
// the cache under its content key, so the mark stayed until the character
// changed. A run that finds one going waits for it; by then the cache has
// most answers, so the wait costs little.
const RUNS = new Map();   // work folder (lowercased) -> the last run's settled promise
function run(job, opts) {
  const key = String(job.work || '').toLowerCase();
  const prev = RUNS.get(key) || Promise.resolve();
  const p = prev.then(() => runNow(job, opts));
  const tail = p.then(() => {}, () => {});
  RUNS.set(key, tail);
  tail.then(() => { if (RUNS.get(key) === tail) RUNS.delete(key); });
  return p;
}
function runNow(job, opts) {
  const o = Object.assign({ perCharMs: 60000, startMs: 10 * 60000, totalMs: 60 * 60000, onResult: null }, opts || {});
  const results = new Map();
  const problems = [];
  const skip = {};
  const t0 = Date.now();
  let checked = 0, cached = 0, round = 0;
  fs.mkdirSync(job.work, { recursive: true });
  const cmd = o.child ? Object.assign({ env: {} }, o.child) : childCommand();
  return new Promise((resolve) => {
    const finish = () => {
      for (const c of job.chars) if (!results.has(c.id)) results.set(c.id, { ok: null, kind: 'crash', message: 'the check never got to this character' });
      resolve({ results, problems, checked, cached, ms: Date.now() - t0 });
    };
    const once = () => {
      round++;
      const jobFile = path.join(job.work, 'job-' + process.pid + '-' + round + '.json');
      fs.writeFileSync(jobFile, JSON.stringify(Object.assign({}, job, { skip })));
      let child;
      try {
        child = spawn(cmd.cmd, cmd.args.concat([jobFile]), {
          cwd: job.mode === 'folder' ? job.root : job.work,
          env: Object.assign({}, process.env, cmd.env),
          windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
        });
      } catch (e) {
        try { fs.unlinkSync(jobFile); } catch (x) { /* litter */ }
        problems.push('the compile check could not start (' + e.message + ')');
        return finish();
      }
      let buf = '', errTail = '', current = null, started = false, done = false, progress = false, timer = null, killedFor = null;
      const arm = () => {
        clearTimeout(timer);
        const left = o.totalMs - (Date.now() - t0);
        const wait = Math.min(started ? o.perCharMs : o.startMs, Math.max(1000, left));
        timer = setTimeout(() => {
          killedFor = Date.now() - t0 >= o.totalMs ? 'total' : (current ? 'char' : 'start');
          try { child.kill(); } catch (e) { /* already gone */ }
        }, wait);
      };
      arm();
      child.stdout.on('data', (d) => {
        buf += d.toString('utf8');
        let i;
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i); buf = buf.slice(i + 1);
          let m;
          try { m = JSON.parse(line); } catch (e) { continue; }
          if (m.t === 'start') { started = true; current = m.id; arm(); continue; }
          if (m.t === 'result') {
            const v = { ok: m.ok, kind: m.kind || null, def: m.def || null, file: m.file || null, line: m.line || null, shipLine: m.shipLine || null, message: m.message || null, cached: !!m.cached };
            if (Array.isArray(m.needs) && m.needs.length) v.needs = m.needs;
            results.set(m.id, v);
            if (m.ok !== null && m.ok !== undefined && m.kind !== 'missing-def') { if (m.cached) cached++; else checked++; }
            progress = true;
            if (current === m.id) current = null;
            if (o.onResult) { try { o.onResult(m.id, v); } catch (e) { /* the caller's */ } }
            arm();
            continue;
          }
          if (m.t === 'error') { problems.push(String(m.message || 'the compile check stopped')); continue; }
          if (m.t === 'done') done = true;
        }
      });
      child.stderr.on('data', (d) => { errTail = (errTail + d.toString('utf8')).slice(-2000); });
      child.on('close', () => {
        clearTimeout(timer);
        try { fs.unlinkSync(jobFile); } catch (x) { /* litter */ }
        if (done) return finish();
        if (killedFor === 'total') { problems.push('the compile check ran out of time (' + Math.round(o.totalMs / 60000) + ' min) and was stopped'); return finish(); }
        if (current) {
          const why = killedFor === 'char'
            ? { ok: null, kind: 'timeout', message: 'the checker gave no answer in ' + Math.round(o.perCharMs / 1000) + ' s' }
            : { ok: null, kind: 'crash', message: errTail ? 'the checker stopped on it: ' + errTail.trim().split(/\r?\n/).slice(-2).join(' | ') : 'the checker stopped on it' };
          skip[current] = why;
          results.set(current, why);
          if (o.onResult) { try { o.onResult(current, why); } catch (e) { /* the caller's */ } }
          if (round < job.chars.length + 2) return once();
        }
        if (!progress || round > 3) {
          // whole sentences, one per shape, so each one is a key the pages translate
          const last = errTail ? errTail.trim().split(/\r?\n/).slice(-3).join(' | ') : '';
          const waited = Math.round(o.startMs / 1000);
          if (killedFor === 'start') problems.push(last ? 'the compile check stopped before it finished (nothing came back in ' + waited + ' s): ' + last : 'the compile check stopped before it finished (nothing came back in ' + waited + ' s)');
          else problems.push(last ? 'the compile check stopped before it finished: ' + last : 'the compile check stopped before it finished');
          return finish();
        }
        return once();
      });
    };
    once();
  });
}

// What an export does with a check: the ids to leave out, and the summary its
// notes and log carry. engine: 'web' | 'desktop'.
function summary(engine, res, problem) {
  const s = { engine, word: ENGINES[engine] ? ENGINES[engine].word : engine, ran: !problem, problem: problem || null, leftOut: [], unknown: [], checked: 0, cached: 0, ms: 0 };
  if (problem || !res) return s;
  s.checked = res.checked; s.cached = res.cached; s.ms = res.ms;
  if (res.problems.length) { s.ran = false; s.problem = res.problems.join('; '); }
  for (const [id, v] of res.results) {
    if (v.ok === false) s.leftOut.push(Object.assign({ id }, v));
    else if (v.ok !== true) s.unknown.push(Object.assign({ id }, v));
  }
  return s;
}

// THE READERS OF A FOLDER THE CHECK LEAVES OUT. Divesim compiles with
// Dhalsim's Normal.st, which ships because Dhalsim is on the roster; when the
// check leaves Dhalsim out, his folder no longer ships (leftOutRoster), and
// Divesim would fail to load in the game. Each answer names the shipped
// folders it read (the child's needs: [{ mount, vpath }]); a character whose
// folder is gone from the cut roster goes too, round after round (a reader
// of a reader). onResult hears each one, as it heard the engine's answers.
function readersOf(roster, res, onResult) {
  if (!res || !res.results || !roster) return;
  for (let round = 0; round < 1000; round++) {
    const gone = [...res.results].filter(([, v]) => v.ok === false).map(([id]) => id);
    if (!gone.length) return;
    const ships = new Set(CL.shippedMounts(leftOutRoster(roster, gone)).map((m) => String(m.mount).toLowerCase()));
    let moved = false;
    for (const [id, v] of res.results) {
      if (v.ok !== true || !v.needs) continue;
      const miss = v.needs.find((n) => !ships.has(String(n.mount).toLowerCase()));
      if (!miss) continue;
      const file = miss.vpath;
      const w = { ok: false, kind: 'compile-fail', def: v.def, file: null, line: null, shipLine: null,
        message: 'it opens ' + file + ', and that character is left out of this build', cached: v.cached };
      res.results.set(id, w);
      moved = true;
      if (onResult) { try { onResult(id, w); } catch (e) { /* the caller's */ } }
    }
    if (!moved) return;
  }
}

// Check a roster for one engine, as the build would ship it. -> summary.
async function checkRoster(engine, roster, opts) {
  const j = bundleJob(engine, roster, opts);
  if (j.problem) return summary(engine, null, j.problem);
  let res;
  try { res = await run(j.job, opts); } catch (e) { return summary(engine, null, 'the compile check failed (' + (e && e.message || e) + ')'); }
  readersOf(roster, res, opts && opts.onResult);
  return summary(engine, res);
}
// Check the characters a build folder carries (the desktop export's copy).
async function checkFolder(engine, root, chars, roster, opts) {
  const j = folderJob(engine, root, chars, roster);
  if (j.problem) return summary(engine, null, j.problem);
  let res;
  try { res = await run(j.job, opts); } catch (e) { return summary(engine, null, 'the compile check failed (' + (e && e.message || e) + ')'); }
  // the roster this folder was exported from: his, less the characters the
  // first check left out (they are not among chars)
  if (roster) {
    const have = new Set((chars || []).map((c) => String(c.id).toLowerCase()));
    const pre = (roster.chars || []).filter((c) => c && !c.kind && c.select && c.folder && !have.has(String(c.mountAs || c.folder).toLowerCase())).map((c) => c.mountAs || c.folder);
    readersOf(pre.length ? leftOutRoster(roster, pre) : roster, res, opts && opts.onResult);
  }
  return summary(engine, res);
}

// The export's log lines (the desktop export prints them with "desktop: ").
function logLines(s) {
  const out = [];
  if (!s) return out;
  if (!s.ran) out.push('the compile check did not run for this build (' + (s.problem || 'no checker') + '): characters were NOT checked, and one that does not compile will stop the game when it loads');
  for (const x of s.leftOut) {
    out.push((x.def || 'chars/' + x.id) + ' left out of this build: it does not compile on this engine ('
      + (x.file ? x.file + (x.line ? ':' + x.line : '') + (x.shipLine ? ' (line ' + x.shipLine + ' in the build\'s copy)' : '') + ': ' : '') + (x.message || x.kind) + '). Its cell is an unused cell, so everyone else keeps their place');
  }
  for (const x of s.unknown) out.push((x.def || 'chars/' + x.id) + ' was not checked (' + (x.message || x.kind) + '): it stays in the build');
  return out;
}

// ---- THE CHARACTERS PAGE: in the background, after the bundle is read ----
// One run at a time, web then desktop; a read while a run is going marks it
// to run again when it ends (the cache makes that cheap). The page asks
// /api/compile-check for state() and draws its marks from it.
const BG = { running: false, again: null, at: null, engines: {}, verdicts: { web: new Map(), desktop: new Map() }, listeners: [] };
function background(readRoster) {
  if (BG.running) { BG.again = readRoster; return; }
  BG.running = true;
  BG.again = null;
  (async () => {
    let roster;
    try { roster = readRoster(); } catch (e) { roster = null; }
    if (roster) {
      for (const engine of ['web', 'desktop']) {
        const live = new Map();
        const s = await checkRoster(engine, roster, { onResult: (id, v) => live.set(id, v) });
        BG.verdicts[engine] = live;
        BG.engines[engine] = { ran: s.ran, problem: s.problem, checked: s.checked, cached: s.cached, ms: s.ms, leftOut: s.leftOut.length, unknown: s.unknown.length };
        for (const f of BG.listeners) { try { f(engine, s); } catch (e) { /* a listener's own */ } }
      }
      BG.at = new Date().toISOString();
    }
    BG.running = false;
    if (BG.again) background(BG.again);
  })();
}
function onBackground(f) { BG.listeners.push(f); }
// The marks, per character: { running, at, engines, chars: { id: { web, desktop } } }
// where each side is null (compiles, or not checked yet) or { file, line,
// message, kind } (will not load), or { unknown, message }.
function state() {
  const chars = {};
  for (const engine of ['web', 'desktop']) {
    for (const [id, v] of BG.verdicts[engine]) {
      if (v.ok === true) continue;
      if (!chars[id]) chars[id] = { web: null, desktop: null };
      chars[id][engine] = v.ok === false ? { file: v.file, line: v.line, shipLine: v.shipLine, message: v.message, kind: v.kind, def: v.def } : { unknown: true, kind: v.kind, message: v.message };
    }
  }
  const avail = {};
  for (const engine of Object.keys(ENGINES)) { const c = checker(engine); avail[engine] = c.missing ? { missing: c.missing } : { ok: true }; }
  return { running: BG.running, at: BG.at, engines: BG.engines, checkers: avail, chars };
}
// The web engine's left-out ids from the last background run (Test in
// Browser's build), or [] before one has finished.
function leftOutNow(engine) {
  return [...BG.verdicts[engine || 'web']].filter(([, v]) => v.ok === false).map(([id]) => id);
}

module.exports = { ENGINES, checker, engineData, leftOutRoster, bundleJob, folderJob, childCommand, run, summary, readersOf, checkRoster, checkFolder, logLines, background, onBackground, state, leftOutNow, tmpBase };
