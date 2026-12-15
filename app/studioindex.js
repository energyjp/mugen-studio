'use strict';
// THE BUILD'S FILE INDEX, WORKED OUT BESIDE THE SERVER (the cards first).
//
// /api/studio used to answer only once the web build's whole file index was
// built - every character's shipped copy with its repairs (vfslib.build) - for
// the cards' MB labels, their "missing N files" buttons and the screenpack
// list. On a 216-character build that was 1.5 s of a warm open and 11 s of a cold one (the
// first open after any update, whose code change drops the disk caches), and
// the server's one thread answered nothing else meanwhile: not a portrait, not
// a font. Now the page asks for the cards (/api/studio?cards=1, everything
// else), draws them, and asks /api/studio-index for the rest, which is worked
// out HERE, in one worker thread, by the same code (modlib.studioIndex). The
// header's build size (/api/build-size, exportsize.js: two more builds) is
// worked out here too. readonlyscan.js does the same for a build opened
// read-only, and that one is left as it is: there the index is one match at a
// time, kept in the server's memory, which a worker cannot see.
//
// ONE WORKER, ONE JOB AT A TIME, in the order asked: two builds side by side
// on one disk only make both slower. An ask for a job that is already waiting
// its turn joins it; one asked while the same job RUNS waits for a fresh run,
// since the files may have changed after that one began. The worker lives as
// long as the server and keeps its memos warm between jobs. It holds the
// process only while a job is out (ref, then unref with the answer).
//
// WHAT A WORKER WOULD GET WRONG, and what is done about it:
// - The bundle. layout.js reads the layout file when it loads, and a bundle
//   switch rewrites that file before the server restarts: a worker started in
//   between would read the other bundle. So the worker is handed the folders
//   this server resolved and refuses to run on any others.
// - The environment (IKEMEN_V2) is copied when the worker starts: checked the
//   same way.
// - Its own memos are separate: all of them on this path are stamped by the
//   files they read, so the worker's are only colder, never wrong. The one
//   memo cleared by a call (modlib's card diagnosis, invalidateDiag) is never
//   worked out here.
// - Its disk caches (diskmemo.js) are turned on in the worker itself and saved
//   after every job: a worker ended with the server runs no exit handler.
// THE EXPORT NOTES' AUDIT runs here too (job 'notes', server.js
// startNotesAudit): one per export, about 13 s on a 216-character build, so an index or a build
// size asked during an export can wait that long behind it. It is never run on
// the server's thread: there the job answers nothing and the route audits as
// before (and the route takes back a notes job the worker has not started by
// the end of the build, for the same reason).
// IF THE WORKER CANNOT RUN (it will not start, or it refuses the bundle), the
// job runs on the server's thread as it did before this file, said once in the
// log - slower, never a different answer.
//
// Loaded through createRequire from an absolute path, as readonlyscan.js is:
// the packaged server (a Node single executable) only resolves built-in
// modules from code it did not load itself.
const path = require('path');

let worker = null;
let down = null;          // why the worker is not used (then jobs run here)
let current = null;       // { key, job, waiters }
const queue = [];         // [{ key, job, waiters }]
let jobs = 0;             // jobs started (the tests count runs with it)

function expected() {
  const layout = require('./layout.js');
  return {
    roster: layout.dir('roster.json'), cache: layout.dir('cache'), stages: layout.dir('stages'),
    music: layout.dir('music'), themes: layout.dir('themes'), readOnly: !!layout.readOnly,
    website: layout.WEBSITE_EXPORT, desktop: layout.DESKTOP_EXPORT, suffix: layout.EXPORT_SUFFIX || '',
    v2: process.env.IKEMEN_V2 || '',
  };
}

function warnOnce(why) {
  if (down) return;
  down = why;
  console.warn('Studio: the build index runs on the server thread (' + why + ')');
}

