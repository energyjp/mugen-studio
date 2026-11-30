'use strict';
// TEAM PLAY: one Lua mod, shipped by the website build and the desktop export
// alike as external/mods/mugen-studio/team-play.lua (the Mods tab can switch it
// off: modmgr.js, 'team-play'). Both engines load every .lua under
// external/mods after main.lua has built its tables, so this wraps stock
// functions instead of editing the engine's scripts - the desktop build runs
// the official release untouched.
//
// Four changes:
//
//  1. THE CPU TEAM STARTS AT YOUR TEAM SIZE. In Arcade the player also picks
//     the CPU team's mode, and that menu's size starts at the mode's minimum
//     (2) whatever the player picked for their own side - pick a team of 3,
//     then Tag or Simul for the CPU, and a 3v2 starts unless the size is
//     raised by hand. Every build.
//
//  2. THE SIZE ICONS SHOW THE HIGHLIGHTED MODE. A screenpack that puts every
//     team mode on the same spot (item spacing 0,0) gets every mode's size
//     icons drawn on that spot too, so the icons on screen are whichever mode
//     the engine drew last. While the menu draws, every mode shows the
//     highlighted mode's size; the real sizes are restored straight after.
//
//  3. ADD004 TAG: A TEAM OF 3 BY DEFAULT, AND THE PARTNER YOU TAG IN IS YOURS.
//     add004 (a system patch many MUGEN builds carry) turns Simul into tag,
//     and its tag mode is built for teams of three: Simul starts at 3 on a
//     fresh select screen (still 2-4 by hand; a size changed by the player
//     survives rematches, as stock). All but one member of a team
//     wait off-screen and a command swaps them. Stock setup makes every Simul
//     member past the leader a CPU, so the partner you tagged in fought on its
//     own. In a build whose add004 tag switch is on, a human side's Simul
//     partners take the side's controller instead - the stock setup already
//     routes that controller to them, only the CPU level is set to 0. Only
//     then, and never in co-op (nor in Training on the older engine, whose
//     setup already did it - opts.v2 below): in plain Simul three human-driven
//     fighters on one controller would all move together.
//
//  4. ADD004 TAG: TAG PLAYS AS SIMUL (2026-11-29). The engine's own Tag mode
//     runs a second tag system on top of add004's, and the fighters run off
//     screen. In an add004 tag build Simul and Tag are one mode: a
//     start.selectScreen.teamMenu hook drops the engine's Tag item when the
//     menu has Simul, and puts Simul in its place when it does not. Every
//     mode (Arcade, Versus, room-code co-op), on both engines. The online
//     queues and lobbies get the same through the online mod (queuemode.js
//     hookLua), which does not depend on this add-on being on.
//
// opts.v2: the text for the modern-input engine (IKEMEN_V2 builds; our web
// engine and upstream's official build alike). Its start.f_remapAI hands a
// side's controls to its leader's input after side select (or the automatic
// assignment that stands in for it), which need not be the side's own number,
// so the partners take the leader's input too. Without v2 the text is the one
// every build before the modern-input engine carried.
//
// v2 also covers TRAINING. The older engine's setup gave a Simul side's
// partners that side's controller everywhere, Training included, so the mod
// left Training alone. The modern-input engine's setup gives them no input at
// all after side select (only the leader and Tag members get one), so in an
// add004 tag build the partner you tagged in during Training stood still: no
// CPU, and an empty controller. The v2 text hands Training's partners the
// leader's input too; the dummy side is the CPU's and is left alone.

const fs = require('fs');

