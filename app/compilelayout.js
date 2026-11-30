'use strict';
//
// A BUNDLE'S CHARACTERS LAID OUT LIKE THE BUILD, for the engine's own Compile
// (GRAIL 3.2b2). Two callers:
//   - tools/compile-census-prep.js, the census of a whole bundle (a folder you
//     run the engine's census test in by hand), and
//   - compilecheck-child.js, the compile check the exports and the Characters
//     page run (compilecheck.js), which only writes the characters its cache
//     does not already have an answer for.
//
// The text is AS BOTH EXPORTS SHIP IT: hitprio.repairFor's answer (MUGEN's
// HitDef default, the AI switch release, the stray comma, the non-ASCII word,
// the flag comparison) over the character's own files, the same function the
// website build's overlay (vfslib) and the desktop export (desktop.js
// fixCopiedCharacters) call. Sprites, sounds and pictures are left out: Compile
// does not read them.
//
// Reads, never writes, the bundle. Nothing here requires layout.js: the child
// process gets every path it needs from its job.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const SKIP = /\.(sff|snd|mp3|ogg|wav|flac|png|pcx|act|fnt|mp4|webm|avi|zip|rar|7z|jpg|jpeg|bmp|gif|exe|dll|a4bk|bak|ttf|otf|webp|glb|gltf|bin|ico)$/i;
const MAX_TEXT = 8 * 1024 * 1024;
const STATE_TEXT = /\.(def|cns|st|cmd|air|zss|lua|const|txt|ini|inc)$|\.(st|cns)\d+$/i;

// Every text file under dir: [{ rel ('/' separated), abs, size, mtimeMs }], links
// skipped (a junction in a character folder is never followed), sorted.
// A text file of MAX_TEXT or more is not read. When it is a kind the engine
// compiles (STATE_TEXT) its rel goes into big[], if the caller passes one, and
// the check gives that character no verdict rather than a "missing file" one;
// anything else that big (a backup sprite file, a font) is simply not text.
function textFiles(dir, big) {
  const out = [];
  const walk = (d, pre) => {
    let ents;
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch (e) { return; }
    for (const e of ents) {
      const abs = path.join(d, e.name);
      let st;
      try { st = fs.lstatSync(abs); } catch (x) { continue; }
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) { walk(abs, pre + e.name + '/'); continue; }
      if (!st.isFile() || SKIP.test(e.name)) continue;
      if (st.size >= MAX_TEXT) { if (big && STATE_TEXT.test(e.name)) big.push(pre + e.name); continue; }
      out.push({ rel: pre + e.name, abs, size: st.size, mtimeMs: st.mtimeMs });
    }
  };
  walk(dir, '');
  return out.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
}

// A path a .def names, found in any letter case, as the engine and the exports
// find it.
const resolveIn = (dir) => (rel) => {
  let at = dir;
  for (const part of String(rel).split(/[\\/]+/).filter(Boolean)) {
    const exact = path.join(at, part);
    if (fs.existsSync(exact)) { at = exact; continue; }
    let names;
    try { names = fs.readdirSync(at); } catch (e) { return null; }
    const hit = names.find((n) => n.toLowerCase() === part.toLowerCase());
    if (!hit) return null;
    at = path.join(at, hit);
  }
  return at;
};

// The roster's characters, one per select line: { id (mountAs), mount, folder,
// def (relative to the folder) }. Empty cells (kind) and entries without a
// select path are not characters.
function rosterDefs(roster) {
  const out = [];
  for (const c of (roster && roster.chars) || []) {
    if (!c || c.kind || !c.select || !c.folder) continue;
    const def = String(c.select).split('/').slice(1).join('/');
    if (!def) continue;
    out.push({ id: c.mountAs || c.folder, mount: c.mountAs || c.folder, folder: c.folder, def });
  }
  return out;
}

// The state files as the exports ship them, for one def of a folder:
// Map(rel lowercased -> { rel, text, count, latches, commas, junk, compares }).
function repairedTexts(srcDir, defRel) {
  const H = require('./hitprio.js');
  const out = new Map();
  for (const h of H.repairFor(srcDir, defRel, { resolve: resolveIn(srcDir) })) {
    const rel = String(h.rel).split(path.sep).join('/');
    if (!out.has(rel.toLowerCase())) out.set(rel.toLowerCase(), Object.assign({}, h, { rel }));
  }
  return out;
}