// Start the worker (server.js, at start, before any route can switch bundles).
function start() {
  if (worker || down) return;
  let layout;
  try { layout = require('./layout.js'); } catch (e) { return warnOnce('layout: ' + e.message); }
  if (layout.readOnly) { down = 'read-only build'; return; }   // readonlyscan.js's; quietly
  let Worker;
  try { ({ Worker } = require('worker_threads')); } catch (e) { return warnOnce('no worker threads'); }
  const self = path.join(__dirname, 'studioindex.js');
  const code = 'require("node:module").createRequire(' + JSON.stringify(self) + ')(' + JSON.stringify(self) + ').workerMain();';
  try {
    worker = new Worker(code, { eval: true, workerData: { expect: expected() } });
  } catch (e) {
    worker = null;
    return warnOnce('could not start: ' + (e && e.message || e));
  }
  worker.on('message', (m) => {
    if (m && m.refused) {
      // wrong bundle or environment: never use this worker again
      stopWorker();
      warnOnce(m.refused);
      return failCurrentAndGoOn();
    }
    const c = current;
    if (!c) return;
    current = null;
    if (worker) worker.unref();
    for (const w of c.waiters) { if (m && m.ok) w.resolve(m.value); else w.reject(new Error(String((m && m.error) || 'the index failed'))); }
    runNext();
  });
  worker.on('error', (e) => {
    stopWorker();
    warnOnce('stopped: ' + (e && e.message || e));
    failCurrentAndGoOn();
  });
  worker.on('exit', (code) => {
    if (!worker) return;
    stopWorker();
    warnOnce('exited (' + code + ')');
    failCurrentAndGoOn();
  });
  // After the listeners: adding the first 'message' listener refs the worker
  // again, and then a process with nothing else to do never ends.
  worker.unref();
}

function stopWorker() {
  const w = worker;
  worker = null;
  if (w) w.terminate().catch(() => {});
}

// A job the worker took and never answered: run it here, as one that never
// reached a worker would be.
function failCurrentAndGoOn() {
  const c = current;
  current = null;
  if (c) queue.unshift(c);
  setImmediate(runNext);
}

function runNext() {
  if (current || !queue.length) return;
  current = queue.shift();
  jobs++;
  if (worker) {
    // held while a job is out, so a caller waiting for it is not ended under it;
    // let go again with the answer (above)
    worker.ref();
    worker.postMessage({ job: current.job });
    return;
  }
  // no worker: here, as before
  const c = current;
  current = null;
  let value, error;
  try { value = runJob(c.job); } catch (e) { error = e; }
  for (const w of c.waiters) { if (error) w.reject(error); else w.resolve(value); }
  setImmediate(runNext);
}

// The job itself, in whichever thread runs it.
function runJob(job) {
  if (job.fn === 'index') return require('./modlib.js').studioIndex();
  if (job.fn === 'build-size') {
    const answer = require('./exportsize.js').forExport(job.kind, { public: !!job.public });
    // liteAutoMax: game data (content) over it makes Lite build start unticked
    // (lite/pack.js AUTO_MAX; the export decides the same on the real game.pak)
    if (job.kind !== 'desktop') answer.liteAutoMax = require('./lite/pack.js').AUTO_MAX;
    return answer;
  }
  // THE EXPORT NOTES' AUDIT, beside the export (server.js startNotesAudit). Only
  // in the worker: on the server's thread it would be the stall it exists to
  // take away, so there it answers nothing and the notes audit as before.
  if (job.fn === 'notes') {
    if (require('worker_threads').isMainThread) return { digests: {}, ms: 0, here: true };
    return require('./exportnotes.js').auditDigests(job.chars, { state: job.state });
  }
  throw new Error('no such job: ' + job.fn);
}

// -> Promise of the job's answer. `key` names the job: an ask for a job that
// is waiting its turn joins it.
function ask(key, job) {
  if (!worker && !down) start();
  return new Promise((resolve, reject) => {
    const waiting = queue.find((q) => q.key === key);
    if (waiting) { waiting.waiters.push({ resolve, reject }); return; }
    queue.push({ key, job, waiters: [{ resolve, reject }] });
    runNext();
  });
}

// What the log and the tests can see.
const status = () => ({ worker: !!worker, down, jobs, running: current ? current.key : null, queued: queue.map((q) => q.key) });

// ---- inside the worker -------------------------------------------------------
function workerMain() {
  const { parentPort, workerData } = require('worker_threads');
  let got;
  try { got = JSON.stringify(expectedHere()); } catch (e) { got = 'layout: ' + e.message; }
  const want = JSON.stringify(workerData.expect);
  if (got !== want) {
    parentPort.postMessage({ refused: 'the bundle on the disk is not this server\'s (a switch waiting for the restart?)' });
    return;
  }
  require('./diskmemo.js').enable();
  parentPort.on('message', (m) => {
    let reply;
    try { reply = { ok: true, value: runJob((m && m.job) || {}) }; } catch (e) { reply = { ok: false, error: String(e && e.message || e) }; }
    // saved now: a worker ended with the server runs no exit handler
    try { require('./diskmemo.js').flushAll(); } catch (e) { /* the answer is what matters */ }
    parentPort.postMessage(reply);
  });
}
// (in the worker: the same reading of layout.js, by this thread's own copy)
function expectedHere() { return expected(); }

module.exports = { start, ask, status, workerMain };
