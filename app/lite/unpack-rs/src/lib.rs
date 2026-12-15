// WebMUGEN lite - one chunk of game.lite rebuilt, in Rust for WebAssembly.
//
// A line-for-line port of unpack-core.js and the decoders it calls
// (lzma.js lzmaDecode, spritecodec.js decode/unpackStream, codecs.js
// pcxEncode/rle8Encode/pcmInverse/pngFilter/deflateFixed). It must write the
// SAME bytes as the JS for every chunk; tools compare the two chunk by chunk.
//
// Safe Rust only: an index out of range panics, which in WebAssembly is a
// trap the page catches, and the page then rebuilds that chunk with the JS.
//
// The page's side (one instance per worker, reused; everything is freed after
// each chunk, so the instance holds at most one chunk's worth):
//   p = alloc(len)            write the chunk's bytes at p
//   d = alloc(38 * 4)         write the descriptor (u32s, see `Desc`)
//   o = unpack(p, len, d)     0 on a damaged chunk (err_ptr/err_len say why),
//                             else the rebuilt bytes, `out` long
//   copy them out, then free(p, len), free(d, 38 * 4), release()

use std::alloc::{alloc as raw_alloc, dealloc as raw_dealloc, Layout};

// ---------------------------------------------------------------------------
// the chunk descriptor: [n, out, then per stream (ops, copy, pix, rgba, pcm,
// store): present, clen, rlen, lc (255 = the sprite compressor), lp, pb]
pub struct Stream {
    pub present: bool,
    pub clen: usize,
    pub rlen: usize,
    pub lc: u32,
    pub lp: u32,
    pub pb: u32,
}
pub struct Desc {
    pub n: usize,
    pub out: usize,
    pub s: [Stream; 6],
}
pub const SPR: u32 = 255;

impl Desc {
    pub fn from_words(w: &[u32]) -> Desc {
        let st = |k: usize| {
            let b = 2 + k * 6;
            Stream { present: w[b] != 0, clen: w[b + 1] as usize, rlen: w[b + 2] as usize, lc: w[b + 3], lp: w[b + 4], pb: w[b + 5] }
        };
        Desc { n: w[0] as usize, out: w[1] as usize, s: [st(0), st(1), st(2), st(3), st(4), st(5)] }
    }
}

#[inline(always)]
fn at(s: &[u8], i: usize) -> u32 {
    // The JS reads past a stream's end as `undefined`, which the coders turn into 0.
    match s.get(i) { Some(&b) => b as u32, None => 0 }
}

// ---------------------------------------------------------------------------
// LZMA (raw LZMA1), as lzma.js
const IS_MATCH: usize = 0;
const IS_REP: usize = IS_MATCH + 192;
const IS_REP_G0: usize = IS_REP + 12;
const IS_REP_G1: usize = IS_REP_G0 + 12;
const IS_REP_G2: usize = IS_REP_G1 + 12;
const IS_REP0_LONG: usize = IS_REP_G2 + 12;
const POS_SLOT: usize = IS_REP0_LONG + 192;
const POS_SPEC: usize = POS_SLOT + 256;
const ALIGN: usize = POS_SPEC + 115;
const LEN: usize = ALIGN + 16;
const REP_LEN: usize = LEN + 514;
const LZ_LIT: usize = REP_LEN + 514;

struct Rc<'a> {
    src: &'a [u8],
    pos: usize,
    range: u32,
    code: u32,
}

impl<'a> Rc<'a> {
    fn new(src: &'a [u8], start: usize) -> Rc<'a> {
        let p = start + 1;
        let code = (at(src, p) << 24) | (at(src, p + 1) << 16) | (at(src, p + 2) << 8) | at(src, p + 3);
        Rc { src, pos: p + 4, range: 0xFFFF_FFFF, code }
    }
    #[inline(always)]
    fn norm(&mut self) {
        if self.range < 16_777_216 {
            self.range <<= 8;
            self.code = (self.code << 8) | at(self.src, self.pos);
            self.pos += 1;
        }
    }
    #[inline(always)]
    fn bit(&mut self, probs: &mut [u16], i: usize) -> u32 {
        let p = pget(probs, i);
        let bound = (self.range >> 11) * p;
        let b;
        if self.code < bound {
            self.range = bound;
            pset(probs, i, p + ((2048 - p) >> 5));
            b = 0;
        } else {
            self.range -= bound;
            self.code -= bound;
            pset(probs, i, p - (p >> 5));
            b = 1;
        }
        self.norm();
        b
    }
    #[inline(always)]
    fn tree(&mut self, probs: &mut [u16], base: usize, n: u32) -> u32 {
        let mut m: u32 = 1;
        for _ in 0..n { m = (m << 1) | self.bit(probs, base + m as usize); }
        m - (1 << n)
    }
    #[inline(always)]
    fn tree_rev(&mut self, probs: &mut [u16], base: usize, n: u32) -> u32 {
        let (mut m, mut sym) = (1u32, 0u32);
        for k in 0..n {
            let b = self.bit(probs, base + m as usize);
            m = (m << 1) | b;
            sym |= b << k;
        }
        sym
    }
    fn direct(&mut self, n: u32) -> u32 {
        let mut res: u32 = 0;
        for _ in 0..n {
            self.range >>= 1;
            if self.code >= self.range { self.code -= self.range; res = (res << 1) | 1; } else { res <<= 1; }
            self.norm();
        }
        res
    }
    #[inline(always)]
    fn len(&mut self, probs: &mut [u16], base: usize, pos_state: usize) -> u32 {
        if self.bit(probs, base) == 0 { return self.tree(probs, base + 2 + (pos_state << 3), 3); }
        if self.bit(probs, base + 1) == 0 { return 8 + self.tree(probs, base + 130 + (pos_state << 3), 3); }
        16 + self.tree(probs, base + 258, 8)
    }
}

// Chrome runs a module on a quick first compile and swaps in the optimized
// one only on a function's next call, never inside a running one. So the
// per-symbol loop runs in slices of LZ_SLICE output bytes, one call each: the
// first slices run on the quick code, the rest on the optimized code. One
// call for the whole stream ran a whole chunk about 2x slower on a cold
// module (a visit from the kept copy). The slices decode exactly as one loop.
const LZ_SLICE: usize = 1 << 16;

struct Lz<'a> {
    rc: Rc<'a>,
    probs: Vec<u16>,
    pb_mask: usize,
    lp_mask: usize,
    lc: u32,
    lc_shift: u32,
    src_end: usize,
    state: usize,
    reps: [u32; 4],
    op: usize,
}

