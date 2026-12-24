'use strict';
const { load, strOf, MAP } = require('./model');
const { mapOf, rawBytes } = require('./heap');

const KINDS = ['Normal', 'Module', 'ModuleTLA', 'BaseCtor', 'DefaultBaseCtor', 'DefaultDerivedCtor', 'DerivedCtor', 'Getter', 'StaticGetter', 'Setter', 'StaticSetter',
  'Arrow', 'AsyncArrow', 'Async', 'AsyncMethod', 'StaticAsyncMethod', 'AsyncGenMethod', 'StaticAsyncGenMethod', 'AsyncGen', 'Gen', 'GenMethod', 'StaticGenMethod',
  'Method', 'StaticMethod', 'ClassMembersInit', 'ClassStaticInit', 'Invalid'];
const SCOPE_TYPES = ['class', 'eval', 'function', 'module', 'script', 'catch', 'block', 'with'];
const MODES = { 0: 'let', 1: 'const', 2: 'using', 3: 'using', 4: 'var' };
const smiv = (w) => w && w.w8 ? (w.lo === 0 ? w.hi : ((w.lo | 0) >> 1)) : ((w.v | 0) >> 1);

const W8_REFS = new Map([
  ...Object.entries(require('../templates/ro-v12.4-x64.json')),
  ...Object.entries({
    'root:3': { type: 'uninitialized_value' }, 'root:4': { type: 'undefined' }, 'root:5': { type: 'null' },
    'root:6': { type: 'hole' }, 'root:7': { type: 'true' }, 'root:8': { type: 'false' },
    'root:9': { type: 'string', value: '' }, 'root:171': { type: 'string', value: 'prototype' },
    'root:172': { type: 'string', value: 'name' }, 'root:175': { type: 'string', value: 'value' },
    'root:414': { type: 'string', value: '_' }, 'root:420': { type: 'string', value: 'e' },
    'root:594': { type: 'string', value: 'BigInt' }, 'root:620': { type: 'string', value: 'current' },
    'root:639': { type: 'string', value: 'done' }, 'root:652': { type: 'string', value: 'Error' },
    'root:705': { type: 'string', value: 'input' }, 'root:738': { type: 'string', value: 'message' },
    'root:767': { type: 'string', value: 'Number' }, 'root:804': { type: 'string', value: 'return' },
    'root:858': { type: 'string', value: 'total' }, 'root:1007': { type: 'string', value: 'length' },
    'root:1008': { type: 'string', value: 'next' },
    'ro:0:42800': { type: 'string', value: 'join' }, 'ro:0:54704': { type: 'string', value: 'fill' },
    'ro:0:54896': { type: 'string', value: 'push' }, 'ro:0:54992': { type: 'string', value: 'slice' },
    'ro:0:55064': { type: 'string', value: 'includes' }, 'ro:0:55512': { type: 'string', value: 'isFinite' },
    'ro:0:56192': { type: 'string', value: 'fixed' }, 'ro:0:56920': { type: 'string', value: 'toLowerCase' },
    'ro:0:61184': { type: 'string', value: 'Math' }, 'ro:0:61208': { type: 'string', value: 'abs' },
    'ro:0:61616': { type: 'string', value: 'log' }, 'ro:0:61736': { type: 'string', value: 'min' },
  }),
]);

