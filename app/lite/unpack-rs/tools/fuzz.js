// Damage fuzz: takes real chunks of a game.lite, damages them (seeded), and runs
// the Rust/wasm rebuilder and the JS one on each, in their own threads with a
// time limit. Reports, per case: Rust err / trap / ok / hang, and whether an ok
// Rust result matches the JS.
// The Rust must answer every case with its own error or the right bytes: never
// a trap or a hang (the script is allowed both; the page does not ask it again).
// Usage: node lite/unpack-rs/tools/fuzz.js <game.lite> <chunk,chunk,...> <cases per chunk> [lite-unpack.wasm]
'use strict';
const fs = require('fs');
const path = require('path');
const { Worker } = require('worker_threads');
const ROOT = path.join(__dirname, '..', '..', '..');
const [LITE, CHUNKS, PER, WASM = path.join(ROOT, 'public', 'ikemen', 'lite-unpack.wasm')] = process.argv.slice(2);

const fd = fs.openSync(LITE, 'r');
const read = (pos, n) => { const b = Buffer.allocUnsafe(n); fs.readSync(fd, b, 0, n, pos); return new Uint8Array(b.buffer, b.byteOffset, n); };
const head = read(0, 12);
const hlen = new DataView(head.buffer, head.byteOffset, 12).getUint32(8, true);
const header = JSON.parse(Buffer.from(read(12, hlen)).toString('utf8'));
let at = 12 + hlen;
for (const a of header.audio || []) at += a.len;
const offs = header.chunks.map((c) => { const s = at; at += c.len; return s; });

let seed = 12345;
const rnd = (n) => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return seed % n; };

const RUNNER = `
const { parentPort, workerData } = require('worker_threads');
const { mode, root, wasm, bytes, chunk } = workerData;
try {
  if (mode === 'js') {
    const U = require(require('path').join(root, 'lite', 'unpack-core.js'));
    const out = U.unpackChunk(bytes, chunk);
    parentPort.postMessage({ r: 'ok', out });
  } else {
    const W = require(require('path').join(root, 'lite', 'unpack-wasm.js'));
    const inst = new WebAssembly.Instance(new WebAssembly.Module(require('fs').readFileSync(wasm)), {});
    try { parentPort.postMessage({ r: 'ok', out: W.run(inst, bytes, chunk).slice() }); }
    catch (err) { if (!err.damaged) throw err; parentPort.postMessage({ r: 'err', msg: String(err.message).slice(0, 80) }); }
  }
} catch (err) {
  parentPort.postMessage({ r: err instanceof WebAssembly.RuntimeError ? 'trap' : 'throw', msg: String(err.message).slice(0, 80) });
}`;

function run(mode, bytes, chunk, ms) {
  return new Promise((resolve) => {
    const w = new Worker(RUNNER, { eval: true, workerData: { mode, root: ROOT, wasm: WASM, bytes, chunk }, resourceLimits: { maxOldGenerationSizeMb: 4096 } });
    const t = setTimeout(() => { w.terminate(); resolve({ r: 'hang' }); }, ms);
    w.on('message', (m) => { clearTimeout(t); w.terminate(); resolve(m); });
    w.on('error', (e) => { clearTimeout(t); resolve({ r: 'throw', msg: String(e.message).slice(0, 80) }); });
  });
}

function damage(bytes, chunk) {
  const b = bytes.slice();
  const c = JSON.parse(JSON.stringify(chunk));
  const kind = rnd(6);
  if (kind === 0) { const n = 1 + rnd(4); for (let i = 0; i < n; i++) b[rnd(b.length)] ^= 1 << rnd(8); return { b, c, what: `flip ${n} bit(s)` }; }
  if (kind === 1) { const n = 1 + rnd(64); for (let i = 0; i < n; i++) b[rnd(b.length)] = rnd(256); return { b, c, what: `${n} random bytes` }; }
  if (kind === 2) { const cut = rnd(b.length); return { b: b.subarray(0, cut).slice(), c, what: `truncated to ${cut}/${b.length}` }; }
  if (kind === 3) { const k = Object.keys(c.s).filter((x) => c.s[x])[rnd(Object.keys(c.s).filter((x) => c.s[x]).length)]; const d = rnd(2) ? 1 : -1; c.s[k][1] = Math.max(0, (c.s[k][1] || 0) + d); return { b, c, what: `${k}.rlen ${d > 0 ? '+1' : '-1'}` }; }
  if (kind === 4) { c.n += 1 + rnd(3); return { b, c, what: `n +${c.n - chunk.n}` }; }
  // damage inside the first 64 bytes of a stream (headers, sprite counts, recipe start)
  const keys = Object.keys(c.s).filter((x) => c.s[x]);
  const k = keys[rnd(keys.length)];
  let off = 0; for (const name of ['ops', 'copy', 'pix', 'rgba', 'pcm', 'store']) { if (name === k) break; if (c.s[name]) off += c.s[name][0]; }
  const p = off + rnd(Math.min(64, c.s[k][0] || 1));
  if (p < b.length) b[p] = rnd(256);
  return { b, c, what: `${k} head byte ${p - off}` };
}

(async () => {
  const tally = { rust: {}, agree: 0, disagree: 0, rustOkJsFailed: 0, rustErrJsOk: 0 };
  const odd = [];
  for (const ci of CHUNKS.split(',').map(Number)) {
    const chunk = header.chunks[ci];
    const bytes = read(offs[ci], chunk.len);
    for (let k = 0; k < Number(PER); k++) {
      const { b, c, what } = damage(bytes, chunk);
      const ra = await run('wasm', b, c, 30000);
      const rj = await run('js', b, c, 30000);
      tally.rust[ra.r] = (tally.rust[ra.r] || 0) + 1;
      const tag = `chunk ${ci} ${what}: rust ${ra.r}${ra.msg ? ' (' + ra.msg + ')' : ''} / js ${rj.r}${rj.msg ? ' (' + rj.msg + ')' : ''}`;
      if (ra.r === 'ok' && rj.r === 'ok') {
        if (Buffer.compare(Buffer.from(ra.out), Buffer.from(rj.out)) === 0) tally.agree++; else { tally.disagree++; odd.push('DIFFERENT BYTES ' + tag); }
      } else if (ra.r === 'ok') { tally.rustOkJsFailed++; odd.push(tag); }
      else if (rj.r === 'ok' && ra.r === 'err') { tally.rustErrJsOk++; odd.push(tag); }
      // the page treats any non-damage throw like a trap (the script is asked): all worth a look
      if (ra.r === 'hang' || ra.r === 'trap' || ra.r === 'throw') odd.push(tag);
      console.log(tag);
    }
  }
  console.log('---');
  console.log(odd.length ? 'worth a look:\n' + [...new Set(odd)].join('\n') : 'nothing odd');
  console.log(JSON.stringify(tally));
})();
