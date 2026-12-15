// WebMUGEN lite - the fast rebuilder: lite-unpack.wasm, run.
//
// lite-unpack.wasm is unpack-core.js unpackChunk ported to Rust
// (lite/unpack-rs, built by `node lite/pack.js --wasm`) and writes the same
// bytes for every chunk, about twice as fast. The page's workers run it
// (lite-main.js) and the packer runs it in its check (pack-worker.js): a lite
// export carries the .wasm only when it rebuilt every chunk of that build to
// the script's bytes. One copy of this runner for both, so they cannot drift.
//
// usable(module)                  true when the module has every export used here
// run(instance, bytes, chunk)     the rebuilt chunk as a VIEW into the instance's
//                                 memory, valid until release(instance) or the next
//                                 run: copy it or compare it first. Throws an Error
//                                 with .damaged = true when the Rust found the chunk
//                                 damaged (that is the answer: the page fails the
//                                 load, it does not ask the script); any other throw
//                                 (a trap) means "use the script for this chunk, and
//                                 a new instance after it".
// release(instance)               frees the last result
//
// One instance can rebuild any number of chunks: everything is freed after each,
// so it holds at most its biggest chunk's worth of memory (wasm memory never
// shrinks; a new instance per chunk left each old one to the garbage collector,
// gigabytes on a big build).
(function (root) {
  'use strict';
  const STREAMS = ['ops', 'copy', 'pix', 'rgba', 'pcm', 'store'];
  const EXPORTS = ['memory', 'alloc', 'free', 'unpack', 'release', 'err_ptr', 'err_len'];

  function usable(mod) {
    try {
      const have = new Set(WebAssembly.Module.exports(mod).map((e) => e.name));
      return EXPORTS.every((n) => have.has(n)) && WebAssembly.Module.imports(mod).length === 0;
    } catch (e) { return false; }
  }

  // The chunk's header entry as the Rust reads it: [n, out, then per stream
  // (STREAMS order): present, clen, rlen, lc (255 = the sprite compressor), lp, pb].
  function descWords(chunk) {
    const w = new Uint32Array(38);
    w[0] = chunk.n; w[1] = chunk.out;
    STREAMS.forEach((name, k) => {
      const s = chunk.s[name];
      if (!s) return;
      const b = 2 + k * 6;
      w[b] = 1; w[b + 1] = s[0]; w[b + 2] = s[1] || 0;
      w[b + 3] = s[2] === 'spr' ? 255 : (s[2] | 0); w[b + 4] = s[3] | 0; w[b + 5] = s[4] | 0;
    });
    return w;
  }

  function run(instance, bytes, chunk) {
    const e = instance.exports;
    // wasm hands addresses back as signed 32-bit numbers: >>> 0 keeps one above 2 GB positive
    // alloc answers 0 when memory cannot grow: a plain error (the caller rebuilds
    // with the script), never a write at address 0
    const p = e.alloc(bytes.length) >>> 0;
    if (!p && bytes.length) throw new Error('lite-unpack.wasm: out of memory');
    new Uint8Array(e.memory.buffer, p, bytes.length).set(bytes);
    const d = e.alloc(38 * 4) >>> 0;
    if (!d) { e.free(p, bytes.length); throw new Error('lite-unpack.wasm: out of memory'); }
    new Uint32Array(e.memory.buffer, d, 38).set(descWords(chunk));
    const o = e.unpack(p, bytes.length, d) >>> 0;
    e.free(p, bytes.length);
    e.free(d, 38 * 4);
    if (!o) {
      const msg = new TextDecoder().decode(new Uint8Array(e.memory.buffer, e.err_ptr() >>> 0, e.err_len() >>> 0));
      const err = new Error(msg || 'game.lite: a damaged chunk');
      err.damaged = true;
      throw err;
    }
    return new Uint8Array(e.memory.buffer, o, chunk.out);
  }

  function release(instance) { instance.exports.release(); }

  const api = { usable, descWords, run, release, STREAMS, EXPORTS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.LiteWasm = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
