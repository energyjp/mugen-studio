'use strict';
//
// THE BACK OF THE BOOKLET: what an export hands its result page besides the
// folder (studio.html showExportCard, the NOTES page and the back cover).
//
//   forExport({ kind, roster, charFixes, budgetMs }) -> notes
//
// Two sources, both already the Studio's own:
//   - the CONTENT AUDIT (contentaudit.js, GRAIL 3.2b), headline tier only -
//     the "Breaks" band of the Audit card: files the def names that are not
//     there, fatal structure, and a literal state number no loaded file
//     defines in code the character runs. Run per character with pixel
//     comparison off (the Audit card's "check every character" sweep does the
//     same, about 0.12 s a character on the Main roster). An export of a big
//     build must not wait minutes for its notes, so the audit stops at
//     `budgetMs` and says how many it did not read; the Audit card reads them.
//   - WHAT THE EXPORT DID TO ITS COPY: the export's own charFixes (desktop.js
//     fixCopiedCharacters, the website build's vfslib overlay - one shape,
//     `{ file: 'chars/<mountAs>/<rel>', kind, ... }`), grouped by character.
//     The character's own files are only ever read; every repair is in the copy.
//
// THE COUNTS ARE THE STUDIO'S. `characters` is what the Characters tab counts
// (studio.html realChars: roster entries that are not an empty cell, kind
// dummy / random), `stages` the roster's stage list - of the roster the build
// was made from (a public website build: its publicChars cut).
//
// Nothing here writes a file, and nothing here is H-aware: the notes name
// state numbers, files and lines, never a state's label or a command's text,
// the way the Audit card does.
const path = require('path');

// The repairs each export makes in its copy, by kind (desktop.js
// fixCopiedCharacters / vfslib build). `audit` = a problem in the character's
// files the export repaired; `choice` = the owner's own setting carried out
// (portraits fitted, palettes added, slot order, the Command List written) -
// noted, not an audit finding.
const KINDS = {
  'ai-switch-release': 'audit',
  // straycomma.js: a comma before a flag trigger's = that the 2.5 engine refuses
  'stray-comma': 'audit',
  // straycomma.patchJunk: a non-ASCII word before a flag trigger's = (a
  // Shift-JIS full-width "!"), dropped the way MUGEN read it
  'stray-bytes': 'audit',
  // straycomma.patchCompare: another token the 2.4 engine skipped before a
  // flag trigger's = (Kuromaru's `p2statetype ! = A`), or >=, <=, := it read as =
  'flag-compare': 'audit',
  'v2-own-palettes': 'audit',
  'v1-base-palette': 'audit',
  'mugen-hit-priority': 'audit',
  'plus-frames': 'audit',
  'portrait-fit': 'choice',
  'palettes': 'choice',
  'palette-order': 'choice',
  // the Command List writer (cmdlist.js): on by default, switched per character
  // on the Moves page - the owner's setting carried out, not a repair
  'command-list': 'choice',
};

const realCharsOf = (roster) => ((roster && roster.chars) || []).filter((c) => c && !c.kind);

// One problem of the audit's headline, as a note line: what, and where (file:line).
function breaksOf(r) {
  const out = { missing: [], fatal: [], freezes: [] };
  for (const m of (r.load && r.load.missing) || []) out.missing.push({ key: m.key, rel: m.rel });
  for (const x of (r.structure || []).filter((s) => s.fatal)) out.fatal.push({ kind: x.kind, detail: x.detail, file: x.file || null, line: x.line || null });
  // freezes: one per state number, every place that asks for it
  const byN = new Map();
  for (const e of (r.states || []).filter((s) => s.tier === 'freezes' && s.n !== null && s.n !== undefined)) {
    if (!byN.has(e.n)) byN.set(e.n, { n: e.n, sites: [], definedIn: null });
    const f = byN.get(e.n);
    if (e.file && !f.sites.some((s) => s.file === e.file && s.line === e.line)) f.sites.push({ file: e.file, line: e.line || null });
    for (const nt of e.notes || []) {
      const m = /^defined only in (.+) \(not in \[Files\]\)$/.exec(nt);
      if (m) f.definedIn = m[1];
    }
  }
  out.freezes = [...byN.values()].sort((a, b) => a.n - b.n);
  return out;
}

function titleOf(kind, roster) {
  const set = (roster && roster.settings) || {};
  const wt = String(set['Config.WindowTitle'] || '').trim();
  if (kind === 'desktop' && wt && wt !== 'Ikemen GO') return wt;
  if (kind === 'web') return String(roster.siteTitle || '').trim() || 'WebMUGEN';
  return String((roster && roster.siteTitle) || '').trim();
}

