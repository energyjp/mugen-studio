'use strict';
// INPUT HELD INTO A NETPLAY SESSION (2026-11-29). A netplay session reads both
// players' inputs from the synced stream, but the engine keeps each player
// slot's command buffer (how long every button and direction has been held)
// from before the session: synchronize() resets the net buffers, not the
// command lists. Before the session one page fed a slot from its own keyboard
// and the other page did not, so a key held through the connect counts
// differently on the two pages. A held direction repeats on different frames
// (the menu repeat runs off that count), a button still down reads as a fresh
// press on one page only, and the two character selects end on different
// fighters. The match then desyncs at its first rollback frame: different
// life, a different number of random draws, one side a state ahead.
//
// A lobby shows it most: every match is a new session, a few seconds after
// the last one, while the players may still hold or mash keys. On a CvS
// website build the second lobby match desynced every time in a test whose
// match host held forward from match 1 into match 2 ("No result", both to
// the back of the line, the same pair drawn again): the holder's page came
// into the select with forward held 14 frames, the other page with 0, and
// the cursors stopped 4 cells apart. The Kung Fu Man lobby test let its keys
// go after every match, so it never carried one in.
//
// The fix, Lua side and web only: the engine's start.lua wraps the global
// synchronize() so that a successful sync in a netplay session (netPlay():
// room codes, queues, lobbies, a replay) empties every command buffer. Both
// pages return from synchronize() at the same synced point, before the
// session's first input is read, so both start from the same empty buffers.
// Every Lua caller looks synchronize up as a global at call time, the
// Studio's own CASUAL and RANKED handlers in main.lua too. The engine's own
// per-match synchronize (inside game()) is Go and stays as it is: inside one
// session both pages already fed the buffers the same synced inputs.
// The desktop engine is untouched (no lobbies there; same Build ID rule as
// netbarrier.js). The engine-side fix is a BufReset of every command list in
// NetConnection.Synchronize and ReplayFile.Synchronize.

const MARK = '-- web: empty command buffers after a netplay sync (netinput.js)';

const LUA = [
  MARK,
  '-- A key held through the connect must count the same on both pages: the',
  '-- engine keeps each slot\'s held times from before the session, and only',
  '-- one page fed them. Both pages return from synchronize() at one synced',
  '-- point, before the session reads any input, so both empty them there.',
  'if type(synchronize) == \'function\' and type(commandBufReset) == \'function\' and type(netPlay) == \'function\' then',
  '\tlocal engineSynchronize = synchronize',
  '\tsynchronize = function(...)',
  '\t\tlocal ok = engineSynchronize(...)',
  '\t\tif ok and netPlay() then',
  '\t\t\tcommandBufReset()',
  '\t\tend',
  '\t\treturn ok',
  '\tend',
  'end',
  '',
];

// Patch the engine's start.lua text: the block goes right before its final
// `return start`, in the file's own line endings. Returns
// { text, patched, missing }: patched is 1 when the block went in, missing
// is true when there is no final `return start` to put it before. Already
// patched text comes back unchanged with patched 0.
function patchStartLua(text) {
  if (text.includes(MARK)) return { text, patched: 0, missing: false };
  const m = /(\r?\n)return start[ \t]*(\r?\n)?[ \t\r\n]*$/.exec(text);
  if (!m) return { text, patched: 0, missing: true };
  const eol = m[1];
  const at = m.index + m[1].length;
  const block = LUA.join(eol) + eol;
  return { text: text.slice(0, at) + block + text.slice(at), patched: 1, missing: false };
}

module.exports = { patchStartLua, MARK, LUA };
