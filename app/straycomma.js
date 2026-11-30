// A STRAY COMMA BETWEEN A FLAG TRIGGER AND ITS "=", dropped in the copy a
// build ships.
//
// MUGEN characters ship with typos like `(p2Movetype,=H)` (Krauser in CvS
// Rev 2, Krauser.cmd:1750). MUGEN ran them, and so did our 2.4 engine: its
// checkEquality (compiler.go), used for every movetype/statetype comparison,
// skipped any token before the `=` in a CNS file. Upstream's 15b73490 ("flag
// triggers can push strings", in the 2.5 engine) lets these triggers be used
// bare, and decides by looking at the next token: `=` or `!=` is a
// comparison, anything else bare usage. The comma makes it bare, and the
// character fails to load with "Missing ')' before ,". The desktop export's
// upstream engine has the same lookahead.
//
// So the copy a build ships drops the commas, and only those: a run of commas
// directly followed by `=` or `!=`, right after a trigger the engine reads that
// way - the flag triggers (movetype, p2movetype, prevmovetype, statetype,
// p2statetype, prevstatetype, teammode, physics), hitdefattr and
// reversaldefattr, and the flag arguments of GetHitVar (attr, guardflag),
// HitDefVar (guardflag, hitflag) and ProjVar (attr, guardflag, hitflag). The
// result is the comparison the author meant (`p2Movetype=H`), which is what
// MUGEN and the 2.4 engine compiled. A comma followed by `=` can never start an
// argument, so no expression that compiles changes; one after anything else is
// left alone - `AnimElem = 2, = 3` is MUGEN's own two-part syntax. Text inside
// a string and after a `;` is never touched, and neither are .zss files (the
// engine compiles those strict, hitprio.repairFor skips them).
//
// The rest of what the 2.4 engine took there (a word or a lone `!` before the
// `=`, `>=` / `<=` / `:=` read as `=`, a HitDefAttr with no `=` at all) is
// patchCompare's, below.
//
// A NON-ASCII TOKEN BEFORE THE "=" (patchJunk), the same story. Japanese AI
// patches carry Shift-JIS typed with the IME on: Angelia Avallone's HAPPA AI
// (Angelia-Avallone-AI.cns:3555, :3599, :3621, :3641) has
// `EnemyNear(Var(36)),MoveType <81 49>= H`, 0x81 0x49 being the full-width
// "!" (U+FF01). The 2.4 engine's tokenizer read those bytes as one word
// ("\x81i": neither byte is one of its symbols), and checkEquality skipped it
// and found `=`: the 2.4 engine compiled `MoveType = H`, NOT `!=`. MUGEN 1.1
// ran the character (it is in the source build's select.def, the AI file is
// st8 of its def, and MUGEN compiles every state at load); MUGEN is closed,
// so what it read is an inference: a parser written for ASCII has no way to
// read those two bytes as "!", and Ikemen's tolerance there was written to
// load what MUGEN loads. So the copy drops the bytes and keeps the `=`: the
// comparison MUGEN ran, the one the AI was tuned under, not the one the author
// typed. Upstream's lookahead sees a word that is not `=` or `!=`, takes the
// trigger bare and fails with "Invalid data: \x81i" - a fatal engine error
// in the H Gallery and on the select screen alike.
//
// Dropped: a run of bytes 0x80-0xFF (a Shift-JIS pair's second byte may be
// ASCII, 0x40-0x7E, and goes with it) directly followed by `=` or `!=`, after
// whitespace or a `)` that ends one of the triggers above. Not covered:
// such bytes glued to the trigger's name (`MoveType<81 49>= H`: the 2.4
// engine read one unknown word there and refused it too), anywhere else in an
// expression, or in a .zss.
//
// THE OTHER TOKENS THE 2.4 ENGINE SKIPPED (patchCompare), the same story
// again. Kuromaru (cmd_kuro.txt:996) has `triggerall = p2statetype ! = A`: the
// `!` and the `=` are two tokens, the 2.4 checkEquality skipped the lone `!` and
// compiled `p2statetype = A` (NOT `!=`; the census test compiles both to the
// same bytecode on e8c3be2c), and upstream's lookahead takes p2statetype bare
// and dies on the `A` ("Invalid data: a", the whole game ends). Lucifer
// (LUCIFER-2.cns:2296) has `StateType ! = S` twice; android18_Silvan
// (18_AI.cns:1852) has `PlayerID(var(58)),Hitdefattr ,HA,HP`, no `=` at all,
// which the 2.4 engine compiled as `PlayerID(var(58)),0`. What MUGEN read is an
// inference (closed source): the characters ran there, and the 2.4 engine's
// tolerance was written to load what MUGEN loads, so the copy keeps the 2.4
// reading, not the author's intent - as for Angelia above. Details at
// patchCompare and hitdefattrNoEquals.
//
// Not covered: these forms in a .zss (strict on every engine), in the [Common]
// state files or a screenpack's common file (not a character's own state
// files), a value on the right that is not a plain flag word (`movetype x =
// H1`, which the 2.4 engine did load, reading only the first letter: kept out
// so the repair stays narrow; a quoted or computed value, which 2.4 refused), a
// trigger name with a non-symbol glued on (`MoveType~ = H`, one longer word to
// the engine, 2.4 refused it too), `>` / `<` (2.4 skipped them too and then
// found no `=`), and any other token 2.4 skipped (an operator, a parenthesis, a
// comma not directly before the `=`): the compile census (GRAIL 3.2b2) finds
// whatever a new bundle brings.
//
// hitprio.repairFor runs all three on the same state files it already
// rewrites, so every fix lands in one shipped text per file. The character's
// own files are only read.
'use strict';