// THE COMPILE CHECK (compilecheck.js summary) as the notes carry it: whether
// it ran, which engine, and one row per character it left out of this build
// (kind 'compile-fail' or 'compile-panic', the def, file:line and the engine's
// own message) or could not decide (kept in the build). The card words it
// (studio.html renderNotes); a check that did not run is a line of its own,
// never a silent pass.
function compileOf(cc) {
  if (!cc) return null;
  const row = (x) => ({ id: x.id, kind: x.kind || 'compile-fail', def: x.def || null, file: x.file || null, line: x.line || null, shipLine: x.shipLine || null, message: x.message || null });
  return {
    engine: cc.engine, ran: !!cc.ran, problem: cc.problem || null,
    leftOut: (cc.leftOut || []).map(row),
    unknown: (cc.unknown || []).map(row),
    checked: cc.checked || 0, cached: cc.cached || 0, ms: cc.ms || 0,
    folder: cc.folder ? { ran: !!cc.folder.ran, problem: cc.folder.problem || null } : null,
  };
}

// The characters the notes audit, once each, in roster order.
function charsOf(roster) {
  const seen = new Set();
  const chars = [];
  for (const c of realCharsOf(roster)) {
    if (!c.mountAs || seen.has(c.mountAs)) continue;
    seen.add(c.mountAs);
    chars.push({ id: c.mountAs, folder: c.folder || c.mountAs });
  }
  return chars;
}

// One character's audit as the notes keep it: { failed: true }, or whether it
// is worth a look, its headline count, its def and (headline > 0) its breaks.
function digestOf(r) {
  if (!r || !r.summary) return { failed: true };
  const d = { worth: !!r.summary.worthALook, headline: r.summary.headline, def: r.def };
  if (r.summary.headline > 0) d.breaks = breaksOf(r);
  return d;
}

const defaultAudit = (id) => require('./modlib.js').contentAudit(id, { dups: false });

// THE AUDIT BESIDE THE EXPORT. forExport audits every character after the
// build, on the server's thread (13-14 s of a 216-character build's exports, the server
// answering nothing meanwhile). It reads only files and needs nothing the build
// makes, so the routes start it with the export (startBeside), in the index
// worker (studioindex.js job 'notes'), over the roster as they found it.
// The worker's digests are a CACHE: forExport still walks the roster it is
// given (what shipped: a public cut, the compile check's leave-outs), takes a
// character's digest when it was made from the same folder and .def, and
// audits the rest here with the budget it always had, counted on this thread
// only. So the notes never read fewer characters than before and never freeze
// the server longer, whatever the worker managed.
const NOTES_BUDGET_MS = 20000;
// A worker that took the job and never answers (an audit that never ends)
// cannot hold the export: past this the notes go without it, naming who was
// not read. (Before, that audit froze the whole server.)
const NOTES_HANG_MS = NOTES_BUDGET_MS + 60000;
// what a digest was made from: the character's folder and its .def choice
// (modlib.charSource reads both from the roster)
const sourceKey = (c) => JSON.stringify([c.folder || c.mountAs, String(c.select || '')]);
function besideCharsOf(roster) {
  const seen = new Set();
  const out = [];
  for (const c of realCharsOf(roster)) {
    if (!c.mountAs || seen.has(c.mountAs)) continue;
    seen.add(c.mountAs);
    out.push({ id: c.mountAs, key: sourceKey(c) });
  }
  return out;
}

// The worker's side: each character's digest, in order, within its own budget.
// `state` (Int32Array over a SharedArrayBuffer) is the hand-off with the route:
// 0 waiting, 1 taken here, 2 taken back before it started (nothing is audited),
// 3 stopped while running (the export failed or gave up on it).
// -> { digests: { id: digest }, ms } or { cancelled: true }. A digestOf throw
// rejects the job, as it throws out of forExport on the server's thread.
function auditDigests(chars, { state, audit, budgetMs = NOTES_BUDGET_MS } = {}) {
  const run = audit || defaultAudit;
  const cell = state ? new Int32Array(state) : null;
  if (cell && Atomics.compareExchange(cell, 0, 0, 1) !== 0) return { cancelled: true };
  const t0 = Date.now();
  const digests = {};
  for (const c of chars || []) {
    if (cell && Atomics.load(cell, 0) !== 1) break;
    if (Date.now() - t0 > budgetMs) break;
    let r = null, threw = false;
    try { r = run(c.id); } catch (e) { threw = true; }
    const d = threw ? { failed: true } : digestOf(r);
    d.key = c.key;
    digests[c.id] = d;
  }
  return { digests, ms: Date.now() - t0 };
}