impl<'a> Lz<'a> {
    // Decodes symbols while op < limit (a match may end past it, up to the end
    // of out). Ok(true): the end marker.
    #[inline(never)]
    fn step(&mut self, out: &mut [u8], limit: usize) -> Result<bool, &'static str> {
        let out_end = out.len();
        let (pb_mask, lp_mask, lc, lc_shift, src_end) = (self.pb_mask, self.lp_mask, self.lc, self.lc_shift, self.src_end);
        let rc = &mut self.rc;
        let probs = &mut self.probs;
        let mut state = self.state;
        let [mut rep0, mut rep1, mut rep2, mut rep3] = self.reps;
        let mut op = self.op;
        let mut ended = false;
        while op < limit {
            if rc.pos > src_end { return Err("lzma: ran out of input"); }
            let pos_state = op & pb_mask;
            if rc.bit(probs, IS_MATCH + (state << 4) + pos_state) == 0 {
                let prev = if op > 0 { out[op - 1] as usize } else { 0 };
                let base = LZ_LIT + 0x300 * (((op & lp_mask) << lc) + (prev >> lc_shift));
                let mut sym: usize = 1;
                if state >= 7 {
                    let back = rep0 as usize + 1;
                    if back > op { return Err("lzma: damaged stream"); }
                    let mut mb = out[op - back] as usize;
                    loop {
                        let mbit = (mb >> 7) & 1;
                        mb <<= 1;
                        let b = rc.bit(probs, base + ((1 + mbit) << 8) + sym) as usize;
                        sym = (sym << 1) | b;
                        if mbit != b || sym >= 0x100 { break; }
                    }
                }
                while sym < 0x100 { sym = (sym << 1) | rc.bit(probs, base + sym) as usize; }
                out[op] = sym as u8;
                op += 1;
                state = if state < 4 { 0 } else if state < 10 { state - 3 } else { state - 6 };
                continue;
            }
            let mut n: u32;
            if rc.bit(probs, IS_REP + state) != 0 {
                if op == 0 { return Err("lzma: damaged stream"); }
                if rc.bit(probs, IS_REP_G0 + state) == 0 {
                    if rc.bit(probs, IS_REP0_LONG + (state << 4) + pos_state) == 0 {
                        state = if state < 7 { 9 } else { 11 };
                        let back = rep0 as usize + 1;
                        if back > op { return Err("lzma: damaged stream (distance)"); }
                        out[op] = out[op - back];
                        op += 1;
                        continue;
                    }
                } else {
                    let d;
                    if rc.bit(probs, IS_REP_G1 + state) == 0 { d = rep1; } else {
                        if rc.bit(probs, IS_REP_G2 + state) == 0 { d = rep2; } else { d = rep3; rep3 = rep2; }
                        rep2 = rep1;
                    }
                    rep1 = rep0;
                    rep0 = d;
                }
                n = rc.len(probs, REP_LEN, pos_state);
                state = if state < 7 { 8 } else { 11 };
            } else {
                rep3 = rep2; rep2 = rep1; rep1 = rep0;
                n = rc.len(probs, LEN, pos_state);
                state = if state < 7 { 7 } else { 10 };
                let slot = rc.tree(probs, POS_SLOT + ((if n < 4 { n } else { 3 }) as usize) * 64, 6);
                if slot < 4 { rep0 = slot; } else {
                    let nb = (slot >> 1) - 1;
                    let mut d: u32 = (2 | (slot & 1)) << nb;
                    if slot < 14 { d = d.wrapping_add(rc.tree_rev(probs, POS_SPEC + d as usize - slot as usize, nb)); }
                    else {
                        d = d.wrapping_add(rc.direct(nb - 4).wrapping_mul(16));
                        d = d.wrapping_add(rc.tree_rev(probs, ALIGN, 4));
                    }
                    if d == 0xFFFF_FFFF { ended = true; break; }
                    rep0 = d;
                }
            }
            n += 2;
            let back = rep0 as usize + 1;
            if back > op { return Err("lzma: damaged stream (distance)"); }
            let from = op - back;
            let mut n = n as usize;
            if op + n > out_end { n = out_end - op; }
            if back >= n {
                out.copy_within(from..from + n, op);
                op += n;
            } else {
                for k in 0..n { out[op + k] = out[from + k]; }
                op += n;
            }
        }
        self.state = state;
        self.reps = [rep0, rep1, rep2, rep3];
        self.op = op;
        Ok(ended)
    }
}

pub fn lzma_decode(src: &[u8], out: &mut [u8], lc: u32, lp: u32, pb: u32) -> Result<(), &'static str> {
    if lc > 8 || lp > 4 || pb > 4 { return Err("lzma: bad properties"); }
    let out_end = out.len();
    let mut lz = Lz {
        rc: Rc::new(src, 0),
        probs: vec![1024u16; LZ_LIT + (0x300usize << (lc + lp))],
        pb_mask: (1usize << pb) - 1,
        lp_mask: (1usize << lp) - 1,
        lc,
        lc_shift: 8 - lc,
        src_end: src.len() + 8,
        state: 0,
        reps: [0; 4],
        op: 0,
    };
    while lz.op < out_end {
        let limit = if out_end - lz.op > LZ_SLICE { lz.op + LZ_SLICE } else { out_end };
        if lz.step(out, limit)? { break; }
    }
    if lz.op != out_end { return Err("lzma: stream ended early"); }
    Ok(())
}