// Triggers whose comparison the engine finds by looking at the next token.
const BARE = new Set([
  'movetype', 'p2movetype', 'prevmovetype',
  'statetype', 'p2statetype', 'prevstatetype',
  'teammode', 'physics', 'hitdefattr', 'reversaldefattr',
]);
// Function triggers, and the arguments that make them a flag comparison.
const CALL = {
  gethitvar: new Set(['attr', 'guardflag']),
  hitdefvar: new Set(['guardflag', 'hitflag']),
  projvar: new Set(['attr', 'guardflag', 'hitflag']),
};

// Where a line's code ends: the ';' outside a string.
function codeEnd(line) {
  let inStr = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') inStr = !inStr;
    else if (ch === ';' && !inStr) return i;
  }
  return line.length;
}

// The last top-level argument of an argument list, lowercased.
function lastArg(args) {
  let depth = 0, from = 0;
  for (let i = 0; i < args.length; i++) {
    const ch = args[i];
    if (ch === '(') depth++;
    else if (ch === ')') depth--;
    else if (ch === ',' && depth === 0) from = i + 1;
  }
  return args.slice(from).trim().toLowerCase();
}

// The name that ends right before `j` (letters, digits, _ and .), or ''.
// Scanned back by hand: a /[...]+$/ regex retries every start in a long run.
function tailWord(code, j) {
  let i = j;
  while (i > 0 && /[A-Za-z0-9_.]/.test(code[i - 1])) i--;
  return code.slice(i, j);
}

// Does the code before `at` end with a trigger whose comparison the engine
// looks ahead for? (whitespace before `at` skipped)
function flagBefore(code, at) {
  let j = at;
  while (j > 0 && /\s/.test(code[j - 1])) j--;
  if (j > 0 && code[j - 1] === ')') {
    let depth = 0, i = j - 1;
    for (; i >= 0; i--) {
      if (code[i] === ')') depth++;
      else if (code[i] === '(' && --depth === 0) break;
    }
    if (i < 0) return false;
    let k = i;
    while (k > 0 && /\s/.test(code[k - 1])) k--;
    const args = CALL[tailWord(code, k).toLowerCase()];
    return !!args && args.has(lastArg(code.slice(i + 1, j - 1)));
  }
  return BARE.has(tailWord(code, j).toLowerCase());
}