// One character's text as the build ships it: [{ rel, buf }] in rel order,
// the repaired text where repairFor has one, else the file's own bytes.
// opts.asWritten: the files as the bundle has them (the census's
// --as-written, and the tests' "before the repair" case).
function shippedFiles(srcDir, defRel, opts) {
  const rep = opts && opts.asWritten ? new Map() : repairedTexts(srcDir, defRel);
  const files = [];
  const big = [];
  for (const f of textFiles(srcDir, big)) {
    const r = rep.get(f.rel.toLowerCase());
    let buf;
    if (r) buf = Buffer.from(r.text, 'latin1');
    else { try { buf = fs.readFileSync(f.abs); } catch (e) { continue; } }
    files.push({ rel: f.rel, buf });
  }
  return { files, repaired: rep, big };
}

const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

// ---- FILES A .DEF NAMES IN ANOTHER CHARACTER'S FOLDER ----------------------
// Divesim's def says `st1 = chars/Dhalsim/States/Normal.st`: a path from the
// GAME ROOT into Dhalsim's folder, which the build ships beside him (Dhalsim
// is on the roster, off the select screen). The check lays each character out
// alone, so without this the engine found nothing there and he was left out
// of a build he loads in. Now such a file goes into the layout at the path the
// engine opens, as the build ships it - when its folder ships in this build.
// One whose folder does not ship stays missing: the game would not load it.

// THE FOLDERS A BUILD SHIPS, as both exports pick them (vfslib.mountNames,
// ownsMount and rosteredDefNames; desktop.js copyCharacters): every folder the
// roster names, once, under its first entry's mountAs - excluded ones too
// (exclude only takes a character off the select screen) - with the defs the
// roster loads it with, in roster order (the repairs' order: the first answer
// for a file is the one the build keeps). -> [{ mount, folder, defs }]
function shippedMounts(roster) {
  const out = [];
  const byFolder = new Map();
  for (const c of (roster && roster.chars) || []) {
    if (!c || c.kind || !c.folder || !c.mountAs) continue;
    if (byFolder.has(c.folder)) continue;
    const m = { mount: String(c.mountAs), folder: c.folder, defs: [] };
    byFolder.set(c.folder, m);
    out.push(m);
  }
  for (const c of (roster && roster.chars) || []) {
    if (!c || c.kind || !c.folder || !c.select || !byFolder.has(c.folder)) continue;
    const def = String(c.select).split('/').slice(1).join('/');
    if (def) byFolder.get(c.folder).defs.push(def);
  }
  return out;
}

// The [Files] values Compile opens (compiler.go Compile: cmd, stcommon, st and
// st<n>; the census test's censusCharConstants: cns): the first [Files]
// section, the first value of each key (iniutils Parse keeps the first), each
// as written and as the engine decodes it (decodeShiftJIS). -> [{ key, vals }]
function defFileValues(defText) {
  const C = require('./public/ikemen/scenelib-core.js');
  const lines = C.stripBom(String(defText)).split('\n').map(C.trimGo);
  const files = new Map();
  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i];
    if (!ln || ln[0] !== '[') continue;
    const sec = C.noComment(ln);
    if (!sec || sec[sec.length - 1] !== ']') continue;
    let name = sec.slice(1, sec.indexOf(']'));
    const sp = name.indexOf(' ');
    if (sp >= 0) name = name.slice(0, sp + 1);
    if (name.toLowerCase() !== 'files') continue;
    for (i++; i < lines.length; i++) {
      if (lines[i] && lines[i][0] === '[') break;
      const line = C.noComment(lines[i]);
      const ia = line.search(/[= \t]/);
      if (ia <= 0) continue;
      const key = line.slice(0, ia).toLowerCase();
      const eq = line.indexOf('=');
      if (!files.has(key)) files.set(key, eq >= 0 ? C.trimGo(line.slice(eq + 1)) : '');
    }
    break;
  }
  const clean = (v) => v.replace(/"/g, '').replace(/\\/g, '/').trim();
  const out = [];
  for (const [key, raw] of files) {
    if (!/^(cmd|cns|stcommon|st[0-9]*)$/.test(key)) continue;
    const a = clean(raw), b = clean(C.decodeFilesValue(raw));
    const vals = [a, b].filter((v, i, all) => v && all.indexOf(v) === i);
    if (vals.length) out.push({ key, vals });
  }
  return out;
}

