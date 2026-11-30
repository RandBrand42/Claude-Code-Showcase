/* ATTEND - tokenizer.js : a character tokenizer and a byte-level byte-pair-encoding (BPE) trainer, encoder and decoder.
 *
 * BPE here works on UTF-8 bytes, so any string can be encoded. Training counts adjacent pairs inside pre-tokenised pieces (a word with
 * its leading space, one digit, a run of symbols, whitespace), merges the most frequent pair (ties broken by the smaller pair of ids,
 * so the result is deterministic), and repeats until the requested vocabulary size is reached.
 * Ids: [<unk> when byteFallback is off] + base bytes (sorted) + one id per merge, in merge order.
 * Pure UMD: window.Attend.tokenizer / require('./tokenizer.js').
 */
(function (g) {
  'use strict';
  const isNode = typeof module === 'object' && module.exports;
  const enc = new TextEncoder(), dec = new TextDecoder('utf-8');
  const PIECE = / ?[\p{L}\p{M}]+|\p{N}| ?[^\s\p{L}\p{M}\p{N}]+|\s+(?!\S)|\s+/gu;
  const UNK_TEXT = '�';

  function pieces(text) {
    const out = []; let last = 0; PIECE.lastIndex = 0; let m;
    while ((m = PIECE.exec(text)) !== null) {
      if (m.index > last) out.push(text.slice(last, m.index)); // cannot happen with this pattern, kept so encoding is total whatever the regex does
      out.push(m[0]); last = m.index + m[0].length; if (m[0].length === 0) PIECE.lastIndex++;
    }
    if (last < text.length) out.push(text.slice(last));
    return out;
  }

  // ------------------------------------------------------------------------------------------------ character tokenizer
  class CharTokenizer {
    constructor(chars) {
      this.kind = 'char'; this.chars = chars.slice(); this.map = new Map(); this.chars.forEach((c, i) => this.map.set(c, i + 1));
    }
    static train(text) { return new CharTokenizer(Array.from(new Set(Array.from(text))).sort()); }
    get vocabSize() { return this.chars.length + 1; }
    encode(text) { const a = Array.from(text), out = new Int32Array(a.length); for (let i = 0; i < a.length; i++) out[i] = this.map.get(a[i]) || 0; return out; }
    decode(ids) { let s = ''; for (let i = 0; i < ids.length; i++) s += ids[i] === 0 ? UNK_TEXT : (this.chars[ids[i] - 1] || UNK_TEXT); return s; }
    tokenText(id) { return id === 0 ? UNK_TEXT : (this.chars[id - 1] || UNK_TEXT); }
    toJSON() { return { kind: 'char', chars: this.chars }; }
  }

  // ------------------------------------------------------------------------------------------------ byte-pair encoding
  class BPETokenizer {
    /** base: sorted list of byte values in the alphabet; merges: list of [idA, idB]; unk: whether id 0 is <unk>. */
    constructor(base, merges, unk) {
      this.kind = 'bpe'; this.base = base.slice(); this.merges = merges.map((m) => m.slice()); this.unk = !!unk;
      const off = this.unk ? 1 : 0; this.byteToId = new Int32Array(256).fill(-1);
      this.bytes = []; if (this.unk) this.bytes.push(null);
      this.base.forEach((b, i) => { this.byteToId[b] = i + off; this.bytes.push(Uint8Array.of(b)); });
      this.rank = new Map(); this.mergedId = new Map();
      this.merges.forEach((m, k) => {
        const id = this.bytes.length, a = this.bytes[m[0]], b = this.bytes[m[1]], nb = new Uint8Array(a.length + b.length); nb.set(a); nb.set(b, a.length);
        this.bytes.push(nb); const key = m[0] * 65536 + m[1]; this.rank.set(key, k); this.mergedId.set(key, id);
      });
      this.cache = new Map();
    }
    get vocabSize() { return this.bytes.length; }
    /**
     * Learn merges from text until the vocabulary reaches vocabSize (or no pair occurs at least twice).
     * opts.byteFallback (default true): include all 256 bytes so every string round-trips; false keeps only bytes seen in the text
     * (smaller embedding table) and maps unseen bytes to <unk>.
     */
    static train(text, vocabSize, opts) {
      opts = opts || {}; const byteFallback = opts.byteFallback !== false, maxChars = opts.maxChars || 400000;
      const sample = text.length > maxChars ? text.slice(0, maxChars) : text;
      const counts = new Map(); for (const p of pieces(sample)) counts.set(p, (counts.get(p) || 0) + 1);
      const seen = new Uint8Array(256); const words = [];
      for (const [p, c] of counts) { const b = enc.encode(p); for (let i = 0; i < b.length; i++) seen[b[i]] = 1; words.push({ ids: b, count: c }); }
      const base = []; for (let b = 0; b < 256; b++) if (byteFallback || seen[b]) base.push(b);
      const off = byteFallback ? 0 : 1, byteToId = new Int32Array(256).fill(-1); base.forEach((b, i) => { byteToId[b] = i + off; });
      const W = words.map((w) => ({ ids: Array.from(w.ids, (b) => byteToId[b]), count: w.count }));
      const merges = []; let next = base.length + off;
      while (next < vocabSize) {
        const pc = new Map();
        for (const w of W) { const s = w.ids; for (let i = 0; i + 1 < s.length; i++) { const k = s[i] * 65536 + s[i + 1]; pc.set(k, (pc.get(k) || 0) + w.count); } }
        let best = -1, bc = 1; for (const [k, c] of pc) if (c > bc || (c === bc && best >= 0 && k < best)) { best = k; bc = c; }
        if (best < 0) break;
        const a = Math.floor(best / 65536), b = best % 65536; merges.push([a, b]);
        for (const w of W) {
          const s = w.ids; let hit = false; for (let i = 0; i + 1 < s.length; i++) if (s[i] === a && s[i + 1] === b) { hit = true; break; }
          if (!hit) continue;
          const o = []; for (let i = 0; i < s.length; i++) { if (i + 1 < s.length && s[i] === a && s[i + 1] === b) { o.push(next); i++; } else o.push(s[i]); }
          w.ids = o;
        }
        next++;
      }
      return new BPETokenizer(base, merges, !byteFallback);
    }
    _piece(p) {
      const hit = this.cache.get(p); if (hit) return hit;
      const raw = enc.encode(p); let s = new Array(raw.length);
      for (let i = 0; i < raw.length; i++) s[i] = this.byteToId[raw[i]] >= 0 ? this.byteToId[raw[i]] : 0;
      while (s.length > 1) {
        let br = Infinity, bk = -1;
        for (let i = 0; i + 1 < s.length; i++) { const k = s[i] * 65536 + s[i + 1], r = this.rank.get(k); if (r !== undefined && r < br) { br = r; bk = k; } }
        if (bk < 0) break;
        const a = Math.floor(bk / 65536), b = bk % 65536, id = this.mergedId.get(bk), o = [];
        for (let i = 0; i < s.length; i++) { if (i + 1 < s.length && s[i] === a && s[i + 1] === b) { o.push(id); i++; } else o.push(s[i]); }
        s = o;
      }
      if (this.cache.size > 50000) this.cache.clear();
      this.cache.set(p, s); return s;
    }
    encode(text) { const out = []; for (const p of pieces(text)) { const ids = this._piece(p); for (let i = 0; i < ids.length; i++) out.push(ids[i]); } return Int32Array.from(out); }
    decode(ids) {
      let n = 0; const parts = [];
      for (let i = 0; i < ids.length; i++) { const b = this.bytes[ids[i]] || (ids[i] === 0 && this.unk ? enc.encode(UNK_TEXT) : enc.encode(UNK_TEXT)); parts.push(b); n += b.length; }
      const all = new Uint8Array(n); let o = 0; for (const b of parts) { all.set(b, o); o += b.length; }
      return dec.decode(all);
    }
    tokenText(id) { const b = this.bytes[id]; return b ? dec.decode(b) : UNK_TEXT; }
    toJSON() { return { kind: 'bpe', base: this.base, merges: this.merges, unk: this.unk }; }
  }

  function fromJSON(o) { return o.kind === 'char' ? new CharTokenizer(o.chars) : new BPETokenizer(o.base, o.merges, o.unk); }
  /** kind: 'char' | 'bpe'. For bpe, vocabSize is the target size. */
  function train(text, opts) {
    opts = opts || {};
    return opts.kind === 'bpe' ? BPETokenizer.train(text, opts.vocabSize || 256, { byteFallback: opts.byteFallback !== false }) : CharTokenizer.train(text);
  }

  const api = { CharTokenizer, BPETokenizer, train, fromJSON, pieces };
  if (isNode) module.exports = api; else { g.Attend = g.Attend || {}; g.Attend.tokenizer = api; }
})(typeof self !== 'undefined' ? self : this);
