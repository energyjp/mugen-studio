// THE F1 BOX ([Infobox Text]) of the Studio's own WebMUGEN screenpack
// (release-v2/data/ikemen1/system.def): its default text, and a bundle's own
// text (roster.infoboxText, Theme tab > F1 box text) made safe for the engine.
//
// vfslib writes the block into the build's copy of that screenpack, and only
// that one: a screenpack from themes/ or a project's own data/ikemen1 brings
// its own box. The release-v2 file still carries a copy of the default, but
// this module's text is what every build of it shows.
//
// WHAT THE ENGINE DOES WITH THE BLOCK (motif.go preprocessINIContent): every
// line up to the next line that starts with '[' is folded into ONE ini line,
// `text.text = <line>\n<line>...`, and the first two '%s' in it are replaced
// with the engine's version and build time. go-ini then reads that line, so:
//   ; and #   start a comment and cut the box from there (go-ini parser.go)
//   "  and `  open a quoted value
//   \         at the end continues the line, and the box is one line
//   %         '%s' becomes the engine's version
//   [         at the start of a line ends the block
// The motif is written as latin1 bytes (vfslib), so a character above U+00FF
// would be mangled: the text is kept to printable ASCII (accents dropped, so
// 'canción' reads 'cancion'). The box is about 54 characters wide, and longer
// lines run off it, so they are wrapped. It shows 12 lines, blank ones
// included: a 13th is cut by the bottom of the screen (measured 2026-11-29
// in a headless web build, 1280x720), so the rest is dropped.
'use strict';
const fs = require('fs');
const path = require('path');

const WIDTH = 54;
const MAX_LINES = 12;

// THE STUDIO'S VERSION, from studio-version.json beside the program (the
// checkout root, app/ in a portable copy: this file's own folder), as
// 'v' + the version, e.g. 'v2.6'. No file, a file that does not parse, or a
// version that is not plain dotted numbers (a kit ships no such file): ''.
// Up to 4 digits a part keeps the Welcome line inside WIDTH.
function readVersion(dir) {
  try {
    const v = JSON.parse(fs.readFileSync(path.join(dir, 'studio-version.json'), 'utf8').replace(/^﻿/, '')).version;
    const m = /^v?(\d{1,4}(?:\.\d{1,4}){0,3})$/.exec(String(v == null ? '' : v).trim());
    return m ? 'v' + m[1] : '';
  } catch (e) { return ''; }
}
const VERSION = readVersion(__dirname);

// A BUNDLE'S SITE VERSION (roster.siteVersion): what its loading screen, tab
// title and F1 box show (export.js copyBranded, vfslib's F1 stamp,
// tools/make-itch-zips.ps1 does the same in PowerShell). Written as is, as it
// always was ("v1.0", an imported build's own name for itself), with ONE
// special value: "studio" (any case, spaces around it ignored) follows the
// Studio, so the owner's own bundle says the version of the Studio it was
// exported with and nobody has to remember to bump it at a release. With no
// studio-version.json, "studio" shows no version at all, never the word
// itself. No key or '': no version, as before.
//
// It reads module.exports.VERSION, not the const, so a test can stand in a
// Studio with no studio-version.json.
function siteVersion(roster) {
  const v = roster ? roster.siteVersion : undefined;
  if (typeof v === 'string' && v.trim().toLowerCase() === 'studio') return module.exports.VERSION || '';
  return v || '';
}

// THE DEFAULT: Energy's WebMUGEN text, the placeholder every build of the
// Studio's screenpack ships with. Its Welcome line carries the Studio's
// version as the number alone, "(2.6)", from studio-version.json, so it
// never needs a hand edit at a release (it was a literal bumped by hand).
// No studio-version.json: no brackets at all. A bundle's site version is
// stamped over it at build time (vfslib, defaultText).
function defaultText(version) {
  return [
    'Welcome to Energy\'s WebMUGEN!' + (version ? ' (' + version + ')' : ''),
    '',
    '* P1: move WASD - punch I O P - kick K L and SEMICOLON',
    '* P2: move ARROWS - punch numpad 456 - kick numpad 123',
    '* Start: ENTER for P1, numpad ENTER for P2',
    '* Gamepads: plug in any time. Press a button to join.',
    '* ONLINE: press N (or LB) on the title screen.',
    '* Online needs the same build, characters, and theme.',
    '* Mod Studio page: add characters, stages, and themes.',
    '* Powered by the open-source Ikemen GO engine.',
    '* Thanks to Elecbyte and SuperSuehiro!',
    '* Stream energy.jp on Spotify!!!',
  ].join('\n');
}
const DEFAULT_TEXT = defaultText(VERSION.replace(/^v/, ''));