// WHERE THE ENGINE OPENS ONE OF THEM, when that is in a character folder the
// build ships under another name than the def's own layout folder. The
// engine's lookup (common.go SearchFile/LoadFile/FileExist, the same at
// 07c692fb): each root in turn - the def's folder, then the game root, then
// the screenpack's folder and data/ - joined with the value (filepath.Join,
// which folds "../"), and each candidate found as written or in any letter
// case (FileExist's glob). Only the first two can land under chars/: the
// def's folder with a value that climbs out of it ("../dhalsim/x.st"), and
// the game root with one that starts there ("chars/Dhalsim/x.st"). A file
// found in the def's own folder first is the character's own (the layout
// already has it), and a state file found nowhere is tried again with ".zss"
// added (stateCompile). -> { vpath, mount, rel, abs, size, mtimeMs } | null
//   defRel   the def, relative to its folder
//   own      { mount, find(rel) -> abs | null } the def's own folder
//   mountOf  (name) -> { mount, find(rel) } | null, a shipped folder by its
//            name under chars/, in any letter case
function findInBuild(defRel, value, own, mountOf) {
  const P = path.posix;
  const hit = (m, rest) => {
    const abs = m && m.find(rest);
    if (!abs) return null;
    let st;
    try { st = fs.statSync(abs); } catch (e) { return null; }
    if (!st.isFile()) return null;
    // a link inside the folder is never followed (textFiles skips them too)
    for (let p = abs; p.length > m.dir.length && p.startsWith(m.dir); p = path.dirname(p)) {
      try { if (fs.lstatSync(p).isSymbolicLink()) return null; } catch (e) { return null; }
    }
    const rel = m.relOf(abs);
    if (!rel || rel === '..' || rel.startsWith('../') || path.isAbsolute(rel)) return null;
    // a file the build leaves out of that folder is not there for the engine
    // (the exports' keep filter: keepRule below)
    if (m.keep && !m.keep(rel)) return null;
    return { vpath: 'chars/' + m.mount + '/' + rel, mount: m.mount, rel, abs, size: st.size, mtimeMs: st.mtimeMs };
  };
  const inChars = (p) => {
    const m = /^chars\/([^/]+)\/(.+)$/i.exec(p);
    if (!m || m[1] === '.' || m[1] === '..') return null;
    const f = mountOf(m[1]);
    // a mount name that is not one plain folder name is never a path to write
    if (!f || !SAFE_MOUNT(f.mount)) return null;
    return hit(f, m[2]);
  };
  const v = String(value).replace(/\\/g, '/');
  // 1. the def's folder
  const d = P.normalize(P.join(P.dirname(String(defRel).replace(/\\/g, '/')), v));
  if (d !== '..' && !d.startsWith('../')) {
    const mine = own.find(d);
    if (mine) { try { if (fs.statSync(mine).isFile()) return null; } catch (e) { /* not there */ } }
  } else {
    const r = inChars(P.normalize('chars/' + own.mount + '/' + d));
    if (r) return r;
  }
  // 2. the game root
  const g = P.normalize(v).replace(/^(\.\/)+/, '');
  if (g !== '..' && !g.startsWith('../') && !g.startsWith('/')) {
    const r = inChars(g);
    if (r) return r;
  }
  return null;
}

// Could this value land in a character folder at all? (a climb out of the
// def's folder, or a path from chars/) - everything else is the character's
// own file, the common data or the screenpack's, and needs no lookup here.
const MAY_CROSS = /(^|\/)\.\.(\/|$)|^(\.\/)*chars\//i;

// The files one def opens in a shipped character folder, as the engine finds
// them (findInBuild), each once, in [Files] order. folders: { own, mountOf }.
function crossFiles(srcDir, defRel, folders) {
  let text;
  try { text = fs.readFileSync(path.join(srcDir, defRel), 'latin1'); } catch (e) { return []; }
  if (!/\.\.|chars/i.test(text)) return [];
  const out = [];
  for (const { key, vals } of defFileValues(text)) {
    if (!vals.some((v) => MAY_CROSS.test(v))) continue;
    const zss = /^st[0-9]*$|^stcommon$/.test(key);
    let r = null;
    for (const v of vals) { r = MAY_CROSS.test(v) ? findInBuild(defRel, v, folders.own, folders.mountOf) : null; if (r) break; }
    if (!r && zss) for (const v of vals) { if (!/\.zss$/i.test(v) && MAY_CROSS.test(v)) { r = findInBuild(defRel, v + '.zss', folders.own, folders.mountOf); if (r) break; } }
    if (r && !out.some((o) => o.vpath.toLowerCase() === r.vpath.toLowerCase())) out.push(r);
  }
  return out;
}

// A folder as findInBuild reads it: { mount, dir, find, relOf, keep }.
// keep(rel): does the build ship this file of the folder (keepRule); none =
// every file is there (a build folder: the export already chose them).
function folderView(mount, dir, keep) {
  return { mount, dir, find: (rel) => resolveIn(dir)(rel), relOf: (abs) => path.relative(dir, abs).split(path.sep).join('/'), keep: keep || null };
}
const SAFE_MOUNT = (m) => !!m && !/[\\/:]/.test(String(m)) && m !== '.' && m !== '..';