// ---------------------------------------------------------------------------
// the sprite compressor's decoder, as spritecodec.js decode()
const SA: usize = 0;
const SL2: usize = SA + 64;
const SL1: usize = SL2 + 256;
const SB: usize = SL1 + 256;
const SCC: usize = SB + 256;
const SD: usize = SCC + 128;
const SE: usize = SD + 32;
const RUN_END: usize = SE + 32;
const RUN_N: usize = RUN_END + 16;
const RUN_M: usize = RUN_N + 64;
const SLIT: usize = RUN_M + 128;
const NPROB: usize = SLIT + 65536;
const TBITS: u32 = 18;

#[derive(Clone, Copy)]
struct Img { base: usize, stride: usize, h: usize, rf: isize, dx: isize, dy: isize }

struct Src<'a> { src: &'a [u8], sp: usize, range: u32, code: u32, probs: Vec<u16> }

impl<'a> Src<'a> {
    #[inline(always)]
    fn norm(&mut self) {
        while self.range < 16_777_216 {
            self.range <<= 8;
            self.code = (self.code << 8) | at(self.src, self.sp);
            self.sp += 1;
        }
    }
    #[inline(always)]
    fn bit(&mut self, i: usize) -> u32 {
        let pf = pget(&self.probs, i);
        let bound = (self.range >> 16) * pf;
        if self.code < bound {
            self.range = bound;
            pset(&mut self.probs, i, pf + ((65536 - pf) >> 5));
            self.norm();
            0
        } else {
            self.code -= bound;
            self.range -= bound;
            pset(&mut self.probs, i, pf - (pf >> 5));
            self.norm();
            1
        }
    }
    #[inline(always)]
    fn run(&mut self, t: usize, max: usize, ectx: usize) -> usize {
        if self.bit(RUN_END + t * 8 + ectx) == 1 { return max; }
        let tb = RUN_N + t * 32;
        let mut n: usize = 1;
        // the encoder writes at most 31 bits (a length under 2^31): a 32nd is
        // damage, answered with a length no caller accepts (an error, never an
        // index past the table: the script loops forever here)
        while self.bit(tb + n) == 1 { n += 1; if n >= 32 { return usize::MAX; } }
        let mut v: usize = 1;
        if n > 1 {
            v = (v << 1) | self.bit(RUN_M + t * 64 + n * 2) as usize;
            let mut k = n - 2;
            while k > 0 {
                self.range >>= 1;
                if self.code >= self.range { self.code -= self.range; v = (v << 1) | 1; } else { v <<= 1; }
                self.norm();
                k -= 1;
            }
        }
        v - 1
    }
}

// `unchecked` is a measuring build only (how much the bounds checks cost); never shipped.
#[inline(always)]
fn rd(p: &[u8], i: isize) -> i32 {
    #[cfg(feature = "unchecked")]
    unsafe { *p.get_unchecked(i as usize) as i32 }
    #[cfg(not(feature = "unchecked"))]
    { p[i as usize] as i32 }
}
#[inline(always)]
fn pget(p: &[u16], i: usize) -> u32 {
    #[cfg(feature = "unchecked")]
    unsafe { *p.get_unchecked(i) as u32 }
    #[cfg(not(feature = "unchecked"))]
    { p[i] as u32 }
}
#[inline(always)]
fn pset(p: &mut [u16], i: usize, v: u32) {
    #[cfg(feature = "unchecked")]
    unsafe { *p.get_unchecked_mut(i) = v as u16; }
    #[cfg(not(feature = "unchecked"))]
    { p[i] = v as u16; }
}

#[inline(always)]
fn ix(i: isize) -> usize {
    // a negative index becomes huge and fails the bounds check (a trap), as it should
    i as usize
}

// One row of one sprite (one call per row: see LZ_SLICE).
#[derive(Clone, Copy)]
struct Row { s: isize, y: isize, row: isize, up: isize, x0: isize, x1: isize, rrow: isize, ux0: isize, ux1: isize, urow: isize }