const W8_V113_REFS = new Map(Object.entries(require('../templates/ro-v11.3-x64.json')));
const W4_REFS = new Map(Object.entries(require('../templates/ro-v12.8.json')));
const RO_MULTI = require('../templates/ro-multi.json');
const BASE_ROOTS = [
  ['root:3', { type: 'uninitialized_value' }],
  ['root:4', { type: 'undefined' }],
  ['root:5', { type: 'null' }],
  ['root:6', { type: 'hole' }],
  ['root:7', { type: 'true' }],
  ['root:8', { type: 'false' }],
  ['root:9', { type: 'string', value: '' }],
];
const BASE_ROOTS_V142 = [
  ['root:0', { type: 'undefined' }],
  ['root:1', { type: 'hole' }],
  ['root:2', { type: 'null' }],
  ['root:3', { type: 'true' }],
  ['root:4', { type: 'false' }],
  ['root:5', { type: 'string', value: '' }],
  ['root:6', { type: 'string', value: 'prototype' }],
  ['root:7', { type: 'string', value: 'name' }],
  ['root:8', { type: 'string', value: 'length' }],
  ['root:40', { type: 'uninitialized_value' }],
  ['root:941', { type: 'symbol', name: 'Symbol.asyncIterator' }],
  ['root:1027', { type: 'symbol', name: 'Symbol.iterator' }],
];
const VHASH_NAMES = {
  a8eb6c86: 'V8 10.8 (Electron 22)',
  '767eeed3': 'V8 11.4 (Electron 25)',
  '7a19447d': 'V8 11.8 (Electron 27)',
  '6ed61d9d': 'V8 12.0 (Electron 28)',
  '0b16a189': 'V8 12.2 (Electron 29)',
  b327e0e5: 'V8 12.4 (Electron 30)',
  a5e2d63c: 'V8 12.6 (Electron 31)',
  '24ba1b56': 'V8 12.8 (Electron 32)',
  '7762fcca': 'V8 13.0 (Electron 33)',
  '4bb8f07c': 'V8 13.2 (Electron 34)',
  '79dafe74': 'V8 12.4 x64 (Node.js 22)',
  '00e4c20b': 'V8 11.3 x64 (Node.js 20)',
  '8f50e237': 'V8 14.2 (Electron 39)',
};

class Program {
  constructor(buf, opts) {
    this.vhash = buf.readUInt32LE(4).toString(16).padStart(8, '0');
    this.heap = load(buf);
    this.h = this.heap;
    this.sfiMap = this.h.objs[0] ? mapOf(this.h, this.h.objs[0]) : 20;
    this.bcMap = this.h.objs[1] ? mapOf(this.h, this.h.objs[1]) : 45;
    this.scopeMap = this.sfiMap === 17 ? 79 : this.sfiMap - 1;
    this.objDescMap = this.sfiMap === 17 ? 70 : this.bcMap - 1;
    this.isPre128 = (this.h.W === 8 && (this.h.objs[0]?.size <= 8 || this.bcMap <= 44)) || (this.h.W === 4 && (this.bcMap <= 44 || (this.h.objs[1]?.words[8]?.v & 0xffff) >= 4));
    this.isV124 = this.isPre128;
    this.retCode = 0xaf;
    if (this.h.objs[1]) {
      const topB = this._extractBcBytes(this.h.objs[1]);
      if (topB && topB.length) this.retCode = topB[topB.length - 1];
    }
    this.opts = opts || {};
    this.refs = new Map();
    this._resolveRefs();
    this._scopes = new Map();
    this._sfis = new Map();
  }

  _extractBcBytes(bo) {
    if (this.h.W === 8) {
      const length = bo.words[1].hi;
      if (this.h.start === 0x18 || this.bcMap <= 43) {
        return rawBytes(bo, 6, bo.size).subarray(6, 6 + length);
      }
      return rawBytes(bo, 8, bo.size).subarray(0, length);
    }
    const lenIdx = this.bcMap <= 43 ? 1 : 2;
    const length = smiv(bo.words[lenIdx]);
    const rawStart = this.bcMap <= 43 ? 8 : (this.bcMap === 44 ? 9 : 10);
    const byteOff = this.h.start === 0x18 ? 2 : 0;
    return rawBytes(bo, rawStart, bo.size).subarray(byteOff, byteOff + length);
  }