// One state file's text with those commas dropped. Returns { text, count,
// lines } (count 0: unchanged; lines are 1-based).
function patchText(text) {
  const src = String(text);
  const lines = src.split('\n');
  let count = 0;
  const at = [];
  const RUN = /,(?:\s*,)*(?=\s*!?=)/y;
  for (let n = 0; n < lines.length; n++) {
    const line = lines[n];
    const end = codeEnd(line);
    const code = line.slice(0, end);
    if (code.trim()[0] === '[') continue;          // a section header
    const eq = code.indexOf('=');                   // the parameter's own '='
    if (eq < 0) continue;
    let out = code.slice(0, eq + 1), inStr = false, hit = 0;
    for (let i = eq + 1; i < code.length; i++) {
      const ch = code[i];
      if (ch === '"') inStr = !inStr;
      if (ch === ',' && !inStr) {
        RUN.lastIndex = i;
        const m = RUN.exec(code);
        if (m && flagBefore(code, i)) {
          hit++;
          i += m[0].length - 1;
          continue;
        }
      }
      out += ch;
    }
    if (!hit) continue;
    lines[n] = out + line.slice(end);
    count += hit;
    at.push(n + 1);
  }
  return { text: count ? lines.join('\n') : src, count, lines: at };
}

// One state file's text (read as latin1) with the non-ASCII words before a
// flag trigger's `=` dropped. Returns { text, count, lines } like patchText.
function patchJunk(text) {
  const src = String(text);
  if (!/[\x80-\xff]/.test(src)) return { text: src, count: 0, lines: [] };
  const lines = src.split('\n');
  let count = 0;
  const at = [];
  // a Shift-JIS pair (lead 0x81-0x9F / 0xE0-0xFC, any second byte the
  // encoding allows), or any other high byte on its own
  const RUN = /(?:[\x81-\x9f\xe0-\xfc][\x40-\x7e\x80-\xfc]|[\x80-\xff])+(?=\s*!?=)/y;
  for (let n = 0; n < lines.length; n++) {
    const line = lines[n];
    if (!/[\x80-\xff]/.test(line)) continue;
    const end = codeEnd(line);
    const code = line.slice(0, end);
    if (code.trim()[0] === '[') continue;          // a section header
    const eq = code.indexOf('=');                   // the parameter's own '='
    if (eq < 0) continue;
    let out = code.slice(0, eq + 1), inStr = false, hit = 0;
    for (let i = eq + 1; i < code.length; i++) {
      const ch = code[i];
      if (ch === '"') inStr = !inStr;
      if (!inStr && ch >= '\x80' && (/\s/.test(code[i - 1]) || code[i - 1] === ')')) {
        RUN.lastIndex = i;
        const m = RUN.exec(code);
        if (m && flagBefore(code, i)) {
          hit++;
          i += m[0].length - 1;
          continue;
        }
      }
      out += ch;
    }
    if (!hit) continue;
    lines[n] = out + line.slice(end);
    count += hit;
    at.push(n + 1);
  }
  return { text: count ? lines.join('\n') : src, count, lines: at };
}