#[inline(never)]
fn sprite_row(c: &mut Src, t1: &mut [u8], t2: &mut [u8], hist: &mut (usize, usize), pix: &mut [u8], g: Row) -> Result<(), &'static str> {
    let Row { s, y, row, up, x0, x1, rrow, ux0, ux1, urow } = g;
    let ts = 32 - TBITS;
    let (mut h1hist, mut h2hist) = *hist;
    let mut x: isize = 0;
    let (mut skip_ref, mut skip_w) = (false, false);
    while x < s {
        let p = row + x;
        let nn_: i32 = if y > 0 { rd(pix, up + x) } else if x > 0 { rd(pix, p - 1) } else { 0 };
        let n = nn_;
        let w: i32 = if x > 0 { rd(pix, p - 1) } else { n };
        let nw: i32 = if x > 0 && y > 0 { rd(pix, up + x - 1) } else { n };
        let ne: i32 = if y > 0 && x + 1 < s { rd(pix, up + x + 1) } else { n };
        let in_ref = x >= x0 && x < x1;
        let r: i32 = if in_ref { rd(pix, rrow + x) } else { -1 };
        let hit_w = if x > 0 { if x - 1 >= x0 && x - 1 < x1 { rd(pix, rrow + x - 1) == w } else { false } } else { true };
        let hit_n = if y > 0 { if x >= ux0 && x < ux1 { rd(pix, urow + x) == n } else { false } } else { true };
        let flat = w == n && n == nw && n == ne;

        if in_ref && hit_w && hit_n && !skip_ref {
            let max = (x1 - x) as usize;
            let len = c.run(0, max, (flat as usize) | (((r == w) as usize) << 1) | (((x == 0) as usize) << 2));
            if len > max { return Err("sprite stream: damaged (a run past the reference)"); }
            let (pu, ru) = (ix(p), ix(rrow + x));
            if len >= 16 && ru + len <= pu {
                pix.copy_within(ru..ru + len, pu);
            } else {
                for k in 0..len { pix[pu + k] = pix[ru + k]; }
            }
            x += len as isize;
            if len > 0 { skip_w = false; }
            if len < max { skip_ref = true; }
            continue;
        }
        if flat && !skip_w && (!in_ref || !hit_w || skip_ref) {
            let max = (s - x) as usize;
            let len = c.run(1, max, (in_ref as usize) | (((x == 0) as usize) << 1) | (((y == 0) as usize) << 2));
            if len > max { return Err("sprite stream: damaged (a run past the row)"); }
            let pu = ix(p);
            pix[pu..pu + len].fill(w as u8);
            x += len as isize;
            if len > 0 { skip_ref = false; }
            if len < max { skip_w = true; }
            continue;
        }

        let ww: i32 = if x > 1 { rd(pix, p - 2) } else { w };
        let nn: i32 = if y > 1 { rd(pix, up - s + x) } else { n };
        let nee: i32 = if y > 0 && x + 2 < s { rd(pix, up + x + 2) } else { ne };
        let nww: i32 = if y > 0 && x > 1 { rd(pix, up + x - 2) } else { nw };
        const M: u32 = 0x2F0B_3A55;
        let mut hh = ((w + 1) as u32).wrapping_mul(M);
        hh = (hh ^ n as u32).wrapping_mul(M);
        hh = (hh ^ ne as u32).wrapping_mul(M);
        hh = (hh ^ nw as u32).wrapping_mul(M);
        hh ^= ww as u32;
        let i1 = (hh.wrapping_mul(0x9E37_79B1) >> ts) as usize;
        let i2 = ((hh ^ ((nn as u32) << 9) ^ ((nee as u32) << 17) ^ ((nww as u32) << 25)).wrapping_mul(0x9E37_79B1) >> ts) as usize;
        let p1 = t1[i1] as i32;
        let p2 = t2[i2] as i32;
        let mut got: i32 = -1;
        let mut n_out: usize = 0;
        let (mut o0, mut o1, mut o2, mut o3) = (-1i32, -1i32, -1i32, -1i32);
        if skip_w { o0 = w; n_out += 1; }
        if in_ref {
            if skip_ref { o1 = r; n_out += 1; }
            else if c.bit(SA + ((hit_w as usize) | ((hit_n as usize) << 1) | (((r == w) as usize) << 2) | (((r == n) as usize) << 3) | (((w == n) as usize) << 4) | (((r == p2) as usize) << 5))) == 0 { got = r; }
            else { o1 = r; n_out += 1; }
        }
        let n3 = |k: usize| if k > 3 { 3 } else { k };
        if got < 0 && p2 != o0 && p2 != o1 {
            if c.bit(SL2 + (h2hist | (((p2 == p1) as usize) << 2) | (((p2 == w) as usize) << 3) | (((p2 == n) as usize) << 4) | (n3(n_out) << 5) | (if h1hist & 1 != 0 { 128 } else { 0 }))) == 0 { got = p2; }
            else { o2 = p2; n_out += 1; }
        }
        if got < 0 && p1 != o0 && p1 != o1 && p1 != o2 {
            if c.bit(SL1 + (h1hist | (((p1 == w) as usize) << 2) | (((p1 == n) as usize) << 3) | (((p1 == ne) as usize) << 4) | (n3(n_out) << 5) | (if h2hist & 1 != 0 { 128 } else { 0 }))) == 0 { got = p1; }
            else { o3 = p1; n_out += 1; }
        }
        if got < 0 && w != o0 && w != o1 && w != o2 && w != o3 {
            if c.bit(SB + (((w == n) as usize) | (((n == ne) as usize) << 1) | (((n == nw) as usize) << 2) | (((w == nw) as usize) << 3) | (((ww == w) as usize) << 4) | (n3(n_out) << 5))) == 0 { got = w; }
            else { n_out += 1; }
        }
        if got < 0 && n != w && n != o1 && n != o2 && n != o3 {
            if c.bit(SCC + (((n == ne) as usize) | (((n == nw) as usize) << 1) | (((nn == n) as usize) << 2) | (((w == nw) as usize) << 3) | (n3(n_out) << 4))) == 0 { got = n; }
            else { n_out += 1; }
        }
        if got < 0 && ne != w && ne != n && ne != o1 && ne != o2 && ne != o3 {
            if c.bit(SD + (((nw == w) as usize) | (((nw == n) as usize) << 1) | (((w == n) as usize) << 2) | (n3(n_out) << 3))) == 0 { got = ne; }
            else { n_out += 1; }
        }
        if got < 0 && nw != w && nw != n && nw != ne && nw != o1 && nw != o2 && nw != o3 {
            if c.bit(SE + (((w == n) as usize) | (((n == ne) as usize) << 1) | (n3(n_out) << 3))) == 0 { got = nw; }
        }
        if got < 0 {
            let tb = SLIT + ((w as usize) << 8);
            let mut m: usize = 1;
            while m < 256 { m = (m << 1) | c.bit(tb + m) as usize; }
            got = (m & 0xFF) as i32;
        }
        pix[ix(p)] = got as u8;
        h1hist = ((h1hist << 1) | ((p1 == got) as usize)) & 3;
        h2hist = ((h2hist << 1) | ((p2 == got) as usize)) & 3;
        t1[i1] = got as u8;
        t2[i2] = got as u8;
        skip_ref = false;
        skip_w = false;
        x += 1;
    }
    *hist = (h1hist, h2hist);
    Ok(())
}

