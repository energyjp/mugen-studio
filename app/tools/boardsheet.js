// boardsheet.js - one win pose's frames packed into ONE picture.
//
// The leaderboard used to get one PNG per frame (win-00.png, win-01.png, ...),
// which made the art most of a site's files: 320 frames out of 397 files for 23
// characters, loose even in a packed build. A sheet keeps every frame's pixels
// exactly as they were and puts them side by side in one file; the manifest
// says where each frame sits (sx/sy, with the frame's own w/h).
//
// EXACT, NOT SIMILAR. Each frame is copied in byte for byte, at 1:1. The sheet
// is an indexed PNG when every frame that draws something uses the same
// palette and alpha table (the usual case: one sprite palette per pose), so
// the file says exactly what the per-frame PNGs said. When one table does not
// fit them all (a blended frame is truecolor, two palettes differ), the sheet
// is RGBA and an indexed frame is written as the color and alpha its own
// palette gives each pixel, which is what a browser decodes from its PNG.
// A frame that draws nothing (the extractor's 1x1 see-through frame, kept for
// the timing) never decides the format.
//
// Frames that are the same picture share one spot. Frames are shelf-packed,
// tallest first, with a 1 px see-through gutter all round, so no frame's edge
// ever touches another frame's pixels.
//
// packSheet(frames) -> { png, w, h, indexed, at: [{ sx, sy }] } or null when
// the frames would not fit in MAX_SIDE x MAX_SIDE (the caller writes the
// frames as files then, as before).
//   frames[i]: { w, h, kind: 'indexed', px, pal, alpha }  (px: one index per
//                pixel, pal: RGB triples, alpha: per index; index 0 is always
//                "nothing here", as the extractor's frames treat it)
//            | { w, h, kind: 'rgba', rgba }                (straight alpha)
'use strict';
const sffDecode = require('./sff-decode.js');

const GUTTER = 1;
const MAX_SIDE = 4096;

function palKey(f) {
  const pal = Buffer.alloc(768);
  for (let i = 0; i < 768; i++) pal[i] = f.pal[i] || 0;
  const alpha = Buffer.alloc(256);
  for (let i = 0; i < 256; i++) {
    const v = f.alpha ? f.alpha[i] : 255;
    alpha[i] = (typeof v !== 'number' || !Number.isFinite(v)) ? 255 : v <= 0 ? 0 : v >= 255 ? 255 : Math.round(v);
  }
  alpha[0] = 0;
  return { pal, alpha, key: pal.toString('latin1') + alpha.toString('latin1') };
}

// Does the frame draw anything at all?
function isBlankFrame(f) {
  if (f.kind === 'indexed') {
    const t = palKey(f).alpha;
    for (let i = 0; i < f.w * f.h; i++) if (f.px[i] && t[f.px[i]]) return false;
    return true;
  }
  for (let i = 3; i < f.w * f.h * 4; i += 4) if (f.rgba[i]) return false;
  return true;
}

// The frame as straight RGBA, the way a browser decodes its own PNG.
function toRgba(f) {
  if (f.kind === 'rgba') return f.rgba;
  const { pal, alpha } = palKey(f);
  const out = Buffer.alloc(f.w * f.h * 4);
  for (let i = 0; i < f.w * f.h; i++) {
    const v = f.px[i];
    if (!v || !alpha[v]) continue;
    out[i * 4] = pal[v * 3]; out[i * 4 + 1] = pal[v * 3 + 1]; out[i * 4 + 2] = pal[v * 3 + 2]; out[i * 4 + 3] = alpha[v];
  }
  return out;
}

// Shelf pack: tallest first, rows left to right. -> { W, H, pos } or null.
function shelf(sizes, W) {
  const order = sizes.map((s, i) => i).sort((a, b) => (sizes[b].h - sizes[a].h) || (sizes[b].w - sizes[a].w) || (a - b));
  const pos = new Array(sizes.length);
  let x = GUTTER, y = GUTTER, rowH = 0, maxX = 0;
  for (const i of order) {
    const { w, h } = sizes[i];
    if (w + 2 * GUTTER > W) return null;
    if (x + w + GUTTER > W) { x = GUTTER; y += rowH + GUTTER; rowH = 0; }
    pos[i] = { sx: x, sy: y };
    x += w + GUTTER;
    rowH = Math.max(rowH, h);
    maxX = Math.max(maxX, x);
  }
  const H = y + rowH + GUTTER;
  return H <= MAX_SIDE ? { W: maxX, H, pos } : null;
}

function packSheet(frames) {
  if (!frames || !frames.length) return null;
  const blank = frames.map(isBlankFrame);
  // ONE TABLE OR NONE: indexed only when every frame that draws something is
  // indexed in the same palette and alpha.
  let table = null, indexed = true;
  frames.forEach((f, i) => {
    if (blank[i] || !indexed) return;
    if (f.kind !== 'indexed') { indexed = false; return; }
    const k = palKey(f);
    if (!table) table = k; else if (table.key !== k.key) indexed = false;
  });
  if (!table) indexed = false;
  // The pixels each frame contributes, and one spot per distinct picture.
  const pics = [], picOf = [], seen = new Map();
  frames.forEach((f, i) => {
    let data;
    if (blank[i]) data = indexed ? Buffer.alloc(f.w * f.h) : Buffer.alloc(f.w * f.h * 4);
    else if (indexed) data = Buffer.from(f.px.subarray ? f.px.subarray(0, f.w * f.h) : f.px.slice(0, f.w * f.h));
    else data = Buffer.from(toRgba(f).subarray(0, f.w * f.h * 4));
    const key = f.w + 'x' + f.h + ':' + data.toString('latin1');
    if (!seen.has(key)) { seen.set(key, pics.length); pics.push({ w: f.w, h: f.h, data }); }
    picOf.push(seen.get(key));
  });
  // Width: about square, never narrower than the widest frame.
  let area = 0, widest = 0;
  for (const p of pics) { area += (p.w + GUTTER) * (p.h + GUTTER); widest = Math.max(widest, p.w + 2 * GUTTER); }
  let W = Math.min(MAX_SIDE, Math.max(widest, Math.ceil(Math.sqrt(area * 1.15))));
  let packed = shelf(pics, W);
  while (!packed && W < MAX_SIDE) { W = Math.min(MAX_SIDE, Math.ceil(W * 1.25)); packed = shelf(pics, W); }
  if (!packed) return null;
  const { W: SW, H: SH, pos } = packed;
  const bpp = indexed ? 1 : 4;
  const buf = Buffer.alloc(SW * SH * bpp);
  pics.forEach((p, n) => {
    const { sx, sy } = pos[n];
    for (let y = 0; y < p.h; y++) p.data.copy(buf, ((sy + y) * SW + sx) * bpp, y * p.w * bpp, (y + 1) * p.w * bpp);
  });
  const png = indexed
    ? sffDecode.encodeIndexedPng(buf, SW, SH, table.pal, table.alpha)
    : sffDecode.encodeRgbaPng(buf, SW, SH);
  return { png, w: SW, h: SH, indexed, at: picOf.map((n) => ({ sx: pos[n].sx, sy: pos[n].sy })) };
}

module.exports = { packSheet, toRgba, isBlankFrame, GUTTER, MAX_SIDE };