// The values the 2.4 engine read on the right of each trigger's comparison
// (e8c3be2c compiler.go: movetype/statetype read flag letters, physics its
// first letter, teammode one of four words, the attr ones trgAttr's state
// letters, guardflag/hitflag flagSub's letters with an optional +/-). The
// first word of the right side must be one of these for patchCompare to act.
const RHS = {
  movetype: /^[aih]+$/i, statetype: /^[scal]+$/i, physics: /^[scan]+$/i,
  teammode: /^(?:single|simul|turns|tag)$/i, attr: /^[sca]+$/i, flag: /^[hlmafdp]+$/i,
};
function rhsKind(name) {
  name = name.toLowerCase();
  if (/movetype$/.test(name)) return 'movetype';
  if (/statetype$/.test(name)) return 'statetype';
  if (name === 'physics' || name === 'teammode') return name;
  if (name === 'hitdefattr' || name === 'reversaldefattr' || name === 'attr') return 'attr';
  return 'flag';   // guardflag, hitflag
}
// The trigger (or flag argument) whose comparison flagBefore found at `at`.
function flagName(code, at) {
  let j = at;
  while (j > 0 && /\s/.test(code[j - 1])) j--;
  if (code[j - 1] !== ')') return tailWord(code, j);
  let depth = 0, i = j - 1;
  for (; i >= 0; i--) {
    if (code[i] === ')') depth++;
    else if (code[i] === '(' && --depth === 0) break;
  }
  return lastArg(code.slice(i + 1, j - 1));
}

// WHAT ELSE THE 2.4 ENGINE SKIPPED BEFORE A FLAG TRIGGER'S "=" (patchCompare).
// Its checkEquality read tokens until one ended in `=`: any other token was
// skipped (a word, a lone `!`), and `!=` made the comparison a NOT, any other
// token ending in `=` (`=`, `>=`, `<=`, `:=`) an equality. So the 2.4 engine
// compiled `p2statetype ! = A` (Kuromaru, cmd_kuro.txt:996: the `!` and the `=`
// two tokens) as `p2statetype = A`, `p2movetype x = H` as `p2movetype = H`,
// `movetype >= H` and `p2statetype := A` as `= H` / `= A`, and `statetype x !=
// S` as `!= S`. Upstream's lookahead takes the trigger bare when the next token
// is not `=` or `!=`, and the load dies ("Invalid data: a"). The copy gets the
// comparison the 2.4 engine compiled: the skipped tokens dropped, the operator
// written `=` or `!=`. Only after a trigger flagBefore names, only when the
// first token is a word or a lone `!` (never valid after a value) or the
// operator itself is `>=`, `<=` or `:=`, and only when the right side starts
// with a value the 2.4 engine read there (RHS). Commas are not skipped here
// (`ifelse(movetype, time = 2, 0)` is valid as it is; patchText takes only a
// comma directly before the `=`), nor operators, parentheses or strings. A
// bare HitDefAttr already reads a word or a lone `!` before its `=` on
// upstream (allowWrongHDA, then the 2.4 checkEquality: `hitdefattr x = SC, NA`
// compiles as it is), so after it only `>=` / `<=` are rewritten.
// A word runs to the next symbol (the engine's specialSymbols, compiler.go:11,
// whose only blanks are space, tab, CR and LF: a full-width space or a 0xA0
// byte is part of a word there): the lookahead keeps one word from being read
// as two, which would make the run's matching exponential on a long line.
const SYM = ' \\t\\r\\n!=<>()|&+\\-*/%,\\[\\]^:;{}#"';
const WORD = '[^' + SYM + ']+(?![^' + SYM + '])';
const SKIPPED = new RegExp('([ \\t]*)((?:(?:' + WORD + '|!(?!=))[ \\t]*)*)(!=|>=|<=|:=|=)([ \\t]*)([A-Za-z]+)(?![A-Za-z0-9_.])([+-]?)([ \\t]*\\(?)', 'y');
// Where the engine ends the trigger's name: a symbol right after the name
// (anything else, a `~` or a Shift-JIS byte glued to it, is one longer word
// there, which the 2.4 engine refused too), or any character after a `)`.
const ENDS_NAME = new RegExp('[' + SYM + ']');
function patchCompare(text) {
  const src = String(text);
  const lines = src.split('\n');
  let count = 0;
  const at = [];
  for (let n = 0; n < lines.length; n++) {
    const line = lines[n];
    const end = codeEnd(line);
    const code = line.slice(0, end);
    if (code.trim()[0] === '[') continue;          // a section header
    const eq = code.indexOf('=');                   // the parameter's own '='
    if (eq < 0) continue;
    let out = code.slice(0, eq + 1), inStr = false, hit = 0;
    for (let i = eq + 1; i < code.length; i++) {
      const ch = code[i];
      if (ch === '"') inStr = !inStr;
      // a token boundary right after a word or a ')'
      if (!inStr && ch !== '"' && i > 0 && /[A-Za-z0-9_.)]/.test(code[i - 1]) && !/[A-Za-z0-9_.]/.test(ch)
        && (code[i - 1] === ')' || ENDS_NAME.test(ch)) && flagBefore(code, i)) {
        SKIPPED.lastIndex = i;
        const m = SKIPPED.exec(code);
        const name = m ? flagName(code, i) : '';
        // a bare HitDefAttr reads a word or a lone `!` itself (upstream's
        // allowWrongHDA, through the 2.4 checkEquality): only `>=` / `<=` fail
        const own = name.toLowerCase() === 'hitdefattr' && !(code[i - 1] === ')')
          ? !m[2] && /^[<>]=$/.test(m[3]) : (m && (m[2] || /^[<>:]=$/.test(m[3])));
        if (name && own && !m[7].endsWith('(')
          && RHS[rhsKind(name)].test(m[5]) && (!m[6] || rhsKind(name) === 'flag')) {
          hit++;
          out += m[1] + (m[3] === '!=' ? '!=' : '=');
          i += m[1].length + m[2].length + m[3].length - 1;
          continue;
        }
      }
      out += ch;
    }
    const h = /^\s*trigger(?:all|\d+)\s*$/i.test(code.slice(0, eq)) ? hitdefattrNoEquals(out, eq + 1) : null;
    if (h) { out = h; hit++; }
    if (!hit) continue;
    lines[n] = out + line.slice(end);
    count += hit;
    at.push(n + 1);
  }
  return { text: count ? lines.join('\n') : src, count, lines: at };
}