fn sprite_decode(src: &[u8], pos: usize, pix: &mut [u8], images: &[Img]) -> Result<(), &'static str> {
    let mut c = Src { src, sp: pos + 1, range: 0xFFFF_FFFF, code: 0, probs: vec![32768u16; NPROB] };
    let p0 = pos + 1;
    c.code = (at(src, p0) << 24) | (at(src, p0 + 1) << 16) | (at(src, p0 + 2) << 8) | at(src, p0 + 3);
    c.sp = p0 + 4;
    let mut t1 = vec![0u8; 1 << TBITS];
    let mut t2 = vec![0u8; 1 << TBITS];
    let mut hist = (0usize, 0usize);   // (h1hist, h2hist), carried from row to row
    for im in images.iter() {
        let s = im.stride as isize;
        let hh_ = im.h as isize;
        let base = im.base as isize;
        let has_ref = im.rf >= 0;
        if s == 0 { continue; }   // no pixels in any row: nothing to write, nothing coded (as the JS)
        let (mut rs, mut rh, mut rbase, mut dx, mut dy) = (0isize, 0isize, 0isize, 0isize, 0isize);
        if has_ref {
            let r = images[im.rf as usize];
            rs = r.stride as isize; rh = r.h as isize; rbase = r.base as isize; dx = im.dx; dy = im.dy;
        }
        for y in 0..hh_ {
            let row = base + y * s;
            let up = row - s;
            let (mut x0, mut x1, mut rrow) = (0isize, 0isize, 0isize);
            if has_ref {
                let ry = y + dy;
                if ry >= 0 && ry < rh {
                    x0 = if dx < 0 { -dx } else { 0 };
                    x1 = if rs - dx < s { rs - dx } else { s };
                    if x1 < x0 { x1 = x0; }
                    rrow = rbase + ry * rs + dx;
                }
            }
            let (mut ux0, mut ux1, mut urow) = (0isize, 0isize, 0isize);
            if has_ref && y > 0 {
                let ry = y - 1 + dy;
                if ry >= 0 && ry < rh {
                    ux0 = if dx < 0 { -dx } else { 0 };
                    ux1 = if rs - dx < s { rs - dx } else { s };
                    if ux1 < ux0 { ux1 = ux0; }
                    urow = rbase + ry * rs + dx;
                }
            }
            sprite_row(&mut c, &mut t1, &mut t2, &mut hist, pix, Row { s, y, row, up, x0, x1, rrow, ux0, ux1, urow })?;
        }
    }
    Ok(())
}

pub fn sprite_unpack_stream(src: &[u8], pix: &mut [u8]) -> Result<(), &'static str> {
    let mut p = 0usize;
    let num = |p: &mut usize| -> Result<u64, &'static str> {
        let (mut v, mut mul) = (0u64, 1u64);
        loop {
            let b = *src.get(*p).ok_or("sprite stream: header cut short")? as u64;
            *p += 1;
            v += (b & 0x7F) * mul;
            if b < 0x80 { return Ok(v); }
            mul = mul.checked_mul(128).ok_or("sprite stream: bad number")?;
        }
    };
    const BAD: &str = "sprite stream: damaged header";
    let count = num(&mut p)?;
    // every sprite's header takes at least 5 bytes: a bigger count is damage, not a reason to reserve memory
    if count > (src.len() / 5) as u64 { return Err(BAD); }
    let count = count as usize;
    let mut images = Vec::with_capacity(count);
    let mut base = 0usize;
    let small = |v: u64| -> Result<usize, &'static str> { if v < (1 << 30) { Ok(v as usize) } else { Err(BAD) } };
    let zig = |z: u64| -> Result<isize, &'static str> {
        if z >= (1 << 31) { return Err(BAD); }
        let z = z as i64;
        Ok((if z % 2 != 0 { -(z + 1) / 2 } else { z / 2 }) as isize)
    };
    for i in 0..count {
        let stride = small(num(&mut p)?)?;
        let h = small(num(&mut p)?)?;
        let back = small(num(&mut p)?)?;
        let dx = zig(num(&mut p)?)?;
        let dy = zig(num(&mut p)?)?;
        if back > i { return Err("sprite stream: a reference before the first sprite"); }
        images.push(Img { base, stride, h, rf: if back > 0 { (i - back) as isize } else { -1 }, dx, dy });
        base = stride.checked_mul(h).and_then(|n| base.checked_add(n)).ok_or(BAD)?;
    }
    if base != pix.len() { return Err("sprite stream: its sprites do not add up to the stream's size"); }
    sprite_decode(src, p, pix, &images)
}

// ---------------------------------------------------------------------------
// the small codecs, as codecs.js
#[inline(never)]   // one call per file: see LZ_SLICE
fn pcx_encode(raw: &[u8], rpos: usize, total: usize, line: usize, out: &mut [u8], opos: usize) -> usize {
    let (mut i, mut o) = (rpos, opos);
    let end = rpos + total;
    let mut line_end = if line > 0 { rpos + line } else { end };
    while i < end {
        if i >= line_end { line_end += line; }
        let v = raw[i];
        let mut lim = i + 63;
        if lim > line_end { lim = line_end; }
        let mut j = i + 1;
        while j < lim && raw[j] == v { j += 1; }
        let n = j - i;
        if n > 1 || v >= 0xC0 { out[o] = 0xC0 | n as u8; out[o + 1] = v; o += 2; } else { out[o] = v; o += 1; }
        i = j;
    }
    o - opos
}