// Is add004's tag system on in this common state file? add004 keeps its
// switches as a bit field in var(7) of its main helper, set in the block marked
// ";;>>@Config.System_Switch>>": one assignment of the starting value (every
// feature on) followed by lines that each flip a feature off - commented out
// when the feature stays on. The tag system is bit 1024. var(7) is reused by
// other helpers further down the file, so only that block is read.
//
// Returns { add004, tag, why }.
function add004Tag(text) {
  const src = String(text || '');
  if (!/^\s*\[\s*statedef\s+190190\s*\]/im.test(src)) {
    return { add004: false, tag: false, why: 'no add004 tag states (190190) in the common states' };
  }
  const lines = src.split(/\r?\n/);
  const code = (l) => l.split(';')[0];
  for (let i = 0; i < lines.length; i++) {
    if (!/>>@Config\.System_Switch>>/.test(lines[i])) continue;
    let value = null;
    const flips = [];
    let started = false;
    for (let j = i + 1; j < lines.length && j < i + 60; j++) {
      const c = code(lines[j]);
      if (/^\s*\[\s*state/i.test(c)) {
        if (started) break;          // the next controller: the block is over
        started = true;
        continue;
      }
      const init = /var\(7\)\s*:=\s*(\d+)\s*(?:\|\||$)/i.exec(c);
      if (init && !/\^/.test(c)) value = Number(init[1]);
      const flip = /var\(7\)\s*:=\s*\(\s*var\(7\)\s*\^\s*(\d+)\s*\)/i.exec(c);
      if (flip) flips.push(Number(flip[1]));
    }
    if (value === null) continue;    // the header's index of marks, not the block
    for (const f of flips) value ^= f;
    const tag = (value & 1024) !== 0;
    return { add004: true, tag, why: tag ? 'add004 tag system switched on' : 'add004 tag system switched off in System_Switch' };
  }
  return { add004: true, tag: false, why: 'add004 states found but no System_Switch block to read' };
}

// The add004 answer for a bundle, read from the build's own common states file
// (buildimport registers it as roster.commonStates).
function add004TagForBundle(statesFile) {
  if (!statesFile) return { add004: false, tag: false, why: 'the bundle lists no common states of its own' };
  let text;
  try { text = fs.readFileSync(statesFile, 'latin1'); } catch (e) { return { add004: false, tag: false, why: 'common states file unreadable' }; }
  return add004Tag(text);
}

// THE ADD004 ANSWER FOR THE ACTIVE BUILD: the one helper the website build
// (team-play.lua and the online mod's match mode), the Studio's Online tab
// (server.js hostingState) and the game page's brand block (export.js and
// Test in Browser) all ask, so the four never disagree.
//
// Two copies of add004's common states can ship. The one characters RUN is
// the motif folder's (`stcommon = common1.cns` is looked up in the motif's
// folder before data/, GRAIL "stcommon"), so it is read first: common1.cns,
// then any other .cns/.st in that folder carrying the System_Switch block.
// The build's own data/build.cns (roster.commonStates) is the answer only
// when the motif folder has no add004 copy. When both are add004 and their
// tag switches differ, the motif copy still wins and `disagree` says so.
//
// Returns { add004, tag, why, source: 'motif' | 'build' | null, file, disagree }
// (file: the motif copy read, as <folder>/<name>).
function add004TagForBuild(roster, L) {
  const path = require('path');
  L = L || require('./layout');
  const r = roster || {};
  let motif = null;
  const folder = String(r.motif || '').replace(/^data\//i, '').split('/');
  if (folder.length > 1 && folder[0]) {
    let dir = null;
    try { dir = path.join(L.dir('themes'), folder[0]); } catch (e) { dir = null; }
    let names = [];
    try { names = dir ? fs.readdirSync(dir).filter((n) => /\.(cns|st)$/i.test(n)) : []; } catch (e) { names = []; }
    names.sort((a, b) => (/^common1\.cns$/i.test(b) ? 1 : 0) - (/^common1\.cns$/i.test(a) ? 1 : 0) || (a < b ? -1 : a > b ? 1 : 0));
    for (const n of names) {
      let text = null;
      try { text = fs.readFileSync(path.join(dir, n), 'latin1'); } catch (e) { text = null; }
      if (!text || !/>>@Config\.System_Switch>>/.test(text)) continue;
      const a = add004Tag(text);
      if (a.add004) { motif = Object.assign(a, { file: n }); break; }
    }
  }
  let build = null;
  try {
    const bi = require('./buildimport');
    build = add004TagForBundle(bi.buildStates(L) ? bi.buildStatesPath(L) : null);
  } catch (e) { build = { add004: false, tag: false, why: 'common states file unreadable' }; }
  if (motif) {
    const disagree = !!(build.add004 && build.tag !== motif.tag);
    return { add004: true, tag: motif.tag, why: motif.why, source: 'motif', file: folder[0] + '/' + motif.file, disagree };
  }
  return { add004: !!build.add004, tag: !!build.tag, why: build.why, source: build.add004 ? 'build' : null, file: null, disagree: false };
}

function teamPlayLua(opts = {}) {
  const add004 = !!opts.add004Tag;
  const v2 = !!opts.v2;
  const out = [];
  const L = (...lines) => out.push(...lines);

  L('-- Team play (Mugen Studio). Delete this file to go back to stock.',
    '--',
    '-- * The CPU team in Arcade starts at the size of your own team, instead of',
    '--   the mode\'s minimum.',
    '-- * A screenpack that draws every team mode on the same spot also draws',
    '--   every mode\'s size icons on the same spot, so the icons on screen belong',
    '--   to whichever mode the engine drew last. While the menu is drawn, every',
    '--   mode shows the HIGHLIGHTED mode\'s size; the real sizes are put back',
    '--   straight after, so each mode still keeps its own.');
  if (add004) {
    L('-- * This build carries add004 with its tag system on, which turns Simul into',
      '--   tag: one fighter per side on screen, partners waiting off-screen.',
      '--   Simul starts at 3 on a fresh select screen, and on a human-controlled',
      '--   side the partners you tag in follow your controls (stock setup would',
      '--   hand each of them to the CPU). Tag plays as Simul: the team menu has',
      '--   no Tag item of its own.');
  }
  L('-- Mods load after main.lua has built its tables, so these are wrappers, not',
    '-- edits: the stock functions still run first.',
    '');

  L('local function fit(v, bounds)',
    '\tif not bounds then return v end',
    '\treturn math.max(bounds[1], math.min(bounds[2], v))',
    'end',
    '');

  if (add004) {
    L('local simulDefaultPending = {false, false}',
      'if start and start.f_selectReset then',
      '\tlocal stockSelectReset = start.f_selectReset',
      '\tstart.f_selectReset = function(hardReset, ...)',
      '\t\tlocal r = stockSelectReset(hardReset, ...)',
      '\t\tif hardReset then simulDefaultPending = {true, true} end',
      '\t\treturn r',
      '\tend',
      'end',
      '');
  }

  L('if start and start.f_teamMenu then',
    '\tlocal followed = setmetatable({}, {__mode = \'k\'})',
    '\tlocal sizeKey = {simul = \'numSimul\', turns = \'numTurns\', tag = \'numTag\'}',
    '\tlocal stockTeamMenu = start.f_teamMenu',
    '\tstart.f_teamMenu = function(side, t)',
    '\t\tlocal p = start.p[side]');
  if (add004) {
    L('\t\tif simulDefaultPending[side] and main.numSimul then',
      '\t\t\tsimulDefaultPending[side] = false',
      '\t\t\tp.numSimul = fit(3, main.numSimul)',
      '\t\tend');
  }
  L('\t\tif side == 2 and main.cpuSide[2] and not main.cpuSide[1] and start.p[1].teamEnd and not p.teamEnd',
    '\t\t\tand p.t_selected and not followed[p.t_selected] then',
    '\t\t\tfollowed[p.t_selected] = true',
    '\t\t\tlocal n = start.p[1].numChars or 1',
    '\t\t\tif n >= 2 then',
    '\t\t\t\tp.numSimul = fit(n, main.numSimul)',
    '\t\t\t\tp.numTag = fit(n, main.numTag)',
    '\t\t\t\tp.numTurns = fit(n, main.numTurns)',
    "\t\t\t\tprint('[team-play] CPU team starts at ' .. n)",
    '\t\t\tend',
    '\t\tend',
    '\t\t-- the icons: only for a menu whose items all sit on the same spot',
    '\t\tlocal spacing = motif.select_info[\'p\' .. side].teammenu.item.spacing',
    '\t\tlocal active = t and t[p.teamMenu or 1]',
    '\t\tlocal key = active and sizeKey[active.itemname]',
    '\t\tlocal shown = nil',
    '\t\tif active and spacing and spacing[1] == 0 and spacing[2] == 0 then',
    '\t\t\tif active.itemname == \'single\' then shown = 1 elseif key then shown = p[key] end',
    '\t\tend',
    '\t\tlocal saved = nil',
    '\t\tif shown then',
    '\t\t\tsaved = {}',
    '\t\t\tfor _, k in pairs(sizeKey) do',
    '\t\t\t\tif k ~= key then saved[k] = p[k]; p[k] = shown end',
    '\t\t\tend',
    '\t\tend',
    '\t\t-- the real sizes go back even if the stock menu raises an error',
    '\t\tlocal ok, r = pcall(stockTeamMenu, side, t)',
    '\t\tif saved then',
    '\t\t\tfor k, v in pairs(saved) do p[k] = v end',
    '\t\tend',
    '\t\tif not ok then error(r, 0) end',
    '\t\treturn r',
    '\tend',
    'end');

  if (add004) {
    L('',
      'if start and start.f_remapAI then',
      '\tlocal stockRemapAI = start.f_remapAI',
      '\tstart.f_remapAI = function(ai)',
      '\t\tstockRemapAI(ai)');
    if (v2) {
      // Training too: this engine's setup gives a Simul partner no input in
      // Training (the older one gave it the side's controller).
      L('\t\tif main.coop then return end');
    } else {
      L("\t\tif main.coop or gameMode('training') then return end");
    }
    L(
      '\t\tfor side = 1, 2 do',
      '\t\t\tlocal human = (not main.cpuSide[side]) or start.challenger > 0',
      '\t\t\tif human and start.p[side].teamMode == 1 then --Simul');
    if (v2) {
      L('\t\t\t\t-- the input the stock setup gave the leader (side select, or the',
        '\t\t\t\t-- automatic assignment, can put a side on another player\'s input)',
        '\t\t\t\tlocal src = side',
        '\t\t\t\tif main.sideSelectDone then',
        '\t\t\t\t\tlocal ok, leader = pcall(getRemapInput, side)',
        '\t\t\t\t\tif ok and type(leader) == \'number\' and leader > 0 then src = leader end',
        '\t\t\t\tend');
    }
    L('\t\t\t\tfor i = side + 2, #start.p[side].t_selected * 2 do',
      '\t\t\t\t\tif (i - 1) % 2 + 1 == side then',
      v2 ? '\t\t\t\t\t\tremapInput(i, src)' : '\t\t\t\t\t\tremapInput(i, side)',
      '\t\t\t\t\t\tsetCom(i, 0)',
      "\t\t\t\t\t\tprint('[team-play] P' .. i .. ' follows side ' .. side .. ' controls')",
      '\t\t\t\t\tend',
      '\t\t\t\tend',
      '\t\t\tend',
      '\t\tend',
      '\tend',
      'end');
    // 4. Tag IS Simul here: the engine's own Tag would run a second tag
    // system on top of add004's (GRAIL "add004 is a system patch").
    L('',
      '-- Simul and Tag are one mode in this build: add004\'s tag runs on Simul, and',
      '-- the engine\'s own Tag would run a second tag system on top of it. So the',
      '-- team menu has no Tag item: with Simul in the menu Tag is dropped, and a',
      '-- menu with Tag but no Simul gets Simul in its place. Every mode, co-op too.',
      '-- The engine runs hooks unprotected, so a fault here leaves the menu as is.',
      'local function tagIsSimul(side, t, params)',
      '\tif type(t) ~= \'table\' then return end',
      '\tlocal simulAt, tagAt = nil, nil',
      '\tfor i, item in ipairs(t) do',
      '\t\tif item.itemname == \'simul\' then simulAt = i elseif item.itemname == \'tag\' then tagAt = i end',
      '\tend',
      '\tif tagAt == nil then return end',
      '\tif simulAt ~= nil then',
      '\t\ttable.remove(t, tagAt)',
      '\telse',
      '\t\tlocal name = type(params) == \'table\' and params.simul or nil',
      '\t\tt[tagAt] = {itemname = \'simul\', displayname = name or t[tagAt].displayname, mode = 1}',
      '\tend',
      "\tprint('[team-play] side ' .. side .. ': Tag plays as Simul (add004)')",
      'end',
      'if hook ~= nil and type(hook.add) == \'function\' then',
      '\thook.add(\'start.selectScreen.teamMenu\', \'teamplay-add004tag\', function(side, t, params)',
      '\t\tlocal ok, err = pcall(tagIsSimul, side, t, params)',
      "\t\tif not ok then print('[team-play] Tag not merged into Simul: ' .. tostring(err)) end",
      '\tend)',
      'end');
  }
  L('');
  return out.join('\n');
}

// In the folder that holds every add-on of the Studio's: modmgr.js VPATHS,
// the add-ons' registry, names the same string (tools/test-mods-build.js
// checks the two agree).
const TEAM_PLAY_VPATH = 'external/mods/mugen-studio/team-play.lua';

module.exports = { add004Tag, add004TagForBundle, add004TagForBuild, teamPlayLua, TEAM_PLAY_VPATH };