// A HITDEFATTR WITH NO "=" AFTER IT AT ALL (android18_Silvan, 18_AI.cns:1852:
// `PlayerID(var(58)),Hitdefattr ,HA,HP`). The 2.4 checkEquality skipped every
// token to the end of the line looking for one ending in `=`, found none, and
// HitDefAttr in CNS took that error as `false` with a warning: the 2.4 engine
// compiled the trigger as `PlayerID(var(58)),0` (byte for byte, census test).
// Upstream reads a bare HitDefAttr before a comma and the load dies on the
// comma ("Invalid data: ,"). So the copy writes the `0` the 2.4 engine
// compiled and keeps the rest as a comment: `PlayerID(var(58)),0 ;Hitdefattr
// ,HA,HP`. Only a HitDefAttr outside any parentheses (inside them 2.4 swallowed
// the `)` too and refused the line), directly followed by a comma (upstream
// reads a bare HitDefAttr before anything else, valid as it is), with no `=`
// anywhere after it on the line (one there and 2.4 read past it: not this
// case), on a trigger line. Returns the new code, or null.
function hitdefattrNoEquals(code, from) {
  let depth = 0, inStr = false;
  for (let i = from; i < code.length; i++) {
    const ch = code[i];
    if (ch === '"') { inStr = !inStr; continue; }
    if (inStr) continue;
    if (ch === '(') depth++;
    else if (ch === ')') depth--;
    else if (depth === 0 && (ch === 'h' || ch === 'H') && !/[A-Za-z0-9_.]/.test(code[i - 1] || ' ')
      && /^hitdefattr(?![A-Za-z0-9_.])\s*,/i.test(code.slice(i)) && code.indexOf('=', i) < 0) {
      return code.slice(0, i) + '0 ;' + code.slice(i);
    }
  }
  return null;
}

module.exports = { patchText, patchJunk, patchCompare, flagBefore };