#[inline(never)]   // one call per file: see LZ_SLICE
fn rle8_encode(raw: &[u8], rpos: usize, total: usize, line: usize, min_run: usize, out: &mut [u8], opos: usize) -> usize {
    let (mut i, mut o) = (rpos, opos);
    let end = rpos + total;
    let mut line_end = if line > 0 { rpos + line } else { end };
    while i < end {
        if i >= line_end { line_end += line; }
        let v = raw[i];
        let mut lim = i + 63;
        if lim > line_end { lim = line_end; }
        let mut j = i + 1;
        while j < lim && raw[j] == v { j += 1; }
        let n = j - i;
        if (v & 0xC0) == 0x40 || n >= min_run { out[o] = 0x40 | n as u8; out[o + 1] = v; o += 2; i = j; }
        else { out[o] = v; o += 1; i += 1; }
    }
    o - opos
}

#[inline(never)]   // one call per file: see LZ_SLICE
fn pcm_inverse(src: &[u8], pos: usize, len: usize, width: usize, ch: usize, out: &mut [u8], opos: usize) {
    let frame = width * ch;
    let frames = if frame > 0 { len / frame } else { 0 };
    let n = frames * ch;
    if width == 1 {
        for k in 0..n {
            let prev = if k >= ch { out[opos + k - ch] } else { 0 };
            out[opos + k] = src[pos + k].wrapping_add(prev);
        }
    } else {
        for k in 0..n {
            let d = src[pos + k] as u32 | ((src[pos + n + k] as u32) << 8);
            let q = opos + k * 2;
            let prev = if k >= ch { out[q - ch * 2] as u32 | ((out[q - ch * 2 + 1] as u32) << 8) } else { 0 };
            let cur = (d + prev) & 0xFFFF;
            out[q] = cur as u8;
            out[q + 1] = (cur >> 8) as u8;
        }
    }
    let used = frames * frame;
    for k in used..len { out[opos + k] = src[pos + k]; }
}

#[inline(never)]   // one call per file: see LZ_SLICE
fn png_filter(raw: &[u8], rpos: usize, row_bytes: usize, h: usize, bpp: usize, filter: u8, out: &mut [u8]) -> usize {
    let mut o = 0usize;
    for y in 0..h {
        let r = rpos + y * row_bytes;
        out[o] = filter;
        o += 1;
        let row = &raw[r..r + row_bytes];
        let dst = &mut out[o..o + row_bytes];
        match filter {
            0 => dst.copy_from_slice(row),
            1 => for x in 0..row_bytes { dst[x] = row[x].wrapping_sub(if x >= bpp { row[x - bpp] } else { 0 }); },
            2 => if y > 0 {
                let upr = &raw[r - row_bytes..r];
                for x in 0..row_bytes { dst[x] = row[x].wrapping_sub(upr[x]); }
            } else { dst.copy_from_slice(row); },
            _ => {
                for x in 0..row_bytes {
                    let a = if x >= bpp { row[x - bpp] as i32 } else { 0 };
                    let b = if y > 0 { raw[r + x - row_bytes] as i32 } else { 0 };
                    let c = if y > 0 && x >= bpp { raw[r + x - row_bytes - bpp] as i32 } else { 0 };
                    let p = a + b - c;
                    let pa = (p - a).abs();
                    let pb = (p - b).abs();
                    let pc = (p - c).abs();
                    let pred = if pa <= pb && pa <= pc { a } else if pb <= pc { b } else { c };
                    dst[x] = (row[x] as i32 - pred) as u8;
                }
            }
        }
        o += row_bytes;
    }
    o
}

const DIST_BASE: [u32; 30] = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
const DIST_XBITS: [u32; 30] = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];

fn rev(mut v: u32, n: u32) -> u32 {
    let mut r = 0;
    for _ in 0..n { r = (r << 1) | (v & 1); v >>= 1; }
    r
}

struct Deflate {
    len_code: [u16; 259], len_bits: [u8; 259], len_xbits: [u8; 259], len_xval: [u16; 259],
    dist_sym: [u8; 512], dist_rev: [u16; 30], lit_code: [u16; 256], lit_bits: [u8; 256],
    head: Vec<i32>, prev: Vec<i32>,
}