  _resolveRefs() {
    if (this.h.W === 8) {
      this.refs = new Map(this.h.start === 0x18 || this.bcMap <= 43 ? W8_V113_REFS : W8_REFS);
      // a table calibrated for exactly this build (tools/calibrate-jsc.cjs) wins over the guesses
      for (const [k, idx] of Object.entries(RO_MULTI.tables[this.vhash] || {})) this.refs.set(k, { type: 'string', value: RO_MULTI.strs[idx] });
      for (const [k, sym] of Object.entries(RO_MULTI.runtime?.[this.vhash]?.syms || {})) if (sym === 'null' || sym === 'hole') this.refs.set(k, { type: sym });
      this._fillSingleCharacters();
      return;
    }
    const fallbackVhash = { 0xa9: 'a8eb6c86', 0xaa: '6ed61d9d', 0xab: '0b16a189', 0xae: 'b327e0e5', 0xb3: '4bb8f07c' }[this.retCode];
    const mTbl = RO_MULTI.tables[this.vhash] || (fallbackVhash && RO_MULTI.tables[fallbackVhash]);
    if (mTbl) {
      this.refs = new Map(this.sfiMap === 17 ? BASE_ROOTS_V142 : BASE_ROOTS);
      for (const [k, idx] of Object.entries(mTbl)) {
        this.refs.set(k, { type: 'string', value: RO_MULTI.strs[idx] });
      }
    } else {
      this.refs = new Map(this.sfiMap === 17 ? BASE_ROOTS_V142 : W4_REFS);
    }
  }

  /**
   * V8 lays out one shared string per Latin-1 character at a fixed stride. The tables only
   * list some of them, so place the others, provided every listed one agrees on the origin.
   */
  _fillSingleCharacters() {
    const STRIDE = 24;
    const listed = [];
    for (const [k, r] of this.refs) {
      const at = /^ro:0:(\d+)$/.exec(k);
      if (at && r.type === 'string' && r.value.length === 1 && r.value.charCodeAt(0) < 256) listed.push(at[1] - STRIDE * r.value.charCodeAt(0));
    }
    if (listed.length < 2 || listed.some((origin) => origin !== listed[0])) return;
    for (let c = 0; c < 256; c++) {
      const k = 'ro:0:' + (listed[0] + STRIDE * c);
      if (!this.refs.has(k)) this.refs.set(k, { type: 'string', value: String.fromCharCode(c) });
    }
  }

  val(w) {
    if (!w) return { kind: 'none' };
    switch (w.t) {
      case 'raw': return { kind: 'smi', value: smiv(w) };
      case 'ro': case 'root': {
        const refId = w.t === 'ro' ? `ro_${w.chunk}_${w.off}` : `root_${w.idx}`;
        const r = this.refs.get(w.t === 'ro' ? `ro:${w.chunk}:${w.off}` : `root:${w.idx}`) || { type: 'unknown' };
        if (r.type === 'string') return { kind: 'str', value: r.value };
        if (r.type === 'undefined') return { kind: 'undef' };
        if (r.type === 'null') return { kind: 'null' };
        if (r.type === 'true') return { kind: 'true' };
        if (r.type === 'false') return { kind: 'false' };
        if (r.type === 'hole') return { kind: 'hole' };
        if (r.type === 'uninitialized_value') return { kind: 'uninit' };
        if (r.type === 'symbol' && r.name) return { kind: 'sym', value: r.name };
        return { kind: 'other', type: r.type, dbg: r.dbg, ref: r.type === 'unknown' ? refId : undefined };
      }
      case 'obj': return this.objVal(this.h.objs[w.id]);
      case 'att': return { kind: 'attached', idx: w.idx };
      default: return { kind: 'other', type: w.t };
    }
  }
  objVal(o) {
    const m = mapOf(this.h, o);
    const s = strOf(this.h, o);
    if (s !== null) return { kind: 'str', value: s };
    if (m === this.sfiMap) return { kind: 'sfi', obj: o };
    if (m === this.scopeMap) return { kind: 'scope', obj: o };
    const numMap = this.sfiMap === 17 ? 20 : this.sfiMap + 5;
    const bigIntMap = this.sfiMap === 17 ? 48 : this.bcMap - 2;
    if (m === numMap) { const b = rawBytes(o, 1, this.h.W === 8 ? 2 : 3); return { kind: 'num', value: b.readDoubleLE(0) }; }
    if (m === bigIntMap) { const b = rawBytes(o, 2, o.size); // bit 0 of the field before the digits is the sign, the next 30 bits the digit count
      const field = o.words[1].w8 ? o.words[1].lo >>> 0 : o.words[1].v >>> 0;
      let n = 0n;
      for (let i = (field >>> 1 & 0x3fffffff) - 1; i >= 0; i--) n = (n << 64n) | b.readBigUInt64LE(i * 8);
      return { kind: 'bigint', value: (field & 1 ? '-' : '') + '0x' + n.toString(16).toUpperCase() + 'n' }; }
    if (m === this.objDescMap) return { kind: 'objdesc', obj: o };
    if (o.size === 3 && m >= 600 && o.words[1]?.t === 'raw' && (o.words[2]?.t === 'obj' || o.words[2]?.t === 'root')) return { kind: 'arrdesc', obj: o };
    if ((o.size === 8 && m >= 600 && o.words[1]?.t === 'raw') || (o.size === 9 && m === 12 && o.words[1]?.t === 'raw' && o.words[1].v === 14 && o.words[2]?.t === 'raw')) return { kind: 'classdesc', obj: o };
    return { kind: 'other', type: 'map' + m, obj: o };
  }
  str(w) { const v = this.val(w); return v.kind === 'str' ? v.value : null; }

