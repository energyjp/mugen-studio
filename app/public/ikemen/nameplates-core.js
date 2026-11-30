// THE ONLINE NAME PLATES' LOOK: the blue and orange player names the
// onlinename hook (vfslib.js, onlinename.lua) draws over online fights.
// One file for the three places that need the same rules:
//   - the web game page (index.html, webrtc.js): the player's own look, the
//     Name plates row in the options strip (and so in the Game only MENU),
//     the panel it opens, and the np= key webrtc.js puts on line 4 of
//     queueNames() for the Lua;
//   - the Studio (Settings > Online > Name plates): the host's default look
//     for every player of the site (roster.namePlates);
//   - Node (export.js, server.js, tools/test-nameplates.js): normalize().
// Design: docs/design-mockups/nameplates-spec.md.
//
// WHO WINS: the built-in DEFAULTS < the host's default (IKEMEN_BRAND.namePlates,
// from roster.namePlates) < the player's own changes (localStorage
// 'ikemen-plates'). The host's and the player's are both kept as a DIFF, only
// the fields that differ from the level under them, so a field a player never
// touched follows the host when the host changes it later.
//
// THE WIRE (page -> Lua): one key on line 4, comma separated, fixed order, no
// ';' or newline possible in it:
//   np=<ver>,<show>,<x1>,<y1>,<a1>,<x2>,<y2>,<a2>,<size>,<alpha>,<c1>,<c2>,<edge>,<bars>,<fadeTo>,<fadeAfterFrames>
// x/y in tenths of a percent of the HUD's frame (the fight screen as the
// engine fits it: the whole picture in a 16:9 match with a 16:9 fight.def),
// y is the text's baseline, a = L or R, size and alpha in %,
// colors as 6 hex, edge n/s/o, fadeTo 100 = no fade. When the look resolves to
// the Lua's own BUILT-IN look (BUILT_IN below, = DEFAULTS in a 1v1) the key is
// left out entirely, so a default player's line 4 is what it always was.
// Line 4 is LOCAL DISPLAY DATA: it never leaves this page and never drives
// flow, counting or reporting (the line contract in onlinename.lua).
(function (root) {
  'use strict';

  // The Studio has I18n (public/i18n.js); the game page is English only.
  function t(en, vars) {
    const I = root && root.I18n;
    if (I && typeof I.t === 'function') return I.t(en, vars);
    return String(en).replace(/\{([A-Za-z_$][\w$]*)\}/g, (m, k) => (vars && Object.prototype.hasOwnProperty.call(vars, k) && vars[k] != null ? String(vars[k]) : m));
  }

  const VERSION = 1;
  // Today's spot and colors, plus the owner's answers (2026-11-29): hide with
  // the life bars ON, fade after the round starts ON, step down past the team
  // names in Simul/Tag ON.
  const DEFAULTS = Object.freeze({
    show: true, sRanked: true, sCasual: true, sLobby: true, sWatch: true,
    pos: 'names', x1: 1.2, y1: 24.5, x2: 98.8, y2: 24.5, mirror: true,
    size: 100, alpha: 100, c1: '#5aaaff', c2: '#ff9628', edge: 'none',
    bars: true, fade: true, fadeTo: 30, fadeAfter: 3, teamStep: true,
  });
  // % of the HUD's frame; align L = the text starts at x, R = it ends at x.
  // y is the text's BASELINE (where the engine puts a sprite font), so a
  // spot near the top needs room for the glyphs above it: the default
  // font's capitals stand ~2.8 % of the frame tall. All four were measured
  // off real 4:3 and 16:9 frames (DEVLOG 2026-11-29); the spec's mockup
  // numbers drew Top corners above the screen and By the timer on the clock.
  const PRESETS = Object.freeze({
    names: { x1: 1.2, y1: 24.5, a1: 'L', x2: 98.8, y2: 24.5, a2: 'R' },
    top: { x1: 1.2, y1: 4, a1: 'L', x2: 98.8, y2: 4, a2: 'R' },
    timer: { x1: 49.4, y1: 19.5, a1: 'R', x2: 50.6, y2: 19.5, a2: 'L' },
    bottom: { x1: 1.2, y1: 84, a1: 'L', x2: 98.8, y2: 84, a2: 'R' },
  });
  // "Under the names" in Simul and Tag: below the stacked team names.
  const TEAM_Y = 31;
  const SWATCHES = ['#5aaaff', '#ff9628', '#ffffff', '#ffe14d', '#6fe36f', '#ff5ea8', '#b388ff', '#ff4d4d'];
  // b = on/off, e = one of, n = [min, max, step], c = #rrggbb
  const SPEC = Object.freeze({
    show: 'b', sRanked: 'b', sCasual: 'b', sLobby: 'b', sWatch: 'b',
    pos: ['names', 'top', 'timer', 'bottom', 'custom'],
    x1: [0, 100, 0.1], y1: [0, 96, 0.1], x2: [0, 100, 0.1], y2: [0, 96, 0.1], mirror: 'b',
    size: [50, 200, 10], alpha: [20, 100, 5], c1: 'c', c2: 'c', edge: ['none', 'shadow', 'outline'],
    bars: 'b', fade: 'b', fadeTo: [0, 90, 5], fadeAfter: [1, 10, 1], teamStep: 'b',
  });
  const STORE_KEY = 'ikemen-plates';

  const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  const r1 = (v) => Math.round(v * 10) / 10;
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

  // One field, cleaned: the value, or undefined when it cannot be one.
  function cleanField(k, v) {
    const s = SPEC[k];
    if (!s) return undefined;
    if (s === 'b') return typeof v === 'boolean' ? v : (v === 1 || v === '1' ? true : v === 0 || v === '0' ? false : undefined);
    if (s === 'c') {
      if (typeof v !== 'string') return undefined;
      const m = /^#?([0-9a-fA-F]{6})$/.exec(v.trim());
      return m ? '#' + m[1].toLowerCase() : undefined;
    }
    if (Array.isArray(s) && typeof s[0] === 'string') return s.includes(v) ? v : undefined;
    const n = typeof v === 'number' ? v : (typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN);
    if (!isFinite(n)) return undefined;
    const [lo, hi, step] = s;
    const c = clamp(n, lo, hi);
    return step < 1 ? r1(c) : Math.round(c / step) * step;
  }
  // Any input (a roster value, a brand block, a stored string) -> only the
  // known fields, each clamped or dropped.
  function normalize(v) {
    const out = {};
    if (typeof v === 'string') { try { v = JSON.parse(v); } catch (e) { v = null; } }
    if (!v || typeof v !== 'object' || Array.isArray(v)) return out;
    for (const k of Object.keys(SPEC)) {
      if (!own(v, k)) continue;
      const c = cleanField(k, v[k]);
      if (c !== undefined) out[k] = c;
    }
    return out;
  }
  const same = (a, b) => a === b || (typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) < 1e-9);
  // Only the fields of v that differ from base (a full look).
  function diff(v, base) {
    const out = {};
    const n = normalize(v);
    for (const k of Object.keys(n)) if (!same(n[k], base[k])) out[k] = n[k];
    return out;
  }
  // The effective look: DEFAULTS < host < player.
  function merge(host, player) {
    const h = normalize(host), p = normalize(player), out = {};
    for (const k of Object.keys(DEFAULTS)) out[k] = own(p, k) ? p[k] : own(h, k) ? h[k] : DEFAULTS[k];
    return out;
  }
  // For the Studio and the export: the host's look as roster.namePlates keeps
  // it (only what differs from DEFAULTS), or null for none.
  function toRoster(v) {
    const d = diff(v, DEFAULTS);
    return Object.keys(d).length ? d : null;
  }

  // ctx: { kind: 'ranked' | 'casual' | 'lobby' | 'watch', team: Simul or Tag }
  const SCOPE = { ranked: 'sRanked', casual: 'sCasual', lobby: 'sLobby', watch: 'sWatch' };
  function resolve(e, ctx) {
    ctx = ctx || {};
    let p;
    if (e.pos === 'custom') {
      p = { x1: e.x1, y1: e.y1, a1: 'L', x2: e.mirror ? r1(100 - e.x1) : e.x2, y2: e.mirror ? e.y1 : e.y2, a2: 'R' };
    } else {
      const q = PRESETS[e.pos] || PRESETS.names;
      p = { x1: q.x1, y1: q.y1, a1: q.a1, x2: q.x2, y2: q.y2, a2: q.a2 };
      if (e.pos === 'names' && e.teamStep && ctx.team) { p.y1 = TEAM_Y; p.y2 = TEAM_Y; }
    }
    const sk = SCOPE[ctx.kind];
    p.show = !!(e.show && (!sk || e[sk]));
    p.size = e.size; p.alpha = e.alpha; p.c1 = e.c1; p.c2 = e.c2; p.edge = e.edge;
    p.bars = e.bars; p.fade = e.fade; p.fadeTo = e.fadeTo; p.fadeAfter = e.fadeAfter;
    return p;
  }
  function encodeRaw(p) {
    return 'np=' + [VERSION, p.show ? 1 : 0,
      Math.round(p.x1 * 10), Math.round(p.y1 * 10), p.a1,
      Math.round(p.x2 * 10), Math.round(p.y2 * 10), p.a2,
      p.size, p.alpha, p.c1.slice(1), p.c2.slice(1),
      p.edge.charAt(0), p.bars ? 1 : 0, p.fade ? p.fadeTo : 100, Math.round(p.fadeAfter * 60)].join(',');
  }
  // What the Lua draws with no np= at all (onlinename.lua plateDefaults).
  const BUILT_IN = encodeRaw(resolve(DEFAULTS, { kind: 'lobby', team: false }));
  // The np= key for line 4, or '' when the Lua's built-in look is the same.
  function encode(p) {
    const s = encodeRaw(p);
    return s === BUILT_IN ? '' : s;
  }
  function lineFor(host, player, ctx) { return encode(resolve(merge(host, player), ctx)); }
  // 'simul3', 'tag2'... -> the team names are stacked under the life bars
  function teamMode(mode) { return typeof mode === 'string' && /^(simul|tag)/.test(mode); }

  const api = { VERSION, DEFAULTS, PRESETS, SWATCHES, SPEC, STORE_KEY, TEAM_Y, BUILT_IN,
    normalize, diff, merge, toRoster, resolve, encode, encodeRaw, lineFor, teamMode };

  // ---------------------------------------------------------------- the DOM --
  // Everything below needs a document: the shared form, the preview and the
  // game page's panel. Node never runs it.
  if (typeof document === 'undefined') {
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    root.ikemenPlatesCore = api;
    return;
  }

  // Two skins over one set of rules: game = the web game page (always dark,
  // the lobby look's tokens when a lobby has them), studio = the Studio's
  // printing tokens (day and night). Square, hard edges, like both hosts.
  const CSS = [
    '.npui { --np-bg: var(--lob-bg, #0b0d12); --np-deep: var(--lob-chat-bg, #05070a); --np-acc: var(--lob-accent, #6af); --np-onacc: var(--lob-accent-text, #0b0d12);',
    '  --np-txt: var(--lob-text, #c7d3e3); --np-dim: var(--lob-dim, #8fa3bd); --np-head: var(--lob-text, #d6e6ff); --np-line: var(--lob-rule, #1e2a3a); --np-btn: #2a3b55; --np-zebra: transparent;',
    '  --np-font: 12px/1.45 monospace; --np-lab: bold 11px monospace; color: var(--np-txt); font: var(--np-font); }',
    '.npui.np-studio { --np-bg: var(--paper, #eff0ec); --np-deep: var(--sunk, var(--paper, #eff0ec)); --np-acc: var(--spot, #c8301a); --np-onacc: var(--onspot, #fff);',
    '  --np-txt: var(--ink, #17181c); --np-dim: var(--ink2, #5c5d62); --np-head: var(--ink, #17181c); --np-line: var(--rule, #aeafac); --np-btn: var(--ink, #17181c);',
    '  --np-zebra: var(--plate, #e1e2de); --np-font: 13px/1.45 var(--fb, "Segoe UI", system-ui, sans-serif); --np-lab: 600 12.5px var(--fb, "Segoe UI", system-ui, sans-serif); }',
    '.npui *, .npui *::before, .npui *::after { box-sizing: border-box; border-radius: 0 !important; }',
    '.npui .np-row { padding: 8px 6px; border-bottom: 1px solid var(--np-line); position: relative; }',
    '.npui.np-studio .np-row { border-bottom: 0; display: grid; grid-template-columns: 140px minmax(0, 1fr); gap: 4px 12px; align-items: start; padding: 7px 8px; }',
    '.npui.np-studio .np-form > .np-row:nth-child(even) { background: var(--np-zebra); }',
    '.npui.np-studio .np-row .np-rl { padding-top: 4px; }',
    '@media (max-width: 620px) { .npui.np-studio .np-row { grid-template-columns: minmax(0, 1fr); } }',
    '.npui.np-game .np-row.mine { box-shadow: inset 3px 0 0 var(--np-acc); padding-left: 10px; }',
    '.npui .np-rl { display: flex; align-items: center; gap: 8px; color: var(--np-head); font: var(--np-lab); margin-bottom: 6px; }',
    '.npui.np-game .np-rl { text-transform: uppercase; letter-spacing: .1em; }',
    '.npui .np-tag { font: bold 10px monospace; letter-spacing: .12em; text-transform: uppercase; padding: 0 4px; border: 1px solid var(--np-acc); color: var(--np-acc); }',
    '.npui.np-studio .np-tag { font-family: inherit; }',
    '.npui .np-hint { color: var(--np-dim); margin-top: 5px; font-size: 12px; }',
    '.npui .np-seg { display: inline-flex; flex-wrap: wrap; padding: 0 2px 2px 0; }',
    '.npui button.np-o { font: bold 11px monospace; letter-spacing: .04em; padding: 5px 8px; margin: 0 -2px -2px 0; cursor: pointer; min-height: 0; line-height: 1.2;',
    '  border: 2px solid var(--np-btn); background: var(--np-bg); color: var(--np-txt); box-shadow: none; text-transform: none; position: relative; }',
    '.npui.np-studio button.np-o { font: 600 12px var(--fb, "Segoe UI", system-ui, sans-serif); }',
    '.npui button.np-o:hover, .npui button.np-o:focus-visible { border-color: var(--np-acc); color: var(--np-head); z-index: 1; outline: none; }',
    '.npui button.np-o[aria-pressed="true"] { background: var(--np-acc); border-color: var(--np-acc); color: var(--np-onacc); z-index: 2; }',
    '.npui button.np-o:disabled { opacity: .45; cursor: default; }',
    '.npui .np-chk { display: inline-flex; align-items: center; gap: 7px; cursor: pointer; margin: 0 14px 4px 0; user-select: none; position: relative; }',
    '.npui .np-chk input { position: absolute; opacity: 0; width: 1px; height: 1px; margin: 0; }',
    '.npui .np-chk .np-box { width: 14px; height: 14px; border: 2px solid currentColor; display: inline-block; position: relative; flex: none; }',
    '.npui .np-chk input:checked + .np-box::after { content: ""; position: absolute; inset: 2px; background: currentColor; }',
    '.npui .np-chk input:focus-visible + .np-box { outline: 2px solid var(--np-acc); outline-offset: 2px; }',
    '.npui .np-chk input:disabled ~ * { opacity: .45; }',
    '.npui .np-rng { display: flex; align-items: center; gap: 10px; margin-top: 2px; }',
    '.npui .np-rng output { min-width: 3.6em; text-align: right; font-variant-numeric: tabular-nums; }',
    '.npui .np-rng .np-sub { min-width: 5em; }',
    '.npui input[type=range] { -webkit-appearance: none; appearance: none; flex: 1; min-width: 80px; height: 18px; background: transparent; margin: 0; cursor: pointer; padding: 0; border: 0; }',
    '.npui input[type=range]:disabled { opacity: .4; cursor: default; }',
    '.npui input[type=range]::-webkit-slider-runnable-track { height: 6px; background: var(--np-deep); border: 1px solid var(--np-btn); }',
    '.npui input[type=range]::-webkit-slider-thumb { -webkit-appearance: none; width: 10px; height: 18px; margin-top: -7px; background: var(--np-acc); border: 2px solid var(--np-bg); }',
    '.npui input[type=range]::-moz-range-track { height: 6px; background: var(--np-deep); border: 1px solid var(--np-btn); }',
    '.npui input[type=range]::-moz-range-thumb { width: 8px; height: 16px; background: var(--np-acc); border: 2px solid var(--np-bg); }',
    '.npui input[type=number] { width: 5.4em; font: inherit; padding: 3px 4px; border: 2px solid var(--np-btn); background: var(--np-deep); color: var(--np-txt); }',
    '.npui input[type=number]:disabled { opacity: .45; }',
    '.npui input[type=color] { -webkit-appearance: none; appearance: none; width: 38px; height: 26px; padding: 0; border: 2px solid var(--np-btn); background: none; cursor: pointer; }',
    '.npui input[type=color]::-webkit-color-swatch-wrapper { padding: 0; }',
    '.npui input[type=color]::-webkit-color-swatch { border: 0; }',
    '.npui input[type=color]::-moz-color-swatch { border: 0; }',
    '.npui .np-xy { display: grid; grid-template-columns: repeat(5, auto); gap: 6px 8px; align-items: center; justify-content: start; margin-top: 8px; }',
    '.npui .np-colors { display: grid; grid-template-columns: auto auto 1fr; gap: 6px 10px; align-items: center; }',
    '.npui .np-sw { display: flex; flex-wrap: wrap; }',
    '.npui .np-sw button { width: 20px; height: 20px; border: 2px solid var(--np-btn); margin: 0 -2px 0 0; padding: 0; cursor: pointer; min-height: 0; }',
    '.npui .np-sw button:hover, .npui .np-sw button:focus-visible { position: relative; z-index: 1; border-color: var(--np-acc); outline: none; }',
    // the preview: the real picture, the plates over it
    '.np-stage { position: relative; width: 100%; aspect-ratio: 16 / 9; overflow: hidden; background: #000; border: 2px solid #000; user-select: none; touch-action: none; --u: .5px; }',
    '.np-stage img.np-shot { position: absolute; inset: 0; width: 100%; height: 100%; display: block; pointer-events: none; transition: filter .08s linear; }',
    '.np-stage.superon img.np-shot { filter: brightness(.55); }',
    '.np-plate { position: absolute; white-space: pre; font: bold calc(var(--u) * var(--np-fs, 20) * var(--s, 1))/1 monospace; letter-spacing: calc(var(--u) * var(--s, 1) * var(--np-ls, 4.5)); cursor: grab; z-index: 3; }',
    '.np-plate.R { transform: translateX(-100%); }',
    '.np-plate.dragging { cursor: grabbing; }',
    '.np-plate span { display: block; }',
    '.np-plate .e { position: absolute; left: 0; top: 0; color: #000; }',
    '.np-plate .m { position: relative; }',
    '.np-stage .np-note { position: absolute; left: 50%; top: 46%; transform: translate(-50%, -50%); background: #0b0d12; color: #d6e6ff; border: 2px solid #6af;',
    '  font: bold 12px monospace; text-transform: uppercase; letter-spacing: .12em; padding: 6px 10px; display: none; z-index: 4; white-space: nowrap; }',
    '.np-stage.offnote .np-note { display: block; }',
    '.np-stage .np-grid { position: absolute; inset: 0; pointer-events: none; display: none; z-index: 2;',
    '  background-image: linear-gradient(90deg, rgba(102,170,255,.35) 1px, transparent 1px), linear-gradient(rgba(102,170,255,.35) 1px, transparent 1px); background-size: 10% 10%; }',
    '.np-stage.dragnow .np-grid { display: block; }',
    // the close-ups: the same picture and plates at 1:1 (a 1280x720 game), one per side
    '.npui .np-zcap { color: var(--np-dim); font-size: 12px; margin-top: 8px; }',
    '.npui .np-zooms { display: flex; gap: 6px; margin-top: 4px; }',
    '.npui .np-zoom { position: relative; flex: 1 1 0; min-width: 0; height: 76px; overflow: hidden; background: #000; border: 2px solid #000; }',
    '.npui .np-world { position: absolute; left: 0; top: 0; width: 1280px; height: 720px; --u: 1px; pointer-events: none; }',
    '.npui .np-world img { display: block; width: 100%; height: 100%; }',
    '.npui .np-world .np-plate { cursor: default; }',
    '.npui .np-try { display: flex; flex-wrap: wrap; gap: 6px 8px; align-items: center; margin-top: 8px; color: var(--np-dim); font-size: 12px; }',
    '.npui .np-try .np-o { margin: 0; }',
    '.npui .np-clock { font-variant-numeric: tabular-nums; min-width: 12ch; }',
    // the game page's panel
    '#npanel { position: fixed; z-index: 960; top: 10px; left: 50%; transform: translateX(-50%); width: min(980px, calc(100vw - 20px)); max-height: calc(100vh - 20px);',
    '  display: flex; flex-direction: column; background: var(--np-bg); border: 2px solid var(--np-acc); box-shadow: 6px 6px 0 #000; }',
    '#npanel[hidden] { display: none; }',
    '#npanel .np-head { flex: none; display: flex; align-items: center; justify-content: space-between; background: var(--np-acc); color: var(--np-onacc); padding: 3px 3px 3px 10px; }',
    '#npanel .np-t { font: bold 12px monospace; text-transform: uppercase; letter-spacing: .2em; }',
    '#npanel .np-close { font: bold 11px monospace; text-transform: uppercase; letter-spacing: .15em; padding: 4px 9px; border: 2px solid var(--np-bg); background: var(--np-bg); color: var(--np-acc); cursor: pointer; }',
    '#npanel .np-close:hover, #npanel .np-close:focus-visible { background: var(--np-onacc); color: var(--np-bg); outline: none; }',
    '#npanel .np-body { flex: 1 1 auto; min-height: 0; overflow: auto; padding: 10px 12px 12px; display: grid; grid-template-columns: minmax(0, 1fr) minmax(300px, 400px); gap: 14px; align-items: start; }',
    '@media (max-width: 760px) { #npanel .np-body { grid-template-columns: minmax(0, 1fr); } }',
    '#npanel .np-side { position: sticky; top: 0; }',
    '#npanel .np-state { color: var(--np-dim); padding: 0 0 8px; border-bottom: 1px solid var(--np-line); }',
    '#npanel .np-state b { color: var(--np-head); }',
    '#npanel .np-foot { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; padding-top: 10px; color: var(--np-dim); }',
    '#npanel .np-foot .np-o { margin: 0; }',
    '#npanel ::-webkit-scrollbar { width: 10px; background: var(--np-deep); }',
    '#npanel ::-webkit-scrollbar-thumb { background: var(--np-acc); border: 2px solid var(--np-deep); }',
  ].join('\n');
  function ensureStyle() {
    if (document.getElementById('np-style')) return;
    const st = document.createElement('style');
    st.id = 'np-style';
    st.textContent = CSS;
    (document.head || document.documentElement).appendChild(st);
  }
  const mk = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  };
  const noFocus = (el) => el.addEventListener('mousedown', (ev) => ev.preventDefault());

  // THE FORM. cfg: skin ('game' | 'studio'), get() -> the look shown,
  // set(patch), mine(key) -> changed at this level. Returns update().
  function buildForm(rootEl, cfg) {
    const ups = [];
    const studio = cfg.skin === 'studio';
    const form = mk('div', 'np-form');
    rootEl.appendChild(form);
    const row = (keys, label, hint) => {
      const r = mk('div', 'np-row');
      const l = mk('div', 'np-rl');
      l.appendChild(mk('span', null, label));
      const tag = mk('span', 'np-tag', studio ? t('Changed') : t('Yours'));
      tag.hidden = true;
      l.appendChild(tag);
      const c = mk('div', 'np-ctl');
      r.appendChild(l); r.appendChild(c);
      if (hint) c.appendChild(mk('div', 'np-hint', hint));
      form.appendChild(r);
      ups.push(() => {
        const m = keys.some((k) => cfg.mine(k));
        tag.hidden = !m;
        r.classList.toggle('mine', m);
      });
      return c;
    };
    const put = (c, el) => { const h = c.querySelector(':scope > .np-hint'); c.insertBefore(el, h); return el; };
    const seg = (c, key, opts) => {
      const s = put(c, mk('div', 'np-seg'));
      const btns = opts.map(([v, label]) => {
        const b = mk('button', 'np-o', label); b.type = 'button';
        noFocus(b);
        b.addEventListener('click', () => cfg.set({ [key]: v }));
        s.appendChild(b);
        return b;
      });
      // .on too: the Studio's own 'picked' look (its #settings button rules
      // outrank ours there); the game page has no .on rule of its own
      ups.push(() => { const v = cfg.get()[key]; btns.forEach((b, i) => { const on = opts[i][0] === v; b.setAttribute('aria-pressed', String(on)); if (studio) b.classList.toggle('on', on); }); });
      return s;
    };
    const check = (parent, key, label, enabledIf) => {
      const w = mk('label', 'np-chk');
      const i = mk('input'); i.type = 'checkbox';
      w.appendChild(i); w.appendChild(mk('span', 'np-box')); w.appendChild(mk('span', null, label));
      i.addEventListener('change', () => cfg.set({ [key]: i.checked }));
      parent.appendChild(w);
      ups.push(() => { const e = cfg.get(); i.checked = !!e[key]; if (enabledIf) i.disabled = !enabledIf(e); });
      return w;
    };
    const range = (parent, key, fmt, sub, enabledIf) => {
      const [min, max, step] = SPEC[key];
      const w = mk('div', 'np-rng');
      if (sub) w.appendChild(mk('span', 'np-sub', sub));
      const i = mk('input'); i.type = 'range'; i.min = min; i.max = max; i.step = step;
      i.setAttribute('aria-label', sub || key);
      const o = mk('output');
      w.appendChild(i); w.appendChild(o);
      // live while dragging; the Studio saves on release (cfg.set's own business)
      i.addEventListener('input', () => cfg.set({ [key]: +i.value }, 'input'));
      i.addEventListener('change', () => cfg.set({ [key]: +i.value }, 'change'));
      parent.appendChild(w);
      ups.push(() => { const e = cfg.get(); if (document.activeElement !== i) i.value = e[key]; o.textContent = fmt(e[key]); if (enabledIf) i.disabled = !enabledIf(e); });
    };
    const num = (parent, key, enabledIf) => {
      const max = SPEC[key][1];
      const i = mk('input'); i.type = 'number'; i.min = 0; i.max = max; i.step = 0.1;
      i.setAttribute('aria-label', key);
      i.addEventListener('change', () => { const v = parseFloat(i.value); if (isNaN(v)) return; cfg.set({ [key]: r1(clamp(v, 0, max)) }); });
      parent.appendChild(i);
      ups.push(() => {
        const e = cfg.get();
        const p = resolve(e, {});
        const shown = key === 'x1' ? p.x1 : key === 'y1' ? p.y1 : key === 'x2' ? p.x2 : p.y2;
        if (document.activeElement !== i) i.value = shown;
        i.disabled = !enabledIf(e);
      });
    };
    const txt = (parent, s) => parent.appendChild(mk('span', null, s));

    let c = row(['show'], t('Show name plates'));
    seg(c, 'show', [[true, t('On')], [false, t('Off')]]);
    c = row(['sRanked', 'sCasual', 'sLobby', 'sWatch'], t('Show in'), studio ? null : t('Watching = when you watch somebody else\'s lobby match.'));
    const on = (e) => e.show;
    const box = put(c, mk('div'));
    check(box, 'sRanked', t('Ranked'), on); check(box, 'sCasual', t('Casual'), on); check(box, 'sLobby', t('Lobby matches'), on); check(box, 'sWatch', t('Watching'), on);
    c = row(['pos', 'x1', 'y1', 'x2', 'y2', 'mirror'], t('Where'), studio ? t('Or drag a name in the preview.') : t('Or just drag a name in the picture.'));
    seg(c, 'pos', [['names', t('Under the names')], ['top', t('Top corners')], ['timer', t('By the timer')], ['bottom', t('Bottom corners')], ['custom', t('Custom')]]);
    const xy = put(c, mk('div', 'np-xy'));
    const cus = (e) => e.pos === 'custom';
    const cus2 = (e) => e.pos === 'custom' && !e.mirror;
    txt(xy, 'P1'); txt(xy, 'X %'); num(xy, 'x1', cus); txt(xy, 'Y %'); num(xy, 'y1', cus);
    txt(xy, 'P2'); txt(xy, 'X %'); num(xy, 'x2', cus2); txt(xy, 'Y %'); num(xy, 'y2', cus2);
    const mw = put(c, mk('div')); mw.style.marginTop = '6px';
    check(mw, 'mirror', t('P2 mirrors P1'), cus);
    c = row(['size'], t('Size'));
    range(put(c, mk('div')), 'size', (v) => v + '%');
    c = row(['alpha'], t('Opacity'));
    range(put(c, mk('div')), 'alpha', (v) => v + '%');
    c = row(['c1', 'c2'], t('Colors'));
    const cg = put(c, mk('div', 'np-colors'));
    ['c1', 'c2'].forEach((k, idx) => {
      const who = idx === 0 ? 'P1' : 'P2';
      txt(cg, who);
      const ci = mk('input'); ci.type = 'color'; ci.setAttribute('aria-label', t('{who} color', { who }));
      ci.addEventListener('input', () => cfg.set({ [k]: ci.value }, 'input'));
      ci.addEventListener('change', () => cfg.set({ [k]: ci.value }, 'change'));
      cg.appendChild(ci);
      const sw = mk('div', 'np-sw');
      for (const hex of SWATCHES) {
        const sb = mk('button'); sb.type = 'button'; sb.style.background = hex; sb.title = hex;
        sb.setAttribute('aria-label', who + ' ' + hex);
        noFocus(sb);
        sb.addEventListener('click', () => cfg.set({ [k]: hex }));
        sw.appendChild(sb);
      }
      cg.appendChild(sw);
      ups.push(() => { if (document.activeElement !== ci) ci.value = cfg.get()[k]; });
    });
    const swap = put(c, mk('button', 'np-o', t('Swap'))); swap.type = 'button'; swap.style.marginTop = '8px';
    noFocus(swap);
    swap.addEventListener('click', () => { const e = cfg.get(); cfg.set({ c1: e.c2, c2: e.c1 }); });
    c = row(['edge'], t('Edge'), t('A black edge keeps names readable over bright stages.'));
    seg(c, 'edge', [['none', t('None')], ['shadow', t('Shadow')], ['outline', t('Outline')]]);
    c = row(['bars'], t('Supers'), t('Also gone whenever the life bars hide. Hit Super to see it.'));
    check(put(c, mk('div')), 'bars', t('Hide during supers and intros'));
    c = row(['fade', 'fadeTo', 'fadeAfter'], t('Fade'), t('Back to full at every round start and at the KO. Hit Round start to see it.'));
    const fb = put(c, mk('div'));
    check(fb, 'fade', t('Fade after the round starts'));
    const fon = (e) => e.fade;
    range(fb, 'fadeTo', (v) => v + '%', t('Fade to'), fon);
    range(fb, 'fadeAfter', (v) => v + ' s', t('After'), fon);
    c = row(['teamStep'], t('Team matches'), t('Only for Under the names, in Simul and Tag.'));
    check(put(c, mk('div')), 'teamStep', t('Move down past the team names'));
    return function update() { ups.forEach((u) => u()); };
  }

  // THE PREVIEW: the real picture (PREVIEW_IMG: Kung Fu Man vs Kung Fu Man on
  // the default stage, life bars on, no plates, captured from the web engine)
  // with the plates drawn over it where the Lua puts them. Same % of the
  // picture both places (the hook maps % onto the 4:3 band the fight's Lua
  // sprites use). FONT_UNITS and Y_SHIFT come from a capture of a real plate
  // (DEVLOG 2026-11-29); the font is a stand-in for the life bar's own.
  const FONT_UNITS = 29;        // the CSS font size, in 720ths of the picture (capitals ~20 tall, like the engine's in 16:9)
  const Y_SHIFT = -25;          // the box top vs the plate's y (the engine's baseline), in 720ths
  const LETTERS = 6.6;          // extra letter spacing, in 720ths (the life bar font is wide)
  function makePreview(host, cfg) {
    // cfg: get() -> the look, set(patch) for drags (omit: no dragging),
    // names: [p1, p2], tryBar: true to add Round start / Super
    const stage = mk('div', 'np-stage');
    const img = mk('img', 'np-shot'); img.alt = t('Kung Fu Man vs Kung Fu Man'); img.src = api.PREVIEW_IMG || '';
    img.draggable = false;
    stage.appendChild(img);
    stage.appendChild(mk('div', 'np-grid'));
    const plates = [mk('div', 'np-plate'), mk('div', 'np-plate')];
    plates[0].dataset.side = '1'; plates[1].dataset.side = '2';
    plates.forEach((p) => stage.appendChild(p));
    const note = mk('div', 'np-note');
    stage.appendChild(note);
    host.appendChild(stage);
    // ACTUAL SIZE: under the thumbnail, each plate at 1:1 on the same picture,
    // so a color or an edge can be judged (in the thumbnail a name is ~5 px)
    host.appendChild(mk('div', 'np-zcap', t('Actual size')));
    const zrow = mk('div', 'np-zooms');
    const zs = [0, 1].map(() => {
      const box = mk('div', 'np-zoom'), world = mk('div', 'np-world');
      const zi = mk('img'); zi.alt = ''; zi.src = api.PREVIEW_IMG || ''; zi.draggable = false;
      const zp = mk('div', 'np-plate');
      world.appendChild(zi); world.appendChild(zp); box.appendChild(world); zrow.appendChild(box);
      return { box, world, zp };
    });
    host.appendChild(zrow);
    const sim = { phase: 'idle', t0: 0, superUntil: 0 };
    let clock = null;
    if (cfg.tryBar) {
      const bar = mk('div', 'np-try');
      bar.appendChild(mk('span', null, t('Try:')));
      const b1 = mk('button', 'np-o', t('Round start')); b1.type = 'button'; noFocus(b1);
      b1.addEventListener('click', () => { sim.phase = 'round'; sim.t0 = performance.now(); kick(); });
      const b2 = mk('button', 'np-o', t('Super')); b2.type = 'button'; noFocus(b2);
      b2.addEventListener('click', () => { sim.superUntil = performance.now() + 1600; kick(); });
      clock = mk('span', 'np-clock');
      bar.appendChild(b1); bar.appendChild(b2); bar.appendChild(clock);
      host.appendChild(bar);
    }
    const fit = () => stage.style.setProperty('--u', ((stage.clientHeight || 225) / 720) + 'px');
    // a resize moves the close-ups' framing too: redraw (kick is defined below; RO calls back later)
    if (typeof ResizeObserver === 'function') new ResizeObserver(() => { fit(); kick(); }).observe(stage);
    fit();
    const esc = (s) => String(s).replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
    const plateHTML = (text, color, edge, s, op) => {
      const offs = edge === 'shadow' ? [[2, 2]] : edge === 'outline' ? [[-2, 0], [2, 0], [0, -2], [0, 2]] : [];
      let h = '';
      for (const [dx, dy] of offs) {
        h += '<span class="e" style="transform:translate(calc(var(--u) * ' + (dx * s) + '),calc(var(--u) * ' + (dy * s) + '));opacity:' + op + '">' + esc(text) + '</span>';
      }
      return h + '<span class="m" style="color:' + color + ';opacity:' + op + '">' + esc(text) + '</span>';
    };
    const fadeFactor = (p, now) => {
      if (!p.fade || sim.phase !== 'round') return 1;
      const sec = (now - sim.t0) / 1000;
      if (sec < p.fadeAfter) return 1;
      const k = clamp((sec - p.fadeAfter) / 0.5, 0, 1);
      return 1 + (p.fadeTo / 100 - 1) * k;
    };
    let raf = 0;
    const draw = () => {
      raf = 0;
      const now = performance.now();
      const e = cfg.get();
      const p = resolve(e, cfg.ctx ? cfg.ctx() : {});
      const superOn = now < sim.superUntil;
      stage.classList.toggle('superon', superOn);
      stage.classList.toggle('offnote', !p.show);
      note.textContent = t('Name plates are off');
      const hidden = !p.show || (p.bars && superOn);
      const op = Math.round((p.alpha / 100) * fadeFactor(p, now) * 100) / 100;
      const s = p.size / 100;
      const names = cfg.names ? cfg.names() : ['Ann', 'Bea'];
      for (let i = 0; i < 2; i++) {
        const pl = plates[i], n = i + 1;
        const key = [names[i], p['c' + n], p.edge, s, op].join('|');
        if (pl.dataset.key !== key) { pl.innerHTML = plateHTML(names[i], p['c' + n], p.edge, s, op); pl.dataset.key = key; }
        pl.style.left = p['x' + n] + '%';
        pl.style.top = 'calc(' + p['y' + n] + '% + var(--u) * ' + (Y_SHIFT * s) + ')';
        pl.style.setProperty('--s', s);
        pl.style.setProperty('--np-fs', FONT_UNITS);
        pl.style.setProperty('--np-ls', LETTERS);
        pl.classList.toggle('R', p['a' + n] === 'R');
        pl.style.visibility = hidden ? 'hidden' : 'visible';
        const z = zs[i], zp = z.zp;
        if (zp.dataset.key !== key) { zp.innerHTML = pl.innerHTML; zp.dataset.key = key; }
        zp.style.left = p['x' + n] + '%';
        zp.style.top = 'calc(' + p['y' + n] + '% + ' + (Y_SHIFT * s) + 'px)';
        zp.style.setProperty('--s', s);
        zp.style.setProperty('--np-fs', FONT_UNITS);
        zp.style.setProperty('--np-ls', LETTERS);
        zp.classList.toggle('R', p['a' + n] === 'R');
        zp.style.visibility = pl.style.visibility;
        // the text's start (L) or end (R) 12 px in from its side, the glyphs' middle centered
        const bw = z.box.clientWidth || 190, bh = z.box.clientHeight || 72;
        const ax = p['x' + n] / 100 * 1280, ay = p['y' + n] / 100 * 720 - 11 * s;
        const tx = p['a' + n] === 'R' ? bw - 12 - ax : 12 - ax;
        z.world.style.transform = 'translate(' + Math.round(tx) + 'px, ' + Math.round(bh / 2 - ay) + 'px)';
      }
      if (clock) {
        clock.textContent = sim.phase === 'round' ? t('round {s} s', { s: ((now - sim.t0) / 1000).toFixed(1) }) : '';
      }
      // keep animating only while something moves (fade ramp, a super)
      const busy = superOn || (sim.phase === 'round' && p.fade && (now - sim.t0) / 1000 < p.fadeAfter + 0.6) || (sim.phase === 'round' && clock && (now - sim.t0) < 12000);
      if (busy) kick();
    };
    const kick = () => { if (!raf) raf = requestAnimationFrame(draw); };
    // drag a plate: its spot is the text's start (align L) or end (R) and its top
    if (cfg.set) {
      let drag = null;
      stage.addEventListener('pointerdown', (ev) => {
        const pl = ev.target.closest('.np-plate');
        if (!pl) return;
        ev.preventDefault();
        const side = +pl.dataset.side;
        const sr = stage.getBoundingClientRect();
        const e = cfg.get();
        const p = resolve(e, cfg.ctx ? cfg.ctx() : {});
        if (e.pos !== 'custom') {
          // a preset turns into Custom where it is now; P2 is right-aligned in Custom
          const b2 = plates[1].getBoundingClientRect(), b1 = plates[0].getBoundingClientRect();
          const x1 = p.a1 === 'L' ? p.x1 : r1((b1.left - sr.left) / sr.width * 100);
          const x2 = p.a2 === 'R' ? p.x2 : r1((b2.right - sr.left) / sr.width * 100);
          cfg.set({ pos: 'custom', x1, y1: p.y1, x2, y2: p.y2, mirror: p.a1 === 'L' && p.a2 === 'R' && same(r1(100 - x1), x2) && same(p.y1, p.y2) }, 'input');
        }
        const r = pl.getBoundingClientRect();
        drag = { side, ox: ev.clientX - (side === 1 ? r.left : r.right), oy: ev.clientY - r.top, pl, moved: false };
        pl.classList.add('dragging'); stage.classList.add('dragnow');
        try { pl.setPointerCapture(ev.pointerId); } catch (x) { /* fine */ }
      });
      stage.addEventListener('pointermove', (ev) => {
        if (!drag) return;
        const sr = stage.getBoundingClientRect();
        const x = r1(clamp((ev.clientX - drag.ox - sr.left) / sr.width * 100, 0, 100));
        const e = cfg.get();
        const y = r1(clamp((ev.clientY - drag.oy - sr.top) / sr.height * 100 - Y_SHIFT * (e.size / 100) / 7.2, 0, 96));
        drag.moved = true;
        if (drag.side === 1) cfg.set({ x1: x, y1: y }, 'input');
        else cfg.set(e.mirror ? { x1: r1(100 - x), y1: y } : { x2: x, y2: y }, 'input');
      });
      const end = () => {
        if (!drag) return;
        drag.pl.classList.remove('dragging'); stage.classList.remove('dragnow');
        const was = drag; drag = null;
        if (was.moved) cfg.set({}, 'change');
      };
      stage.addEventListener('pointerup', end);
      stage.addEventListener('pointercancel', end);
    }
    draw();
    return { update: kick, el: stage };
  }

  // The preview picture: a real frame of the web engine (Kung Fu Man vs
  // Kung Fu Man on his own stage with the Studio's Widescreen fit, a
  // 1280x720 quick match, life bars on, no plates; 640x360 WebP, ~28 KB).
  // In this file, not beside it: one script the page already names, so an
  // export ships it with no new path, the Studio reuses it as is, and a
  // build never shows a broken image for a missing file.
  api.PREVIEW_IMG = 'data:image/webp;base64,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';
  api.t = t;
  api.ensureStyle = ensureStyle;
  api.buildForm = buildForm;
  api.makePreview = makePreview;
  api.FONT_UNITS = FONT_UNITS;
  api.Y_SHIFT = Y_SHIFT;

  // ------------------------------------------------- the web game page only --
  // window.ikemenPlates: the player's own look (only what differs from the
  // host's), the Name plates row in the options strip and its panel, and
  // line(ctx) for webrtc.js. Only on the game page (IKEMEN_BRAND is its
  // brand block); the Studio uses the pieces above.
  function pageApi() {
    const brand = root.IKEMEN_BRAND || {};
    const host = normalize(brand.namePlates);
    const hostEff = () => merge(host, {});
    let mine = {};
    try { mine = diff(normalize(root.localStorage.getItem(STORE_KEY)), hostEff()); } catch (e) { mine = {}; }
    let ver = 0;
    const lineCache = { key: '', line: '' };
    const listeners = [];
    const look = () => merge(host, mine);
    const save = () => {
      try {
        if (Object.keys(mine).length) root.localStorage.setItem(STORE_KEY, JSON.stringify(mine));
        else root.localStorage.removeItem(STORE_KEY);
      } catch (e) { /* not kept: this page view still uses it */ }
    };
    const changed = () => { ver++; save(); listeners.forEach((f) => { try { f(); } catch (e) { /* next */ } }); };
    const setPlayer = (patch) => {
      const h = hostEff();
      const n = normalize(patch);
      let any = false;
      for (const k of Object.keys(n)) {
        if (same(n[k], h[k])) { if (own(mine, k)) { delete mine[k]; any = true; } }
        else if (!own(mine, k) || !same(mine[k], n[k])) { mine[k] = n[k]; any = true; }
      }
      if (any) changed();
    };
    const reset = () => { if (Object.keys(mine).length) { mine = {}; changed(); } };
    // The np= key for this match, rebuilt only when the look or the match changes.
    const line = (ctx) => {
      const key = ver + '|' + (ctx && ctx.kind) + '|' + !!(ctx && ctx.team);
      if (lineCache.key !== key) { lineCache.key = key; lineCache.line = encode(resolve(look(), ctx)); }
      return lineCache.line;
    };
    const stateWord = () => {
      const e = look();
      if (!e.show) return t('Off');
      return Object.keys(mine).length ? t('Custom') : t('On');
    };

    // ---- the panel ----
    let panel = null, upd = null, prev = null, stateEl = null;
    const STOP = ['mousedown', 'mouseup', 'click', 'dblclick', 'wheel', 'contextmenu', 'keydown', 'keyup', 'keypress',
      'pointerdown', 'pointerup', 'touchstart', 'touchend'];
    const shield = (el) => STOP.forEach((ty) => el.addEventListener(ty, (ev) => ev.stopPropagation()));
    const unfocus = () => { const a = document.activeElement; if (a && a !== document.body && a.blur) a.blur(); };
    const close = () => { if (panel) panel.hidden = true; unfocus(); };
    const render = () => {
      if (!panel || panel.hidden) return;
      upd(); prev.update();
      const n = Object.keys(mine).length;
      const site = Object.keys(host).length ? t('the site\'s look') : t('the default look');
      stateEl.innerHTML = '';
      const b = mk('b', null, n ? (n === 1 ? t('{site} + 1 change of yours', { site }) : t('{site} + {n} changes of yours', { site, n })) : site);
      stateEl.appendChild(document.createTextNode(t('Showing') + ' '));
      stateEl.appendChild(b);
      stateEl.appendChild(document.createTextNode(n ? '.' : '. ' + t('Change anything and it\'s yours.')));
    };
    listeners.push(render);
    const build = () => {
      ensureStyle();
      panel = mk('div'); panel.className = 'npui np-game'; panel.id = 'npanel'; panel.hidden = true;
      panel.setAttribute('role', 'dialog'); panel.setAttribute('aria-label', t('Name plates'));
      const head = mk('div', 'np-head');
      head.appendChild(mk('span', 'np-t', t('Name plates')));
      const cl = mk('button', 'np-close', t('Close')); cl.type = 'button'; cl.title = t('Close (Esc)'); noFocus(cl);
      cl.addEventListener('click', close);
      head.appendChild(cl);
      const body = mk('div', 'np-body');
      const left = mk('div', 'np-main');
      stateEl = mk('div', 'np-state');
      left.appendChild(stateEl);
      const formBox = mk('div');
      left.appendChild(formBox);
      const foot = mk('div', 'np-foot');
      const rs = mk('button', 'np-o', t('Back to the site\'s look')); rs.type = 'button'; noFocus(rs);
      rs.addEventListener('click', reset);
      foot.appendChild(rs);
      foot.appendChild(mk('span', null, t('Saved in this browser. Only you see it. Your match picks it up in about half a second.')));
      left.appendChild(foot);
      const side = mk('div', 'np-side');
      body.appendChild(left); body.appendChild(side);
      panel.appendChild(head); panel.appendChild(body);
      const cfg = { skin: 'game', get: look, set: (p) => setPlayer(p), mine: (k) => own(mine, k) };
      upd = buildForm(formBox, cfg);
      prev = makePreview(side, { get: look, set: (p) => setPlayer(p), tryBar: true });
      side.appendChild(mk('div', 'np-hint', t('The picture is a real match. Drag a name to move it.')));
      shield(panel);
      panel.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') { ev.preventDefault(); close(); } });
      document.body.appendChild(panel);
    };
    const open = () => {
      if (!panel) build();
      panel.hidden = false;
      render();
      unfocus();
    };

    // ---- the options strip row (#plates, right after #aspect; the Game only
    // MENU moves the strip whole). Made here, only by showRow(): index.html
    // carries no element for it, so a page that never goes online is exactly
    // what it was (tools/test-game-only-view.js compares its element list). ----
    let rowWord = null;
    const fillRow = () => {
      let box = document.getElementById('plates');
      if (!box) {
        const after = document.getElementById('aspect');
        if (!after || !after.parentNode) return;
        box = document.createElement('div');
        box.id = 'plates';
        after.parentNode.insertBefore(box, after.nextSibling);
      }
      if (box.dataset.filled) return;
      box.dataset.filled = '1';
      box.style.cssText = 'font:12px monospace;margin:2px 0 4px;color:#9ab;';
      box.hidden = true;
      box.appendChild(document.createTextNode(t('Name plates:') + ' '));
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = t('Customize');
      b.title = t('How the player names look over your online matches. Only on your screen.');
      b.style.cssText = 'font:12px monospace;cursor:pointer;margin:0 2px;padding:2px 8px;border-radius:4px;border:1px solid #555;background:#222;color:#cfd;';
      noFocus(b);
      b.addEventListener('click', (ev) => { ev.stopPropagation(); open(); });
      ['mousedown', 'mouseup', 'keydown', 'keyup', 'keypress'].forEach((ty) => b.addEventListener(ty, (ev) => ev.stopPropagation()));
      box.appendChild(b);
      rowWord = mk('span'); rowWord.style.cssText = 'color:#667;margin-left:6px';
      box.appendChild(rowWord);
      rowWord.textContent = '(' + stateWord() + ')';
    };
    listeners.push(() => { if (rowWord) rowWord.textContent = '(' + stateWord() + ')'; });
    // Shown once webrtc.js knows this page can go online (a lobby relay or a
    // leaderboard): a page that never plays online has no plates to change.
    const showRow = () => { fillRow(); const box = document.getElementById('plates'); if (box) box.hidden = false; };

    return { look, mine: () => Object.assign({}, mine), host: () => Object.assign({}, host), set: setPlayer, reset, line, open, close, showRow, stateWord,
      onChange: (f) => listeners.push(f) };
  }
  if (root.IKEMEN_BRAND && !root.ikemenPlates) root.ikemenPlates = pageApi();

  root.ikemenPlatesCore = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : this);