impl Deflate {
    fn new() -> Deflate {
        let mut d = Deflate {
            len_code: [0; 259], len_bits: [0; 259], len_xbits: [0; 259], len_xval: [0; 259],
            dist_sym: [0; 512], dist_rev: [0; 30], lit_code: [0; 256], lit_bits: [0; 256],
            head: vec![-1; 1 << 15], prev: vec![0; 1 << 15],
        };
        let base = [3u32, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
        let xb = [0u8, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
        for s in 0..29 {
            let top = if s == 28 { 258 } else { base[s + 1] - 1 };
            for l in base[s]..=top {
                let sym = 257 + s as u32;
                let l = l as usize;
                if sym < 280 { d.len_code[l] = rev(sym - 256, 7) as u16; d.len_bits[l] = 7; }
                else { d.len_code[l] = rev(0xC0 + sym - 280, 8) as u16; d.len_bits[l] = 8; }
                d.len_xbits[l] = xb[s];
                d.len_xval[l] = (l as u32 - base[s]) as u16;
            }
        }
        d.len_code[258] = rev(0xC0 + 285 - 280, 8) as u16; d.len_bits[258] = 8; d.len_xbits[258] = 0; d.len_xval[258] = 0;
        for s in 0..30 {
            let top = if s == 29 { 32768 } else { DIST_BASE[s + 1] - 1 };
            for dd in DIST_BASE[s]..=top {
                if dd <= 256 { d.dist_sym[(dd - 1) as usize] = s as u8; } else { d.dist_sym[256 + ((dd - 1) >> 7) as usize] = s as u8; }
            }
            d.dist_rev[s] = rev(s as u32, 5) as u16;
        }
        for v in 0..256u32 {
            if v < 144 { d.lit_code[v as usize] = rev(0x30 + v, 8) as u16; d.lit_bits[v as usize] = 8; }
            else { d.lit_code[v as usize] = rev(0x190 + v - 144, 9) as u16; d.lit_bits[v as usize] = 9; }
        }
        d
    }

    // One final block, fixed Huffman codes, greedy matching: the same bytes as codecs.js deflateFixed.
    #[inline(never)]   // see LZ_SLICE
    fn run(&mut self, src: &[u8], n: usize, out: &mut [u8], opos: usize) -> usize {
        self.head.fill(-1);
        let head = &mut self.head;
        let prev = &mut self.prev;
        let mut o = opos;
        let (mut bb, mut bc): (u32, u32) = (3, 3);
        let end = n;
        let mut i = 0usize;
        macro_rules! flush { () => { while bc >= 8 { out[o] = bb as u8; o += 1; bb >>= 8; bc -= 8; } }; }
        while i < end {
            let (mut best, mut best_dist) = (0usize, 0usize);
            if i + 3 <= end {
                let h = (((src[i] as usize) << 10) ^ ((src[i + 1] as usize) << 5) ^ src[i + 2] as usize) & 0x7FFF;
                let mut cand = head[h];
                let maxl = if end - i < 258 { end - i } else { 258 };
                let mut chain = 24;
                while cand >= 0 && i - cand as usize <= 32768 && chain > 0 {
                    chain -= 1;
                    let cu = cand as usize;
                    if src[cu + best] == src[i + best] {
                        let mut l = 0;
                        while l < maxl && src[cu + l] == src[i + l] { l += 1; }
                        if l > best { best = l; best_dist = i - cu; if l >= maxl { break; } }
                    }
                    let nx = prev[cu & 0x7FFF];
                    if nx >= cand { break; }
                    cand = nx;
                }
                prev[i & 0x7FFF] = head[h];
                head[h] = i as i32;
            }
            if best >= 3 {
                bb |= (self.len_code[best] as u32) << bc; bc += self.len_bits[best] as u32;
                flush!();
                if self.len_xbits[best] != 0 { bb |= (self.len_xval[best] as u32) << bc; bc += self.len_xbits[best] as u32; }
                let ds = if best_dist <= 256 { self.dist_sym[best_dist - 1] } else { self.dist_sym[256 + ((best_dist - 1) >> 7)] } as usize;
                flush!();
                bb |= (self.dist_rev[ds] as u32) << bc; bc += 5;
                flush!();
                if DIST_XBITS[ds] != 0 { bb |= (best_dist as u32 - DIST_BASE[ds]) << bc; bc += DIST_XBITS[ds]; }
                flush!();
                let stop = i + best;
                if best <= 24 {
                    let lim = if stop + 3 <= end { stop } else { end - 2 };
                    let mut j = i + 1;
                    while j < lim {
                        let h = (((src[j] as usize) << 10) ^ ((src[j + 1] as usize) << 5) ^ src[j + 2] as usize) & 0x7FFF;
                        prev[j & 0x7FFF] = head[h];
                        head[h] = j as i32;
                        j += 1;
                    }
                }
                i = stop;
            } else {
                let v = src[i] as usize;
                i += 1;
                bb |= (self.lit_code[v] as u32) << bc; bc += self.lit_bits[v] as u32;
                flush!();
            }
        }
        bc += 7;
        flush!();
        if bc > 0 { out[o] = bb as u8; o += 1; }
        o - opos
    }
}

// ---------------------------------------------------------------------------
// one chunk, as unpack-core.js unpackChunk
const OP_COPY: u8 = 0;
const OP_STORE: u8 = 1;
const OP_PCX: u8 = 2;
const OP_RLE8: u8 = 3;
const OP_PCM: u8 = 4;
const OP_PNG: u8 = 5;
const OP_ZERO: u8 = 6;

pub fn unpack_chunk(bytes: &[u8], d: &Desc) -> Result<Vec<u8>, &'static str> {
    // ---- the streams ----
    let mut streams: Vec<Vec<u8>> = Vec::with_capacity(5);
    let mut store: &[u8] = &[];
    let mut at_ = 0usize;
    for (k, st) in d.s.iter().enumerate() {
        if !st.present { if k < 5 { streams.push(Vec::new()); } continue; }
        let end = at_.checked_add(st.clen).ok_or("game.lite: bad stream length")?;
        let src = bytes.get(at_..end.min(bytes.len())).ok_or("game.lite: a stream past the chunk's end")?;
        if k == 5 { store = src; }
        else {
            let mut out = vec![0u8; st.rlen];
            if st.rlen > 0 {
                if st.lc == SPR { sprite_unpack_stream(src, &mut out)?; }
                else { lzma_decode(src, &mut out, st.lc, st.lp, st.pb)?; }
            }
            streams.push(out);
        }
        at_ = end;
    }
    let ops = &streams[0];
    let copy = &streams[1];
    let pix = &streams[2];
    let rgba = &streams[3];
    let pcm = &streams[4];

    // ---- the recipe ----
    let mut ip = 0usize;
    let varint = |ip: &mut usize| -> Result<usize, &'static str> {
        let (mut v, mut mul) = (0u64, 1u64);
        loop {
            let b = *ops.get(*ip).ok_or("game.lite: the recipe ended early")? as u64;
            *ip += 1;
            v += (b & 0x7F) * mul;
            if b < 0x80 { return usize::try_from(v).map_err(|_| "game.lite: bad number"); }
            mul = mul.checked_mul(128).ok_or("game.lite: bad number")?;
        }
    };
    let mut out = vec![0u8; d.out];
    // a stretch [a, a + n) that must fit in `cap`: damage (or a crafted number) is an error, never a wrap
    let span = |a: usize, n: usize, cap: usize| -> Result<usize, &'static str> {
        a.checked_add(n).filter(|&e| e <= cap).ok_or("game.lite: damaged recipe (a stretch past its stream)")
    };
    let mut lines: Vec<u8> = vec![0u8; 1 << 16];
    let mut defl = Deflate::new();
    let (mut o, mut cp, mut pp, mut mp, mut sp, mut gp) = (0usize, 0usize, 0usize, 0usize, 0usize, 0usize);
    for _f in 0..d.n {
        let count = varint(&mut ip)?;
        for _k in 0..count {
            let t = *ops.get(ip).ok_or("game.lite: the recipe ended early")?;
            ip += 1;
            match t {
                OP_COPY => {
                    let len = varint(&mut ip)?;
                    let (ce, oe) = (span(cp, len, copy.len())?, span(o, len, d.out)?);
                    out[o..oe].copy_from_slice(&copy[cp..ce]);
                    cp = ce; o = oe;
                }
                OP_STORE => {
                    let len = varint(&mut ip)?;
                    let (se, oe) = (span(sp, len, store.len())?, span(o, len, d.out)?);
                    out[o..oe].copy_from_slice(&store[sp..se]);
                    sp = se; o = oe;
                }
                OP_PCX => {
                    let raw = varint(&mut ip)?; let line = varint(&mut ip)?;
                    let pe = span(pp, raw, pix.len())?;
                    o += pcx_encode(pix, pp, raw, line, &mut out, o); pp = pe;
                }
                OP_RLE8 => {
                    let raw = varint(&mut ip)?; let line = varint(&mut ip)?; let min = varint(&mut ip)?;
                    let pe = span(pp, raw, pix.len())?;
                    o += rle8_encode(pix, pp, raw, line, min, &mut out, o); pp = pe;
                }
                OP_PCM => {
                    let len = varint(&mut ip)?; let width = varint(&mut ip)?; let ch = varint(&mut ip)?;
                    if width == 0 || ch == 0 { return Err("game.lite: damaged recipe (a sound with no samples)"); }
                    // width * ch in 32 bits: a wrap would rebuild other bytes than the script's
                    if width.checked_mul(ch).is_none() { return Err("game.lite: damaged recipe (a sound frame too big)"); }
                    let (me, oe) = (span(mp, len, pcm.len())?, span(o, len, d.out)?);
                    pcm_inverse(pcm, mp, len, width, ch, &mut out, o); mp = me; o = oe;
                }
                OP_PNG => {
                    let raw = varint(&mut ip)?; let row_bytes = varint(&mut ip)?; let bpp = varint(&mut ip)?; let filter = varint(&mut ip)?;
                    if row_bytes == 0 || raw % row_bytes != 0 || filter > 255 { return Err("game.lite: damaged recipe (a PNG)"); }
                    let filter = filter as u8;
                    let h = raw / row_bytes;
                    // the stretch is checked before any memory is taken for it
                    let e = if bpp == 1 { span(pp, raw, pix.len())? } else { span(gp, raw, rgba.len())? };
                    let fl = raw.checked_add(h).ok_or("game.lite: damaged recipe (a PNG)")?;
                    if lines.len() < fl { lines = vec![0u8; fl.checked_mul(2).ok_or("game.lite: damaged recipe (a PNG)")?]; }
                    if bpp == 1 { png_filter(pix, pp, row_bytes, h, bpp, filter, &mut lines); pp = e; }
                    else { png_filter(rgba, gp, row_bytes, h, bpp, filter, &mut lines); gp = e; }
                    o += defl.run(&lines, fl, &mut out, o);
                }
                OP_ZERO => { let n = varint(&mut ip)?; o = span(o, n, d.out)?; }
                _ => return Err("game.lite: unknown op"),
            }
        }
    }
    if o != d.out { return Err("game.lite: a chunk rebuilt to the wrong size"); }
    Ok(out)
}