  scope(o) {
    if (this._scopes.has(o.id)) return this._scopes.get(o.id);
    const f = smiv(o.words[1]);
    const type = f & 15;
    const v124 = this.isPre128;
    const info = {
      id: o.id,
      flags: f,
      type: SCOPE_TYPES[type],
      kind: KINDS[(f >> (v124 ? 17 : 16)) & 31],
      hasOuter: !!((f >> (v124 ? 22 : 21)) & 1),
      extSlot: (f >> (v124 ? 26 : 25)) & 1,
      paramCount: smiv(o.words[2]),
      // a named function expression whose own name is captured keeps it in the slot after the variables
      selfInContext: type === 2 && ((f >> 12) & 3) === 2,
      names: [], modes: [], paramIdx: [],
      start: null, end: null, fnName: null, outer: null,
    };
    const n = smiv(o.words[3]);
    let p = 4;
    if (!v124 && type !== 5 && type !== 6 && type !== 7) { info.start = smiv(o.words[p]); info.end = smiv(o.words[p + 1]); p += 2; }
    if (n > 0 && o.words[p]?.t === 'obj' && this.str(o.words[p]) === null) {
      const ht = this.h.objs[o.words[p].id];
      info.names = new Array(n).fill(null);
      if (ht && ht.words) {
        for (let k = 4; k + 1 < ht.words.length; k += 2) {
          const keyStr = this.str(ht.words[k]);
          const idxVal = smiv(ht.words[k + 1]);
          if (keyStr && idxVal != null && idxVal >= 0 && idxVal < n) info.names[idxVal] = keyStr;
        }
      }
      p += 1;
    } else {
      for (let i = 0; i < n; i++) info.names.push(this.str(o.words[p + i]));
      p += n;
    }
    for (let i = 0; i < n; i++) {
      const v = smiv(o.words[p + i]);
      info.modes.push(MODES[v & 15] || 'let');
      const pn = (v >> 6) & 0xffff;
      info.paramIdx.push(null);
    }
    p += n;
    if (v124 && type !== 5 && type !== 6 && type !== 7 && p + 1 < o.words.length && o.words[p]?.t === 'raw' && o.words[p + 1]?.t === 'raw') {
      info.start = smiv(o.words[p]); info.end = smiv(o.words[p + 1]); p += 2;
    }
    const rest = o.words.slice(p);
    for (const w of rest) {
      const v = this.val(w);
      if (v.kind === 'scope') info.outer = v.obj;
    }
    if (v124 && info.start == null && type !== 5 && type !== 6 && type !== 7) {
      const smis = rest.filter(w => w && w.t === 'raw').map(smiv);
      if (smis.length >= 2 && smis[smis.length - 2] >= 0 && smis[smis.length - 1] >= smis[smis.length - 2]) {
        info.start = smis[smis.length - 2];
        info.end = smis[smis.length - 1];
      }
    }
    if (rest.length >= 2) { const nm = this.val(rest[0]); if (nm.kind === 'str' && nm.value) info.fnName = nm.value; }
    if (!info.fnName && rest.length >= 3) { const nm = this.val(rest[2]); if (nm.kind === 'str' && nm.value) info.fnName = nm.value; }
    this._scopes.set(o.id, info);
    return info;
  }