// The route's side. ask: studioindex.ask. -> a handle for finishBeside, and
// cancel() for the route's finally.
let besideJobs = 0;
function startBeside(roster, ask) {
  let chars = [];
  try { chars = besideCharsOf(roster || {}); } catch (e) { chars = []; }
  const state = new SharedArrayBuffer(4);
  const cell = new Int32Array(state);
  const p = Promise.resolve()
    .then(() => ask('notes:' + (++besideJobs), { fn: 'notes', chars, state }))
    .catch((e) => {
      console.warn('export notes: the audit beside the export failed (' + (e && e.message || e) + '); the notes audit after the build');
      return null;
    });
  return {
    p,
    state,
    // -> true when the worker had not started it (now it never will)
    takeBack: () => Atomics.compareExchange(cell, 0, 0, 2) === 0,
    // not started: never start; running: stop before the next character
    cancel: () => { if (Atomics.compareExchange(cell, 0, 0, 2) !== 0) Atomics.compareExchange(cell, 0, 1, 3); },
  };
}
// After the build. -> forExport's { digests, digestMs, budgetMs }. A job the
// worker has not started is taken back (it waited behind other jobs, or there
// is no worker): the notes audit here exactly as before. One it started is
// waited for (it ends within its budget and one character).
async function finishBeside(h, { hangMs = NOTES_HANG_MS } = {}) {
  const whole = { budgetMs: NOTES_BUDGET_MS };
  if (!h || h.takeBack()) return whole;
  let timer = null;
  const hung = new Promise((res) => { timer = setTimeout(() => res(HUNG), hangMs); });
  let got;
  try { got = await Promise.race([h.p, hung]); } finally { clearTimeout(timer); }
  if (got === HUNG) {
    h.cancel();
    console.warn('export notes: the audit beside the export did not answer in ' + Math.round(hangMs / 1000) + ' s; the notes name the characters they did not read');
    return { budgetMs: -1 };
  }
  if (!got || got.here || got.cancelled || !got.digests) return whole;
  return { digests: got.digests, digestMs: got.ms || 0, budgetMs: NOTES_BUDGET_MS };
}
const HUNG = Symbol('hung');

// `digests` / `digestMs`: what auditDigests already worked out (beside the
// export); a character it has (same id, made from the same folder and .def) is
// not audited again. The rest are audited here, within `budgetMs` of this
// thread's time, as before (a negative budget: none of them).
function forExport({ kind, roster, charFixes, budgetMs = 20000, audit, compileCheck, digests, digestMs } = {}) {
  roster = roster || {};
  const real = realCharsOf(roster);
  const chars = charsOf(roster);

  // what the export did, per character
  const fixes = {};
  const choices = {};
  for (const f of charFixes || []) {
    const parts = String(f.file || '').split('/');
    if (parts[0] !== 'chars' || !parts[1]) continue;
    const id = parts[1], rel = parts.slice(2).join('/');
    const group = KINDS[f.kind] === 'choice' ? choices : fixes;
    const k = f.kind || 'other';
    if (!group[k]) group[k] = [];
    let row = group[k].find((x) => x.id === id);
    if (!row) { row = { id, files: [], count: 0 }; group[k].push(row); }
    if (rel && !row.files.includes(rel)) row.files.push(rel);
    if (f.kind === 'mugen-hit-priority') row.count += f.hitdefs || 0;
    else if (f.kind === 'ai-switch-release') row.count += f.switches || 0;
    else if (f.kind === 'stray-comma') row.count += f.commas || 0;
    else if (f.kind === 'stray-bytes') row.count += f.words || 0;
    else if (f.kind === 'flag-compare') row.count += f.compares || 0;
    else if (f.kind === 'v2-own-palettes') { row.slots = (row.slots || []).concat(f.slots || []); row.count += (f.slots || []).length; }
    else if (f.kind === 'v1-base-palette') { row.count += f.replaced || 0; row.axis = (row.axis || 0) + ((f.axis || []).length); }
    else if (f.kind === 'plus-frames') { row.count += f.links || 0; row.unfixable = (row.unfixable || 0) + ((f.unfixable || []).length); }
    else row.count += 1;
  }

  // the audit's headline, within the budget
  const run = audit || defaultAudit;
  const have = digests || {};
  const keyOf = Object.create(null);
  for (const c of real) if (c.mountAs && !(c.mountAs in keyOf)) keyOf[c.mountAs] = sourceKey(c);
  const t0 = Date.now();
  const breaks = [];
  const skipped = [];
  let audited = 0, worth = 0, failed = 0;
  for (const c of chars) {
    let d = Object.prototype.hasOwnProperty.call(have, c.id) && have[c.id] && have[c.id].key === keyOf[c.id] ? have[c.id] : null;
    if (!d) {
      if (Date.now() - t0 > budgetMs) { skipped.push(c.id); continue; }
      let r = null;
      try { r = run(c.id); } catch (e) { failed++; continue; }
      d = digestOf(r);
    }
    if (d.failed) { failed++; continue; }
    audited++;
    if (d.worth) worth++;
    if (d.headline > 0) breaks.push(Object.assign({ id: c.id, def: d.def, headline: d.headline }, d.breaks));
  }

  return {
    kind,
    title: titleOf(kind, roster),
    characters: real.length,
    stages: ((roster && roster.stages) || []).length,
    chars,
    breaks,
    fixes,
    choices,
    audit: { audited, of: chars.length, skipped, failed, worthALook: worth, ms: (digestMs || 0) + Date.now() - t0 },
    compile: compileOf(compileCheck),
  };
}

module.exports = { NOTES_BUDGET_MS, NOTES_HANG_MS, forExport, auditDigests, startBeside, finishBeside, besideCharsOf, charsOf, digestOf, breaksOf, compileOf, KINDS };