// WHICH FILES OF A FOLDER THE BUILD SHIPS: vfslib.charKeepFilter's rule, which
// both exports apply (the website build's walkDir, desktop.js copyCharacters):
// a file one of the folder's rostered defs names (following the .def files
// they name), or one with a KEEP_EXTS extension. Copied, not required, since
// this module never loads layout.js; tools/test-compile-check.js holds the
// two to the same answers. A Dhalsim .zss or .sta file that no Dhalsim def
// names does not ship, so a def in ANOTHER folder that opens it fails in the
// game. -> (rel) -> bool, or null (everything ships: a def it cannot read).
const KEEP_EXTS = new Set(['.def', '.cns', '.st', '.cmd', '.air', '.act', '.txt']);
function keepRule(charDir, defNames) {
  const referenced = new Set();
  const seen = new Set();
  const collect = (defRel) => {
    if (seen.has(defRel)) return;
    seen.add(defRel);
    let text;
    try { text = fs.readFileSync(path.join(charDir, defRel), 'latin1'); } catch (e) { return; }
    const dir = path.posix.dirname(defRel.replace(/\\/g, '/'));
    for (const line of text.split(/\r?\n/)) {
      const m = /^\s*[\w.]+\s*=\s*(.+?)\s*(;.*)?$/.exec(line);
      if (!m) continue;
      const val = m[1].replace(/"/g, '').replace(/\\/g, '/');
      const rel = (dir === '.' ? val : dir + '/' + val).replace(/^\.\//, '');
      referenced.add(rel.toLowerCase());
      if (/\.def$/i.test(val)) collect(rel);
    }
  };
  try { for (const d of [].concat(defNames)) if (d) collect(d); } catch (e) { return null; }
  return (rel) => {
    const r = String(rel).toLowerCase();
    return referenced.has(r) || KEEP_EXTS.has(path.extname(r));
  };
}

// The answer's key for one character: the checker, everything every character
// compiles with (commonKey), the def, each text file's path and bytes, and the
// files it opens in other shipped folders (refs: [{ vpath, buf }], their path
// in the build and their bytes as the build ships them). cc3: the answers
// cached before the refs (cc2) left Divesim out, and are never read again.
function charKey(commonKey, defRel, files, refs) {
  const h = crypto.createHash('sha256');
  h.update('cc3\0' + commonKey + '\0' + String(defRel).toLowerCase() + '\0');
  for (const f of files) h.update(f.rel + '\0' + sha(f.buf) + '\0');
  for (const r of refs || []) h.update('ref\0' + r.vpath.toLowerCase() + '\0' + sha(r.buf) + '\0');
  return h.digest('hex');
}

// What every character compiles with besides its own folder: the engine's
// data/ files the default [Common] lists name (and common1.cns, a stcommon's
// last fallback), the bundle's common states (data/build.cns), and the
// screenpack's .cns/.st/.def (a stcommon's motif-folder fallback). Paths are
// relative to the layout root. -> { key, files: [{ vpath, buf }] }.
const COMMON_DATA = ['common.const', 'common.cmd', 'common1.cns', 'common1.cns.zss', 'functions.zss', 'action.zss', 'demo.zss', 'dizzy.zss',
  'guardbreak.zss', 'score.zss', 'system.zss', 'tag.zss', 'training.zss'];
function commonKey(checkerSha, parts) {
  const h = crypto.createHash('sha256');
  h.update('common1\0' + checkerSha + '\0');
  for (const p of parts) h.update(p.vpath.toLowerCase() + '\0' + sha(p.buf) + '\0');
  return h.digest('hex');
}

// The defs in a folder that are not on the roster but would compile as a
// character ([Files] with a cmd or st), for the census's "extra" lines.
function extraDefs(dir) {
  const out = [];
  let names;
  try { names = fs.readdirSync(dir); } catch (e) { return out; }
  for (const f of names) {
    if (!/\.def$/i.test(f)) continue;
    let txt;
    try { txt = fs.readFileSync(path.join(dir, f), 'latin1'); } catch (e) { continue; }
    if (/^\s*\[\s*files\s*\]/im.test(txt) && /^\s*(cmd|st\d*)\s*=/im.test(txt)) out.push(f);
  }
  return out;
}

// Write files under root, making folders as needed; returns the absolute paths
// written (so a caller can take exactly those back out, one by one).
function writeFiles(root, files) {
  const written = [];
  for (const f of files) {
    const abs = path.join(root, ...String(f.rel || f.vpath).split('/'));
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, f.buf);
    written.push(abs);
  }
  return written;
}

module.exports = { SKIP, MAX_TEXT, COMMON_DATA, textFiles, resolveIn, rosterDefs, repairedTexts, shippedFiles, charKey, commonKey, extraDefs, writeFiles, sha,
  shippedMounts, defFileValues, findInBuild, crossFiles, folderView, keepRule, SAFE_MOUNT };
