// Rebuilds every chunk of a game.lite with the script (lite/unpack-core.js) and
// with lite-unpack.wasm (run by lite/unpack-wasm.js, as the page runs it),
// compares the bytes, and times both. One thread, chunk by chunk, one instance
// reused (FRESH=1: a new one per chunk). Run it on a real lite build after
// editing lib.rs: tools/test-lite.js covers a small one.
// Usage: node lite/unpack-rs/tools/compare.js <game.lite> [lite-unpack.wasm] [js-first|wasm-first]
'use strict';
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..', '..', '..');
const [LITE, WASM = path.join(ROOT, 'public', 'ikemen', 'lite-unpack.wasm'), ORDER] = process.argv.slice(2);
const U = require(path.join(ROOT, 'lite', 'unpack-core.js'));
const W = require(path.join(ROOT, 'lite', 'unpack-wasm.js'));

const mod = new WebAssembly.Module(fs.readFileSync(WASM));
if (!W.usable(mod)) { console.error('not a usable lite-unpack.wasm (an export is missing, or it imports something)'); process.exit(1); }

const fd = fs.openSync(LITE, 'r');
const read = (pos, n) => { const b = Buffer.allocUnsafe(n); fs.readSync(fd, b, 0, n, pos); return new Uint8Array(b.buffer, b.byteOffset, n); };
const head = read(0, 12);
const hlen = new DataView(head.buffer, head.byteOffset, 12).getUint32(8, true);
const header = JSON.parse(Buffer.from(read(12, hlen)).toString('utf8'));
let at = 12 + hlen;
for (const a of header.audio || []) at += a.len;

let inst = null;
function wasmUnpack(bytes, chunk) {
  if (!inst || process.env.FRESH) inst = new WebAssembly.Instance(mod, {});
  const out = W.run(inst, bytes, chunk).slice();
  W.release(inst);
  return { out, memMB: inst.exports.memory.buffer.byteLength / 1048576 };
}

const hr = () => Number(process.hrtime.bigint()) / 1e6;
let tJs = 0, tWasm = 0, bad = 0, maxMem = 0, outBytes = 0;
const rows = [];
header.chunks.forEach((chunk, i) => {
  const bytes = read(at, chunk.len);
  at += chunk.len;
  let js, wa, dJs, dWa;
  const runJs = () => { const t = hr(); js = U.unpackChunk(bytes.slice(), chunk); dJs = hr() - t; };
  const runWa = () => { const t = hr(); const r = wasmUnpack(bytes, chunk); wa = r.out; dWa = hr() - t; maxMem = Math.max(maxMem, r.memMB); };
  if (ORDER === 'wasm-first') { runWa(); runJs(); } else { runJs(); runWa(); }
  const same = js.length === wa.length && Buffer.compare(Buffer.from(js.buffer, js.byteOffset, js.length), Buffer.from(wa.buffer, wa.byteOffset, wa.length)) === 0;
  if (!same) bad++;
  tJs += dJs; tWasm += dWa; outBytes += chunk.out;
  const kind = chunk.s.pix && chunk.s.pix[2] === 'spr' ? 'spr' : 'lzma';
  rows.push(`chunk ${String(i).padStart(2)}  ${(chunk.out / 1048576).toFixed(1).padStart(5)} MB out  pix:${kind.padEnd(4)}  js ${(dJs / 1000).toFixed(2).padStart(6)} s  wasm ${(dWa / 1000).toFixed(2).padStart(6)} s  x${(dJs / dWa).toFixed(2)}  ${same ? 'same bytes' : 'DIFFERENT'}`);
});
console.log(rows.join('\n'));
console.log(JSON.stringify({ chunks: header.chunks.length, rebuiltMB: +(outBytes / 1048576).toFixed(1), identical: header.chunks.length - bad, different: bad,
  jsS: +(tJs / 1000).toFixed(2), wasmS: +(tWasm / 1000).toFixed(2), speedup: +(tJs / tWasm).toFixed(2), wasmPeakMemMB: +maxMem.toFixed(0) }));