// A site version as the F1 box can take it (the box's rules, above: no
// ; # " % ` or backslash, printable ASCII, and no ')' to close the brackets
// early).
function boxVersion(v) {
  return String(v == null ? '' : v).replace(/[;#"%`\\)\r\n]/g, '').replace(/[^\x20-\x7e]/g, '');
}

// A few typed characters with a plain ASCII twin, before accents are dropped.
const TWINS = { '‘': "'", '’': "'", '“': "'", '”': "'", '–': '-', '—': '-', '…': '...',
  ' ': ' ', 'ß': 'ss', 'Æ': 'AE', 'æ': 'ae', 'Ø': 'O', 'ø': 'o', '¿': '', '¡': '' };

function wrap(line) {
  const out = [];
  // A bullet's next lines start under its text.
  const indent = /^\s*\*\s/.test(line) ? '  ' : '';
  let rest = line;
  while (rest.length > WIDTH) {
    let cut = rest.lastIndexOf(' ', WIDTH);
    if (cut <= indent.length) cut = WIDTH;
    out.push(rest.slice(0, cut).replace(/\s+$/, ''));
    rest = indent + rest.slice(cut).replace(/^\s+/, '');
  }
  out.push(rest);
  return out;
}

// clean(text) -> { text, notes }: the text the engine can show, and what was
// changed ('chars' removed, 'ascii' accents or other letters dropped,
// 'bracket' a line's leading '[' removed, 'wrapped', 'cut' past MAX_LINES).
// Blank or nothing left: the default.
function clean(input) {
  const notes = new Set();
  let s = String(input == null ? '' : input).replace(/\r\n?/g, '\n').replace(/\t/g, ' ');
  s = s.replace(/[‘’“”–—… ßÆæØø¿¡]/g, (c) => TWINS[c]);
  const ascii = s.normalize('NFD').replace(/[̀-ͯ]/g, '');
  const kept = ascii.replace(/[^\n\x20-\x7e]/g, '');
  if (kept !== s) notes.add('ascii');
  s = kept;
  const safe = s.replace(/[;#"%`\\]/g, '');
  if (safe !== s) notes.add('chars');
  let lines = [];
  for (let line of safe.split('\n')) {
    line = line.replace(/\s+$/, '');
    if (/^\s*\[/.test(line)) { notes.add('bracket'); line = line.replace(/^\s*\[+\s*/, ''); }
    if (line.length > WIDTH) { notes.add('wrapped'); lines.push(...wrap(line)); } else lines.push(line);
  }
  while (lines.length && !lines[0].trim()) lines.shift();
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  if (lines.length > MAX_LINES) { notes.add('cut'); lines = lines.slice(0, MAX_LINES); }
  if (!lines.length) return { text: DEFAULT_TEXT, notes: [], usedDefault: true };
  return { text: lines.join('\n'), notes: [...notes], usedDefault: false };
}

// The text a bundle's build shows: its own (cleaned), else the default.
function textFor(roster) {
  const own = roster && typeof roster.infoboxText === 'string' ? roster.infoboxText : '';
  return own.trim() ? clean(own) : { text: DEFAULT_TEXT, notes: [], usedDefault: true };
}

// The [Infobox Text] block of a system.def replaced with `text`: the header
// and its lines up to the first comment or section line (the warning and
// separator comments around it stay), in the file's own line endings.
// No block: the def as it was.
const BLOCK = /^[ \t]*\[[ \t]*Infobox[ \t]+Text[ \t]*\][^\r\n]*(?:\r?\n(?![ \t]*[;[])[^\r\n]*)*/mi;
function setBlock(def, text) {
  if (!BLOCK.test(def)) return def;
  const eol = /\r\n/.test(def) ? '\r\n' : '\n';
  const body = ['[Infobox Text]', ...String(text).split('\n'), ''].join(eol);
  return def.replace(BLOCK, () => body);
}

module.exports = { WIDTH, MAX_LINES, VERSION, DEFAULT_TEXT, readVersion, siteVersion, defaultText, boxVersion, clean, textFor, setBlock };