  sfi(o) {
    if (this._sfis.has(o.id)) return this._sfis.get(o.id);
    const d = o.words[1];
    const bo = d && d.t === 'obj' ? this.h.objs[d.id] : null;
    let bc = null;
    if (bo && mapOf(this.h, bo) === this.bcMap) {
      const bytes = this._extractBcBytes(bo);
      bytes.opTable = this.retCode;
      if (this.bcMap <= 43) bytes.r0 = -6;
      if (this.h.W === 8) {
        if (this.h.start === 0x18 || this.bcMap <= 43) {
          const rawP = bo.words[5].hi & 0xffff;
          bc = {
            length: bo.words[1].hi,
            bytes,
            pool: bo.words[2].t === 'obj' ? this.h.objs[bo.words[2].id] : null,
            handlers: bo.words[3].t === 'obj' ? this.h.objs[bo.words[3].id] : null,
            srcpos: bo.words[4].t === 'obj' ? this.h.objs[bo.words[4].id] : null,
            frameSize: bo.words[5].lo,
            params: (rawP >= 8 && (rawP & 7) === 0) ? (rawP >> 3) : rawP,
          };
        } else {
          const rawP = bo.words[6].hi & 0xffff;
          bc = {
            length: bo.words[1].hi,
            bytes,
            pool: bo.words[5].t === 'obj' ? this.h.objs[bo.words[5].id] : null,
            handlers: bo.words[4].t === 'obj' ? this.h.objs[bo.words[4].id] : null,
            srcpos: bo.words[3].t === 'obj' ? this.h.objs[bo.words[3].id] : null,
            frameSize: bo.words[6].lo,
            params: (rawP >= 8 && (rawP & 7) === 0) ? (rawP >> 3) : rawP,
          };
        }
      } else if (this.bcMap <= 43) {
        const rawP = bo.words[6].v & 0xffff;
        bc = {
          length: smiv(bo.words[1]),
          bytes,
          pool: bo.words[2].t === 'obj' ? this.h.objs[bo.words[2].id] : null,
          handlers: bo.words[3].t === 'obj' ? this.h.objs[bo.words[3].id] : null,
          srcpos: bo.words[4].t === 'obj' ? this.h.objs[bo.words[4].id] : null,
          frameSize: bo.words[5].v,
          params: this.isPre128 ? (rawP >> 3) : rawP,
        };
      } else if (this.bcMap === 44) {
        const rawP = bo.words[7].v & 0xffff;
        bc = {
          length: smiv(bo.words[2]),
          bytes,
          pool: bo.words[3].t === 'obj' ? this.h.objs[bo.words[3].id] : null,
          handlers: bo.words[4].t === 'obj' ? this.h.objs[bo.words[4].id] : null,
          srcpos: bo.words[5].t === 'obj' ? this.h.objs[bo.words[5].id] : null,
          frameSize: bo.words[6].v,
          params: this.isPre128 ? (rawP >> 3) : rawP,
        };
      } else if (bo.words[4]?.t === 'obj' && mapOf(this.h, this.h.objs[bo.words[4].id]) === 12) {
        const rawP = bo.words[8].v & 0xffff;
        bc = {
          length: smiv(bo.words[2]),
          bytes,
          handlers: bo.words[3].t === 'obj' ? this.h.objs[bo.words[3].id] : null,
          pool: bo.words[4].t === 'obj' ? this.h.objs[bo.words[4].id] : null,
          srcpos: bo.words[6].t === 'obj' ? this.h.objs[bo.words[6].id] : null,
          frameSize: bo.words[7].v,
          params: this.isPre128 ? (rawP >> 3) : rawP,
        };
      } else {
        const rawP = bo.words[8].v & 0xffff;
        bc = {
          length: smiv(bo.words[2]),
          bytes,
          pool: bo.words[6].t === 'obj' ? this.h.objs[bo.words[6].id] : null,
          handlers: bo.words[5].t === 'obj' ? this.h.objs[bo.words[5].id] : null,
          srcpos: bo.words[4].t === 'obj' ? this.h.objs[bo.words[4].id] : null,
          frameSize: bo.words[7].v,
          params: this.isPre128 ? (rawP >> 3) : rawP,
        };
      }
    }
    const w2 = this.val(o.words[2]);
    const w3 = this.val(o.words[3]);
    let scope = null, name = null;
    if (w2.kind === 'scope') scope = this.scope(w2.obj);
    else if (w3.kind === 'scope') scope = this.scope(w3.obj);
    if (w2.kind === 'str') name = w2.value;
    else if (w3.kind === 'str') name = w3.value;
    const info = { id: o.id, obj: o, bc, scope, name: name || (scope && scope.fnName) || '', kind: scope ? scope.kind : 'Normal' };
    this._sfis.set(o.id, info);
    return info;
  }
  handlerTable(bc) {
    if (!bc.handlers) return [];
    const o = bc.handlers;
    if (!o.words[1] || o.words[1].t !== 'raw') return [];
    const len = smiv(o.words[1]);
    if (len <= 0) return [];
    const b = rawBytes(o, 2, o.size).subarray(0, len);
    const out = [];
    const sh = mapOf(this.h, o) <= 93 ? 3 : 4, mask = (1 << sh) - 1;
    for (let i = 0; i + 16 <= b.length; i += 16) {
      out.push({ start: b.readInt32LE(i), end: b.readInt32LE(i + 4), handler: b.readInt32LE(i + 8) >> sh, pred: b.readInt32LE(i + 8) & mask, ctxReg: b.readInt32LE(i + 12) });
    }
    return out;
  }
  srcPosTable(bc) {
    if (!bc || !bc.srcpos) return [];
    const o = bc.srcpos;
    if (!o.words[1] || o.words[1].t !== 'raw') return [];
    const len = smiv(o.words[1]);
    if (len <= 0) return [];
    const b = rawBytes(o, 2, o.size).subarray(0, len);
    let i = 0, bcOff = -1, srcPos = 0;
    const readVar = () => {
      let r = 0, s = 0;
      while (i < b.length) {
        const x = b[i++];
        r |= (x & 0x3f) << s;
        s += 6;
        if (!(x & 0x80)) return (x & 0x40) ? -r : r;
      }
      return r;
    };
    const out = [];
    while (i < b.length) {
      const d = readVar();
      const p = readVar();
      bcOff += (d >= 0 ? d : -d - 1);
      srcPos += p >> 1;
      out.push({ off: bcOff, pos: srcPos, stmt: d < 0 });
    }
    return out;
  }
  poolVal(bc, idx) {
    const w = bc.pool && bc.pool.words[2 + idx];
    return this.val(w);
  }
  topSfi() { return this.h.objs[0]; }
  detectVersion() {
    if (VHASH_NAMES[this.vhash]) return VHASH_NAMES[this.vhash];
    if (this.h.W === 8) return this.isPre128 ? 'V8 11.x-12.4 x64 (Node 20-22)' : 'V8 12.8+ x64 (Node 23+)';
    if (this.retCode === 0xa9) return 'V8 10.8 (Electron 22-24)';
    if (this.retCode === 0xaa) return this.bcMap === 42 ? 'V8 11.4 (Electron 25-26)' : this.bcMap === 43 ? 'V8 11.8 (Electron 27)' : 'V8 12.0 (Electron 28)';
    if (this.retCode === 0xab) return 'V8 12.2 (Electron 29)';
    if (this.retCode === 0xae) return 'V8 12.4 (Electron 30)';
    if (this.retCode === 0xb3) return 'V8 13.2+ (Electron 34+)';
    if (this.isPre128) return 'V8 12.6 (Electron 31)';
    return 'V8 12.8-13.0 (Electron 32-33)';
  }
}

module.exports = { Program, KINDS };