// ---------------------------------------------------------------------------
// the WebAssembly exports
static mut ERR_PTR: usize = 0;
static mut ERR_LEN: usize = 0;

#[no_mangle]
pub extern "C" fn alloc(n: usize) -> *mut u8 {
    // null when n is 0 or the memory cannot grow: unpack-wasm.js checks
    if n == 0 { return std::ptr::null_mut(); }
    unsafe { raw_alloc(Layout::from_size_align(n, 8).unwrap()) }
}

#[no_mangle]
pub extern "C" fn free(p: *mut u8, n: usize) {
    if n == 0 || p.is_null() { return; }
    unsafe { raw_dealloc(p, Layout::from_size_align(n, 8).unwrap()) }
}

// the last chunk's rebuilt bytes, kept until the page has copied them
static mut LAST: Option<Vec<u8>> = None;

#[no_mangle]
pub extern "C" fn release() {
    unsafe { *std::ptr::addr_of_mut!(LAST) = None; }
}

#[no_mangle]
pub extern "C" fn unpack(bytes: *const u8, len: usize, desc: *const u32) -> *const u8 {
    if desc.is_null() || (bytes.is_null() && len > 0) {
        let e = "game.lite: no chunk to rebuild";
        unsafe { ERR_PTR = e.as_ptr() as usize; ERR_LEN = e.len(); }
        return std::ptr::null();
    }
    let b: &[u8] = if len == 0 { &[] } else { unsafe { std::slice::from_raw_parts(bytes, len) } };
    let w = unsafe { std::slice::from_raw_parts(desc, 38) };
    let d = Desc::from_words(w);
    release();
    match unpack_chunk(b, &d) {
        Ok(v) => { let p = v.as_ptr(); unsafe { *std::ptr::addr_of_mut!(LAST) = Some(v); } p }
        Err(e) => { unsafe { ERR_PTR = e.as_ptr() as usize; ERR_LEN = e.len(); } std::ptr::null() }
    }
}

#[no_mangle]
pub extern "C" fn err_ptr() -> *const u8 { unsafe { ERR_PTR as *const u8 } }
#[no_mangle]
pub extern "C" fn err_len() -> usize { unsafe { ERR_LEN } }
