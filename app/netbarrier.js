'use strict';
// THE LOADING BARRIER ON THE WEB (2026-11-29). Before a netplay match both
// pages load the fighters on the VS screen, then meet in the engine's loading
// barrier (netLoadingReady). The engine's start.lua only enters that barrier
// once THIS page has finished loading. Entering it stops this page's pre-match
// input stream: the engine sends the other side its end marker (int16 -1).
//
// On the browser engine a page that gets that marker while it is still
// loading counts its frames, and after 60 it ends the session by itself
// (netplay.go update(), NS_Stopped: 2.4's rule, kept on the web because the
// web engine has no network deadlines, platformNetDeadlines = false). So when
// one player's load runs more than about one second past the other's, the
// slower page quits the match on the VS screen with no error, the lobby gets
// no result and puts both players back in line, and the next match does the
// same thing. Two machines loading a build of six big fighters (add004's Tag)
// do that every time: the "No result for X vs Y" loop.
//
// The fix, Lua side and web only: enter the barrier as soon as leaving the VS
// screen is requested, which is decided by the synced counter and synced
// inputs, so both pages enter it on the same frame and nobody sits stopped
// while the other loads. The VS screen still waits for this page's own load
// before it leaves (readyToLeave keeps localDone), and the match's own
// synchronize waits for the other page with no deadline on the web. After the
// barrier the stream stays in NS_Stop, which the update counter never counts,
// and the barrier zeroes the net clock both sides check in synchronize.
//
// The same gate sits in start.f_selectLoading's loop (no VS screen loading),
// which both pages also reach on one synced frame. main.lua's -ip quick match
// has it too, but the web never starts a -ip match, so it is left alone.
// The desktop engine is untouched: it has its own deadlines (60 s to load).

const MARK = '-- web: barrier on the synced leave (netbarrier.js)';

const GATES = [
  {
    name: 'VS screen',
    re: /(\n\t\t\tlocal localDone = not loading\(\)\r?\n\t\t\t)if localDone and leaveRequested and not netReady then(\r?\n\t\t\t\tnetReady = netLoadingReady\(\))/,
    to: '$1if leaveRequested and not netReady then ' + MARK + '$2',
  },
  {
    name: 'f_selectLoading',
    re: /(\n\t\twhile loading\(\) or not netReady do\r?\n\t\t\t)if not loading\(\) then(\r?\n\t\t\t\tnetReady = netLoadingReady\(\))/,
    to: '$1if not netReady then ' + MARK + '$2',
  },
];

// Patch the engine's start.lua text. Returns { text, patched, missing }:
// patched counts the gates changed, missing names the gates whose anchor was
// not found. Already-patched text comes back unchanged with patched 0.
function patchStartLua(text) {
  if (text.includes(MARK)) return { text, patched: 0, missing: [] };
  let out = text, patched = 0;
  const missing = [];
  for (const g of GATES) {
    if (g.re.test(out)) { out = out.replace(g.re, g.to); patched++; } else missing.push(g.name);
  }
  return { text: out, patched, missing };
}

module.exports = { patchStartLua, MARK };
