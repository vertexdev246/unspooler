'use strict';
// Static V8 bytecode -> JavaScript. Every instruction is lowered to the statement
// with the same effect (no matching of source-level patterns), then the block graph
// is cleaned up (dataflow.js) and structured (structure.js). Anything without a
// faithful translation becomes a call that throws, so it can never pass silently.
const { disasm } = require('./disasm');
const { rawBytes } = require('./heap');
const { ID, RESERVED, node, X, atom, lit, reg, quote, print, wrap, value, propName, member, apply } = require('./expr');
const { optimise, uses } = require('./dataflow');
const { structure } = require('./structure');
const HELPERS = require('./helpers');
const RUNTIME = require('../templates/ro-multi.json').runtime || {};

const BIN = { Add: ['+', 12], Sub: ['-', 12], Mul: ['*', 13], Div: ['/', 13], Mod: ['%', 13], Exp: ['**', 14], BitwiseOr: ['|', 6], BitwiseXor: ['^', 7], BitwiseAnd: ['&', 8], ShiftLeft: ['<<', 11], ShiftRight: ['>>', 11], ShiftRightLogical: ['>>>', 11] };
const TEST = { TestEqual: ['==', 9], TestEqualStrict: ['===', 9], TestReferenceEqual: ['===', 9], TestLessThan: ['<', 10], TestGreaterThan: ['>', 10], TestLessThanOrEqual: ['<=', 10], TestGreaterThanOrEqual: ['>=', 10], TestInstanceOf: ['instanceof', 10], TestIn: ['in', 10] };
const TYPEOF = ['number', 'string', 'symbol', 'boolean', 'bigint', 'undefined', 'function', 'object'];
const RX = [['d', 128], ['g', 1], ['i', 2], ['m', 4], ['s', 32], ['u', 16], ['v', 256], ['y', 8]];
const WRAPPER = ['exports', 'require', 'module', '__filename', '__dirname'];

const binary = ([op, p], l, r) => {
  const n = op === '**' ? X(2, p, 16, 14)`${l} ** ${r}` : X(2, p, p, p + 1)`${l} ${op} ${r}`;
  if (op === '===') n.op = '===';
  return n;
};
const unary = (op, a) => X(2, 15, 15)`${op}${a}`;
const helperCall = (name, args) => apply(2, 19, atom(name), 19, '(', args, false);

const isStar = (n) => n === 'Star' || /^Star\d+$/.test(n);
const isCondJump = (n) => /^JumpIf/.test(n);

/** State shared by all functions of one file. */
class Unit {
  constructor(prog) {
    this.prog = prog;
    this.table = RUNTIME[prog.vhash] || (prog.retCode === 0xae ? Object.values(RUNTIME)[0] : null) || { runtime: {}, intrinsic: {}, js: {}, syms: {} };
    this.helpers = new Set();
    this.prelude = [];
    this.taken = new Set(RESERVED);
    this.checked = new Set();
    this.sites = 0;
    this.scanNames();
  }
  /** Global names must not be shadowed; names whose temporal dead zone is checked keep it. */
  scanNames() {
    const { prog } = this;
    for (const o of prog.h.objs) {
      if (o.words[0]?.idx !== prog.sfiMap) continue;
      const bc = prog.sfi(o).bc;
      if (!bc) continue;
      for (const ins of disasm(bc.bytes)) {
        const global = /^(LdaGlobal|StaGlobal)/.test(ins.name);
        if (!global && ins.name !== 'ThrowReferenceErrorIfHole') continue;
        const v = prog.poolVal(bc, ins.ops[0]);
        if (v.kind === 'str') (global ? this.taken : this.checked).add(v.value);
      }
    }
    for (const n of WRAPPER) this.taken.add(n);
  }
  unique(base) {
    let name = String(base).replace(/^[.#]+/, '').replace(/[^\w$]/g, '_') || 'v';
    if (/^\d/.test(name) || /^([ra]\d+|acc|ctx\d+)$/.test(name) || name.startsWith('$')) name = '_' + name;
    let out = name;
    for (let i = 2; this.taken.has(out); i++) out = name + '_' + i;
    this.taken.add(out);
    return out;
  }
  use(name) {
    if (HELPERS[name]) {
      for (const dep of HELPERS[name].slice(1)) this.use(dep);
      this.helpers.add(name);
    }
    return atom(name);
  }
  call(name, args) { this.use(name); return helperCall(name, args); }
  unsupported(what) { return this.call('$unsupported', [lit(what)]); }
  header() {
    const out = [];
    for (const name of Object.keys(HELPERS)) if (this.helpers.has(name)) out.push(HELPERS[name][0]);
    if (this.helpers.has('$fields')) out.push('const $fields = Symbol("class_fields");');
    return out.concat(this.prelude);
  }
}

class FnDec {
  constructor(prog, sfi, chain, cfg) {
    this.sfi = sfi;
    this.cfg = cfg;
    this.chain0 = chain || [];
    this.unit = cfg.unit;
    this.prog = prog;
  }

  /** Entry point used by jsc.mjs: the whole file as one list of statements. */
  run() {
    const unit = (this.unit = new Unit(this.prog));
    const top = this.prog.sfi(this.prog.h.objs[0]);
    // a wrapped module takes exports, require, module, __filename, __dirname; a plain script is the top function
    const moduleWrapper = this.cfg.moduleWrapper && this.sfi !== top && this.sfi.bc?.params === 6;
    const target = moduleWrapper ? this.sfi : top;
    this.sfi = target;
    const fn = this.translate({ moduleWrapper, root: true, parentStrict: false });
    const lines = [];
    if (!RUNTIME[this.prog.vhash]) lines.push('// NOTE: no verified tables for this V8 build. Only x64 Node 22 output is tested; check names and behaviour.');
    if (fn.directive) lines.push('"use strict";');
    lines.push(...unit.header(), ...fn.body);
    return { body: lines.map((code) => ({ t: 'src', code })) };
  }

  translate(opts) {
    const { sfi, prog, unit } = this;
    const bc = sfi.bc;
    const kind = sfi.kind;
    const f = (this.f = {
      opts,
      generator: /Gen/.test(kind), async: /Async/.test(kind), arrow: /Arrow/.test(kind),
      strict: !!((sfi.scope?.flags >> 5) & 1) || /Ctor|Class/.test(kind) || opts.parentStrict,
      decls: [], captured: new Set(), own: new Set(), self: null, usesSelf: false, rest: false, suspendVar: false, started: false,
    });
    const n = Math.max(0, bc.params - 1);
    f.params = opts.moduleWrapper && n === 5 ? WRAPPER : Array.from({ length: n }, (_, i) => 'a' + i);
    f.self = opts.self || null;
    f.script = !!opts.root && !opts.moduleWrapper;
    let chain0 = this.chain0;
    if (f.script && sfi.scope) {
      // top-level let/const/class live in the script's own context
      const names = sfi.scope.names.map((x) => x ?? '');
      const c = { names, extSlot: sfi.scope.extSlot, obj: null, priv: [], vars: names.map((x) => (ID.test(x) && !RESERVED.has(x) ? x : unit.unique(x))) };
      f.decls.push(...c.vars);
      chain0 = [c];
    }

    this.insns = disasm(bc.bytes);
    this.at = new Map(this.insns.map((x, i) => [x.off, i]));
    // a function that reads itself by name must not have a variable hiding that name
    if (f.self && this.insns.some((x) => /^(Ldar|Mov)$/.test(x.name) && x.ops[0] === -2)) unit.taken.add(f.self);
    const handlers = this.userHandlers(prog.handlerTable(bc));
    this.handlerRanges = handlers;
    const blocks = this.makeBlocks(handlers);
    f.mappedArguments = this.insns.some((x) => x.name === 'CreateMappedArguments');
    this.chain0 = chain0;
    this.lower(blocks);

    const regions = handlers.filter((h) => blocks.byOff.get(h.start)?.state).map((h) => ({ start: h.start, end: h.end, handler: h.block }));
    const entry = blocks.byOff.get(0);
    let live = this.reachable(entry, regions, blocks.all);
    optimise(live.blocks);
    for (const b of live.blocks) {
      const t = b.term;
      if (t.type === 'if' && 'lit' in t.e) b.term = { type: 'goto', succ: [t.succ[t.e.lit ? 0 : 1]] };
      else if (t.type === 'switch' && 'lit' in t.e) {
        const i = t.keys.indexOf(t.e.lit);
        b.term = { type: 'goto', succ: [t.succ[i < 0 ? t.succ.length - 1 : i]] };
      }
    }
    live = this.reachable(entry, regions, live.blocks);
    optimise(live.blocks);
    const code = structure(live.blocks, entry, live.regions, '');
    return this.finish(live.blocks, code);
  }

  /** Blocks and try regions reachable from the entry, in bytecode order. */
  reachable(entry, regions, all) {
    const seen = new Set([entry]);
    const used = new Set();
    const work = [entry];
    while (work.length) {
      const b = work.pop();
      const next = [...b.term.succ];
      for (const r of regions) if (b.off >= r.start && b.off < r.end) { used.add(r); next.push(r.handler); }
      for (const s of next) if (!seen.has(s)) { seen.add(s); work.push(s); }
    }
    const blocks = all.filter((b) => seen.has(b));
    const kept = [...used];
    for (const b of blocks) b.handlers = kept.filter((r) => b.off >= r.start && b.off < r.end).map((r) => r.handler);
    // a region starts at its first reachable instruction
    for (const r of kept) if (!blocks.some((b) => b.off === r.start)) throw new Error('try region without an entry @' + r.start);
    return { blocks, regions: kept };
  }

  finish(blocks, code) {
    const f = this.f;
    const used = new Set();
    for (const b of blocks) {
      for (const s of b.stmts) { if (s.d !== null) used.add(s.d); if (s.e) for (const v of uses(s.e, [])) used.add(v); }
      if (b.term.e) for (const v of uses(b.term.e, [])) used.add(v);
    }
    const head = [];
    if (f.decls.length) head.push('let ' + f.decls.join(', ') + ';');
    const locals = [...used].filter((v) => v === 'acc' || /^r\d+$/.test(v));
    locals.sort((a, b) => (a === 'acc' ? -1 : b === 'acc' ? 1 : a.slice(1) - b.slice(1)));
    if (locals.length) head.push('let ' + locals.join(', ') + ';');
    const nt = this.newTargetRegister();
    if (nt && !f.generator && !f.async && !f.arrow && used.has(nt)) head.push(nt + ' = new.target;');
    if (f.suspendVar) head.push('let $s;');
    const directive = f.strict && !f.opts.parentStrict && !/Ctor|Class/.test(this.sfi.kind);
    return { body: head.concat(code), params: f.params, length: this.functionLength(), directive, rest: f.rest, captured: f.captured, usesSelf: f.usesSelf };
  }

  /** Function.prototype.length, which stops at the first parameter with a default. */
  functionLength() {
    const w = this.sfi.obj.words[5];
    const v = w?.t === 'raw' ? (w.w8 ? w.lo : w.v) >>> 0 : null;
    return v !== null && v >>> 16 === this.sfi.bc.params ? v & 0xffff : null;
  }

  newTargetRegister() {
    const h = this.prog.h;
    const d = this.sfi.obj.words[1];
    const bo = h.objs[d.id];
    const w = h.W === 8 ? bo.words[7] : bo.words[9];
    const op = w?.t === 'raw' ? (h.W === 8 ? w.lo | 0 : w.v | 0) : 0;
    return op <= -7 && op > -10000 ? 'r' + (-7 - op) : null;
  }

  poolv(i) { return this.prog.poolVal(this.sfi.bc, i); }
  target(ins) {
    const b = ins.off + (ins.scale > 1 ? 1 : 0);
    if (ins.name === 'JumpLoop') return b - ins.ops[0];
    if (/Constant$/.test(ins.name)) {
      const v = this.poolv(ins.ops[0]);
      if (v.kind !== 'smi') throw new Error('bad jump constant @' + ins.off);
      return b + v.value;
    }
    return b + ins.ops[0];
  }
  intrinsic(ins) { return ins?.name === 'InvokeIntrinsic' ? this.unit.table.intrinsic[ins.ops[0]] : undefined; }
  runtimeName(ins) { return this.unit.table.runtime[ins.ops[0]]; }

  /** Drop the handlers V8 adds itself to turn a throw into a rejected promise / closed generator. */
  userHandlers(table) {
    if (!/Async|Gen/.test(this.sfi.kind)) return table;
    return table.filter((h) => {
      const i = this.at.get(h.handler);
      return !this.insns.slice(i, i + 12).some((x) => /^(AsyncFunctionReject|AsyncGeneratorReject|GeneratorClose)$/.test(this.intrinsic(x) || ''));
    });
  }

  makeBlocks(handlers) {
    const leaders = new Set([0]);
    const switchTargets = (ins) => {
      const [start, size, base] = ins.ops;
      const out = [];
      for (let k = 0; k < size; k++) {
        const v = this.poolv(start + k);
        if (v.kind === 'smi') out.push({ key: base + k, off: ins.off + (ins.scale > 1 ? 1 : 0) + v.value });
      }
      return out;
    };
    for (const ins of this.insns) {
      const next = ins.off + ins.len;
      if (/^Jump/.test(ins.name)) { leaders.add(this.target(ins)); leaders.add(next); }
      else if (ins.name === 'SwitchOnSmiNoFeedback') { for (const t of switchTargets(ins)) leaders.add(t.off); leaders.add(next); }
      else if (/^(Return|Throw|ReThrow|Abort)$/.test(ins.name)) leaders.add(next);
    }
    for (const h of handlers) { leaders.add(h.start); leaders.add(h.end); leaders.add(h.handler); }
    const offs = [...leaders].filter((o) => this.at.has(o)).sort((a, b) => a - b);
    const all = offs.map((off, i) => ({ off, end: offs[i + 1] ?? Infinity, stmts: [], term: null, state: null, handlers: [] }));
    const byOff = new Map(all.map((b) => [b.off, b]));
    // each handler gets a small block of its own that receives the thrown value
    for (const h of handlers) {
      const to = byOff.get(h.handler);
      h.block = { off: h.handler + 0.5, stmts: [{ d: 'acc', e: atom('$e') }], term: { type: 'goto', succ: [to] }, handlers: [] };
      all.push(h.block);
    }
    all.sort((a, b) => a.off - b.off);
    this.switchTargets = switchTargets;
    return { all, byOff };
  }

  /** Is the block at `off` part of a cycle (so that code in it may run more than once)? */
  inLoop(off) {
    return this.loops.some(([from, to]) => off >= from && off <= to);
  }

  lower(blocks) {
    this.loops = this.insns.filter((x) => x.name === 'JumpLoop').map((x) => [this.target(x), x.off]);
    this.byOff = blocks.byOff;
    const entry = blocks.byOff.get(0);
    entry.state = { chain: this.chain0, acc: null, regs: new Map() };
    const work = [entry];
    const flow = (b, state) => {
      if (b.state) return;
      b.state = { chain: state.chain, acc: state.acc, regs: new Map(state.regs) };
      work.push(b);
    };
    while (work.length) {
      // lowest offset first: a context is created before any closure reads from it
      work.sort((a, b) => b.off - a.off);
      const b = work.pop();
      const st = { chain: b.state.chain, acc: b.state.acc, regs: new Map(b.state.regs) };
      for (const h of this.handlerRanges) if (h.start === b.off) flow(this.byOff.get(h.handler), { chain: st.chain, acc: null, regs: st.regs });
      this.lowerBlock(b, st);
      for (const s of b.term.succ) flow(s, st);
    }
  }

  lowerBlock(b, st) {
    const stmts = b.stmts;
    let i = this.at.get(b.off);
    const block = (off) => {
      const t = this.byOff.get(off);
      if (!t) throw new Error('jump to unknown offset ' + off);
      return t;
    };
    const end = (type, e, succ, extra) => { b.term = { type, e, succ, ...extra }; };
    while (i < this.insns.length && this.insns[i].off < b.end) {
      const ins = this.insns[i];
      const next = () => block(ins.off + ins.len);
      if (/^Jump/.test(ins.name)) {
        if (!isCondJump(ins.name)) return end('goto', null, [block(this.target(ins))]);
        const [cond, negate] = this.condition(ins, st);
        const t = block(this.target(ins)), f = next();
        return end('if', cond, negate ? [f, t] : [t, f]);
      }
      if (ins.name === 'SwitchOnSmiNoFeedback') {
        const targets = this.switchTargets(ins);
        return end('switch', reg('acc'), targets.map((t) => block(t.off)).concat([next()]), { keys: targets.map((t) => t.key) });
      }
      if (ins.name === 'Return') {
        if (!this.f.script) return end('return', reg('acc'), []);
        // a script's last value is its completion value, not a `return`
        stmts.push({ d: null, e: reg('acc') });
        return end('return', lit(undefined), []);
      }
      if (ins.name === 'Throw' || ins.name === 'ReThrow') return end('throw', reg('acc'), []);
      if (ins.name === 'Abort') return end('throw', this.unit.unsupported('Abort'), []);
      const thrown = this.lowerIns(ins, i, st, stmts);
      if (thrown) return end('throw', thrown, []);
      i++;
    }
    const after = this.byOff.get(b.end);
    if (after) return end('goto', null, [after]);
    return end('throw', this.unit.unsupported('fell off the end'), []);
  }

  condition(ins, st) {
    const name = ins.name.replace(/Constant$/, '').replace('ToBoolean', '');
    const a = reg('acc');
    switch (name) {
      case 'JumpIfTrue': return [a, false];
      case 'JumpIfFalse': return [a, true];
      case 'JumpIfNull': return [X(2, 9, 9, 10)`${a} === null`, false];
      case 'JumpIfNotNull': return [X(2, 9, 9, 10)`${a} === null`, true];
      case 'JumpIfUndefined': return [X(2, 9, 9, 10)`${a} === undefined`, false];
      case 'JumpIfNotUndefined': return [X(2, 9, 9, 10)`${a} === undefined`, true];
      case 'JumpIfUndefinedOrNull': return [X(2, 9, 9, 10)`${a} == null`, false];
      case 'JumpIfJSReceiver': return [this.unit.call('$isObject', [a]), false];
      case 'JumpIfForInDone': return [binary(['===', 9], this.r(st, ins.ops[1]), this.r(st, ins.ops[2])), false];
      default: return [this.unit.unsupported(ins.name), false];
    }
  }

  // ---- operands
  local(op) {
    if (op <= -7) return 'r' + (-7 - op);
    if (op >= 3) return this.f.params[op - 3] || 'a' + (op - 3);
    return null;
  }
  r(st, op) {
    const name = this.local(op);
    if (name !== null) return reg(name);
    if (op === 2) return atom('this', 1);
    if (op === -2) {
      // generators copy the closure around for V8 internals only; fail just if really read
      if (!this.f.self) return this.lazyUnsupported('function self reference');
      this.f.usesSelf = true;
      return atom(this.f.self);
    }
    if (op === -1) return lit(undefined);
    return this.unit.unsupported('register ' + op);
  }
  lazyUnsupported(what) {
    const n = atom('$unsupported(' + quote(what) + ')', 0, 19);
    n.print = () => { this.unit.use('$unsupported'); return n.parts[0]; };
    return n;
  }
  regList(st, start, count) { return Array.from({ length: count }, (_, j) => this.r(st, start - j)); }
  info(st, op) { return op === -1 ? { ctx: st.chain } : st.regs.get(op); }

  /** Name a context slot. */
  slot(chain, depth, index) {
    const c = chain?.[depth];
    const i = c ? index - 2 - c.extSlot : -1;
    if (!c || i < 0 || i >= c.vars.length) return null;
    if (c.obj && !this.f.own.has(c.obj)) this.f.captured.add(c.obj);
    return { c, i, text: c.vars[i], source: c.names[i], priv: c.priv[i] };
  }

  makeContext(sv, off) {
    if (sv.kind !== 'scope') return null;
    const sc = this.prog.scope(sv.obj);
    const unit = this.unit;
    const obj = this.inLoop(off) ? 'ctx' + ++unit.sites : null;
    const names = sc.names.map((x) => x ?? '');
    if (sc.selfInContext) names.push(this.sfi.name);
    const c = { names, extSlot: sc.extSlot, obj, vars: [], priv: [] };
    c.vars = c.names.map((n) => { const u = unit.unique(n); return obj ? obj + '.' + u : u; });
    if (obj) { this.f.decls.push(obj); this.f.own.add(obj); }
    else this.f.decls.push(...c.vars);
    return c;
  }

  constant(v, st) {
    switch (v.kind) {
      case 'smi': case 'num': case 'str': return lit(v.value);
      case 'bigint': return atom(v.value, 0, v.value.startsWith('-') ? 15 : 20);
      case 'sym': return atom(v.value);
      case 'undef': return lit(undefined);
      case 'null': return lit(null);
      case 'true': return lit(true);
      case 'false': return lit(false);
      case 'hole': case 'uninit': return this.unit.use('$hole');
      case 'sfi': return this.closure(v.obj, st);
      case 'objdesc': return this.objectBoilerplate(v.obj);
      case 'arrdesc': return this.arrayBoilerplate(v.obj);
      case 'classdesc': return { ...atom('undefined'), classdesc: v.obj };
      default: {
        const sym = v.ref && this.unit.table.syms[v.ref.replace('_', ':')];
        if (sym === 'class_fields') { this.unit.helpers.add('$fields'); return atom('$fields'); }
        if (sym === 'empty_object') return this.objectNode([]);
        if (sym) return atom(sym, 1, 19);
        return this.unit.unsupported('constant ' + (v.ref || v.type || v.kind));
      }
    }
  }
  objectBoilerplate(o) {
    const flags = this.num(o.words[3]);
    const items = [];
    if (flags & 16) items.push({ key: '__proto__', raw: true, val: lit(null) });
    for (let i = 4; i + 1 < o.words.length; i += 2) {
      const k = this.prog.val(o.words[i]);
      const v = this.prog.val(o.words[i + 1]);
      const key = k.kind === 'str' || k.kind === 'smi' || k.kind === 'num' ? String(k.value) : null;
      if (key === null) return this.unit.unsupported('object literal key');
      items.push({ key, val: v.kind === 'uninit' || v.kind === 'hole' ? lit(undefined) : this.constant(v, null), pending: true });
    }
    return this.objectNode(items);
  }
  num(w) { return w?.t === 'raw' ? (w.w8 ? (w.lo === 0 ? w.hi : w.lo >> 1) : (w.v | 0) >> 1) : 0; }
  arrayBoilerplate(o) {
    const fa = o.words[2]?.t === 'obj' ? this.prog.h.objs[o.words[2].id] : null;
    const items = [];
    if (fa) {
      const len = this.num(fa.words[1]);
      if (this.num(o.words[1]) >= 4) {
        const bytes = rawBytes(fa, 2, fa.size);
        for (let i = 0; i < len; i++) {
          const hole = bytes.readUInt32LE(i * 8) === 0xfff7ffff && bytes.readUInt32LE(i * 8 + 4) === 0xfff7ffff;
          items.push(hole ? null : lit(bytes.readDoubleLE(i * 8)));
        }
      } else {
        for (let i = 0; i < len; i++) {
          const v = this.prog.val(fa.words[2 + i]);
          items.push(v.kind === 'hole' ? null : v.kind === 'uninit' ? lit(0) : this.constant(v, null));
        }
      }
    }
    return this.arrayNode(items);
  }

  objectNode(items) {
    const parts = [''], kids = [], mins = [];
    const self = this;
    const add = (text) => { parts[parts.length - 1] += text; };
    const kid = (k, min) => { kids.push(k); mins.push(min); parts.push(''); };
    items.forEach((it) => {
      add(kids.length || parts[0] ? ', ' : '');
      if (it.spread) { add('...'); kid(it.val, 2); return; }
      if (it.computed) { add('['); kid(it.key, 2); add(']: '); kid(it.val, 2); return; }
      if (it.raw) { add(it.key + ': '); kid(it.val, 2); return; }
      if (it.method) { add(it.method); return; }
      const name = propName(it.key);
      const v = it.val;
      if (v.method && v.methodName === it.key) { add(v.method(name)); return; }
      add(name + ': ');
      kid(v.fnName === undefined ? v : { ...v, p: 20, print: () => value(v, it.key) }, 2);
    });
    parts[0] = '{ ' + parts[0];
    parts[parts.length - 1] += ' }';
    if (!items.length) return { ...node(0, 20, ['{}']), literal: { items, object: true } };
    const n = node(0, 20, parts, kids, mins);
    n.literal = { items, object: true, make: (next) => self.objectNode(next) };
    return n;
  }
  arrayNode(items) {
    const parts = ['['], kids = [], mins = [];
    items.forEach((v, i) => {
      if (i) parts[parts.length - 1] += ', ';
      if (!v) return;
      if (v.spread) parts[parts.length - 1] += '...';
      kids.push(v); mins.push(2); parts.push('');
    });
    parts[parts.length - 1] += items.length && !items[items.length - 1] ? ',]' : ']';
    const n = node(0, 20, parts, kids, mins);
    n.literal = { items };
    return n;
  }
  /** Store statements that fill a literal, written so dataflow can fold them into it. */
  filler(text, merge) { text.fill = merge; return text; }
  define(obj, key, val, named) {
    const keyNode = typeof key === 'string' ? lit(key) : key;
    const call = this.unit.call(named ? '$defNamed' : '$def', [obj, keyNode, val]);
    return this.filler(call, (cur, rest) => {
      const { items, object } = cur.literal;
      if (!object) return null;
      const v = rest[rest.length - 1];
      const next = items.slice();
      if (typeof key === 'string') {
        const at = next.findIndex((it) => it.key === key && !it.computed && !it.spread);
        const item = { key, val: v };
        if (at < 0) next.push(key === '__proto__' ? { computed: true, key: lit(key), val: v } : item);
        else if (next.slice(at + 1).every((it) => !it.val || 'lit' in it.val)) next[at] = item;
        else return null;
      } else next.push({ computed: true, key: rest[0], val: v });
      return this.objectNode(next);
    });
  }

  closure(sfiObj, st) {
    const child = this.prog.sfi(sfiObj);
    if (!child.bc) return this.unit.unsupported('lazily compiled function ' + child.name);
    if (/Ctor/.test(child.kind)) return this.lazyUnsupported('class outside DefineClass');
    return this.functionNode(child, st.chain, {});
  }

  compileChild(child, chain, opts) {
    const d = new FnDec(this.prog, child, chain, { unit: this.unit });
    const info = d.translate({ parentStrict: this.f.strict, ...opts });
    info.sfi = child;
    for (const c of info.captured) if (!this.f.own.has(c)) this.f.captured.add(c);
    return info;
  }

  signature(info, arrow) {
    const list = info.params.map((p, i) => (info.length !== null && i === info.length ? p + ' = undefined' : p));
    let body = info.body;
    if (info.rest) {
      if (arrow) list.push('...$rest');
      else body = [`const $rest = Array.prototype.slice.call(arguments, ${list.length});`, ...body];
    }
    if (info.directive) body = ['"use strict";', ...body];
    return { params: list.join(', '), body };
  }
  braces(body) { return body.length ? '{\n' + body.map((l) => '  ' + l).join('\n') + '\n}' : '{}'; }
  /** Give each instance of a per-iteration scope to the closure that captured it. */
  capture(text, captured) {
    const own = [...captured];
    return own.length ? `((${own.join(', ')}) => ${text})(${own.join(', ')})` : null;
  }

  functionNode(child, chain) {
    const kind = child.kind;
    // a named function can reach itself by that name
    const self = !/Arrow|Method|Getter|Setter|Class/.test(kind) && ID.test(child.name) && !RESERVED.has(child.name) ? child.name : null;
    const info = this.compileChild(child, chain, { self });
    const arrow = /Arrow/.test(kind);
    const asyn = /Async/.test(kind), gen = /Gen/.test(kind);
    const { params, body } = this.signature(info, arrow);
    const name = child.name;
        let bare, method = null;
    if (/Method|Getter|Setter|Class/.test(kind)) {
      const pre = (asyn ? 'async ' : '') + (gen ? '*' : '');
      const accessor = /Getter/.test(kind) ? 'get ' : /Setter/.test(kind) ? 'set ' : '';
      const head = (key) => `${accessor}${pre}${key}(${params}) ${this.braces(body)}`;
      // an accessor with a computed name has none yet; $accessor names it
      const key = propName(name || (accessor ? '' : 'm'));
      if (accessor) bare = `Object.getOwnPropertyDescriptor({ ${head(key)} }, ${quote(name)}).${accessor.trim()}`;
      else bare = `({ ${head(key)} })[${quote(name || 'm')}]`;
      if (!info.captured.size && !accessor) method = head;
      const n = atom(this.capture(bare, info.captured) || bare, 0, 19);
      n.methodName = name;
      n.method = method;
      n.accessor = accessor && !info.captured.size ? head : null;
      return n;
    }
    if (arrow) {
      const only = body.length === 1 && /^return (.*);$/s.exec(body[0]);
      const tail = only && !only[1].startsWith('{') ? only[1] : this.braces(body);
      bare = `${asyn ? 'async ' : ''}(${params}) => ${tail}`;
    } else bare = `${asyn ? 'async ' : ''}function${gen ? '*' : ''} (${params}) ${this.braces(body)}`;
    if (info.usesSelf) bare = bare.replace(/function(\*?) /, `function$1 ${name}`);
    const captured = this.capture(bare, info.captured);
    if (captured) bare = captured;
    const n = atom(bare, info.captured.size ? 1 : 0, captured ? 19 : 2);
    n.fnName = name;
    if (name) {
      const refersToItself = new RegExp(`(?<![\\w$.])${name.replace(/[^\w$]/g, '.')}(?![\\w$])`).test(body.join('\n'));
      n.bare = bare;
      let named;
      if (info.usesSelf && !captured) named = bare;
      else if (!arrow && !captured && ID.test(name) && !RESERVED.has(name) && !refersToItself) named = bare.replace(/function(\*?) /, `function$1 ${name}`);
      else named = `({ ${propName(name)}: ${bare} })[${quote(name)}]`;
      n.p = named.startsWith('(') ? 19 : 2;
      n.print = () => named;
      n.parts = [bare];
    }
    return n;
  }

  buildClass(args, st, argOps) {
    const desc = args[0].classdesc;
    const closureAt = (i) => this.info(st, argOps[i])?.closure;
    const ctorInfo = closureAt(1);
    if (!ctorInfo) return this.unit.unsupported('class constructor');
    const members = this.classMembers(desc, args.length, (i) => !!closureAt(i));
    if (!members) return this.unit.unsupported('class layout');

    const sfi = ctorInfo.sfi;
    const name = ID.test(sfi.name) && !RESERVED.has(sfi.name) ? sfi.name : '';
    const self = name || '$self';
    const captured = new Set();
    const ctor = this.compileChild(sfi, ctorInfo.chain, { self });
    for (const c of ctor.captured) captured.add(c);
    const sup = this.info(st, argOps[2])?.hole ? null : args[2];
    const parts = [''], kids = [], mins = [];
    const add = (t) => { parts[parts.length - 1] += t; };
    const kid = (k) => { kids.push(k); mins.push(19); parts.push(''); };
    add('class' + (name ? ' ' + name : ''));
    if (sup) { add(' extends '); kid(sup); }
    add(' {');
    const indent = (t) => t.split('\n').join('\n  ');
    if (ctor.body.length && ctor.body[ctor.body.length - 1] === 'return this;') ctor.body.pop();
    const c = this.signature({ ...ctor, directive: false }, false);
    const isDefault = /Default/.test(sfi.kind) && c.body.every((l) => /^(super\(\.\.\.arguments\);|let [\w$, ]+;|return this;)$/.test(l) || /^[\w$]+ = super\(\.\.\.arguments\);$/.test(l));
    if (c.body.length && !isDefault) add(indent(`\nconstructor(${c.params}) ${this.braces(c.body)}`));
    for (const m of members) {
      const fn = closureAt(m.i);
      add('\n  ' + (m.isStatic ? 'static ' : ''));
      const info = this.compileChild(fn.sfi, fn.chain, {});
      for (const x of info.captured) captured.add(x);
      const s = this.signature({ ...info, directive: false }, false);
      add(m.access + (/Async/.test(fn.sfi.kind) ? 'async ' : '') + (/Gen/.test(fn.sfi.kind) ? '*' : ''));
      if (m.keyAt !== undefined) { add('['); kid(args[m.keyAt]); add(']'); } else add(/^(0|[1-9]\d*)$/.test(m.key) ? m.key : ID.test(m.key) ? m.key : quote(m.key));
      add(indent(`(${s.params}) ${this.braces(s.body)}`));
    }
    add('\n}');
    let n = node(2, 2, parts, kids, mins);
    n.isClass = true;
    if (ctor.usesSelf && !name) {
      parts[0] = '(() => { let $self; return ($self = (0, ' + parts[0];
      parts[parts.length - 1] += ')); })()';
      n.p = 19;
    }
    if (captured.size) {
      const list = [...captured].join(', ');
      parts[0] = `((${list}) => ` + parts[0];
      parts[parts.length - 1] += `)(${list})`;
      n.p = 19;
    }
    if (!name) n.fnName = sfi.name;
    return n;
  }

  /** `target = v`, keeping the name an anonymous function would get from its source binding. */
  assign(target, v) {
    const n = node(2, 2, [target + ' = ', ''], [v], [2]);
    n.print = (self) => target + ' = ' + value(self.kids[0], target);
    return n;
  }

  // ---- classes
  /**
   * Which constructor-call argument is which member, read from the class boilerplate.
   * The layouts differ between builds, so a reading is accepted only if it accounts
   * for every argument exactly once; otherwise the class is reported as unsupported.
   */
  classMembers(desc, argc, isClosure) {
    const h = this.prog.h;
    const obj = (w) => (w?.t === 'obj' ? h.objs[w.id] : null);
    const at = (w) => (w?.t === 'raw' ? this.num(w) : -1);
    for (const descriptorStart of [3, 4]) {
      const members = [];
      const template = (names, elements, computed, isStatic) => {
        const scan = (dict, start, step, value, isElements) => {
          if (!dict) return;
          for (let p = start; p + 2 < dict.words.length; p += step) {
            const kv = this.prog.val(dict.words[p]);
            // integer keys live only in the elements table
            if (isElements ? kv.kind !== 'smi' : kv.kind !== 'str') continue;
            const key = String(kv.value);
            const pair = obj(dict.words[p + value]);
            if (pair) {
              for (const [slot, access] of [[1, 'get '], [2, 'set ']]) {
                const i = at(pair.words[slot]);
                if (i >= 3) members.push({ i, key, access, isStatic });
              }
            } else {
              const i = at(dict.words[p + value]);
              if (i >= 3) members.push({ i, key, access: '', isStatic });
            }
          }
        };
        // a small template is a DescriptorArray (key, details, value), a larger one a dictionary (key, value, details)
        if (names && names.words[descriptorStart - 1]?.t !== 'raw') scan(names, descriptorStart, 3, 2, false);
        else scan(names, 8, 3, 1, false);
        scan(elements, 6, 3, 1, true);
        if (!computed) return;
        for (let p = 2; p < computed.words.length; p++) {
          const flags = this.num(computed.words[p]);
          const i = flags >> 2;
          if (i >= 3) members.push({ i: i + 1, keyAt: i, access: ['', 'get ', 'set '][flags & 3], isStatic });
        }
      };
      template(obj(desc.words[2]), obj(desc.words[3]), obj(desc.words[4]), true);
      template(obj(desc.words[5]), obj(desc.words[6]), obj(desc.words[7]), false);
      members.sort((a, b) => a.i - b.i);
      // every closure argument must be claimed exactly once (other arguments are computed field names)
      const claimed = new Set(members.flatMap((m) => (m.keyAt === undefined ? [m.i] : [m.keyAt, m.i])));
      const duplicates = new Set(members.map((m) => m.i)).size !== members.length;
      let missed = false;
      for (let i = 3; i < argc; i++) missed ||= !claimed.has(i) && isClosure(i);
      if (!duplicates && !missed && members.every((m) => m.i < argc && isClosure(m.i))) return members;
    }
    return null;
  }

  // ---- calls
  call(callee, recv, args, spread) {
    const head = callee;
    if (!recv) {
      const n = apply(2, 19, head, 19, '(', args, spread);
      n.print = (self) => {
        const c = self.kids[0];
        const text = c.member ? '(0, ' + print(c) + ')' : wrap(c, 19);
        return text + print({ ...self, print: null, parts: ['', ...self.parts.slice(1)], kids: [atom(''), ...self.kids.slice(1)], mins: [0, ...self.mins.slice(1)] });
      };
      return n;
    }
    const all = [head, recv, ...args];
    const parts = ['Reflect.apply(', ', ', ', ['];
    args.forEach((_, i) => { parts[parts.length - 1] += (i ? ', ' : '') + (spread && i === args.length - 1 ? '...' : ''); parts.push(''); });
    parts[parts.length - 1] += '])';
    const n = node(2, 19, parts, all, all.map(() => 2));
    n.call = {
      recv: true,
      method: (m, rest) => {
        const obj = m.kids[0];
        const open = m.kids.length > 1 ? '[' : '';
        const out = [''], kids = [obj], mins = [19];
        if (open) { out.push('['); kids.push(m.kids[1]); mins.push(1); out.push(']('); }
        else out.push(m.parts[1] + '(');
        rest.forEach((a, i) => {
          out[out.length - 1] += (i ? ', ' : '') + (spread && i === rest.length - 1 ? '...' : '');
          kids.push(a); mins.push(2); out.push('');
        });
        out[out.length - 1] += ')';
        return node(2, 19, out, kids, mins);
      },
    };
    return n;
  }

  /** A script's top-level functions: a constant array holding each function's SharedFunctionInfo. */
  declareGlobals(st, op, effect) {
    const list = st.regs.get(op)?.globals;
    if (!list) return effect(this.unit.unsupported('global declarations'));
    for (const w of list.words.slice(2)) {
      const v = this.prog.val(w);
      if (v.kind === 'str' && ID.test(v.value)) { effect.raw('var ' + v.value + ';'); continue; }
      if (v.kind !== 'sfi') continue;
      const name = this.prog.sfi(v.obj).name;
      if (!ID.test(name)) { effect(this.unit.unsupported('global function ' + name)); continue; }
      effect(this.assign(name, this.closure(v.obj, st)));
    }
  }

  /** Lower one non-branching instruction. Returns a node when it always throws. */
  lowerIns(ins, i, st, out) {
    const name = ins.name, o = ins.ops, unit = this.unit, f = this.f;
    const R = (op) => this.r(st, op);
    const acc = () => reg('acc');
    const set = (e, info) => { out.push({ d: 'acc', e }); st.acc = info || null; };
    const effect = (e) => out.push({ d: null, e });
    const raw = (text, clobbers) => out.push({ d: null, e: null, raw: text, clobbers });
    const store = (op, e, info) => {
      const d = this.local(op);
      if (d === null) return;
      if (e.reg !== undefined && info?.closure) info = { ...st.regs.get(op), ...info };
      out.push({ d, e });
      if (info) st.regs.set(op, info); else st.regs.delete(op);
    };
    const key = (idx) => this.constant(this.poolv(idx), st);
    const keyName = (idx) => { const v = this.poolv(idx); return v.kind === 'str' || v.kind === 'smi' ? String(v.value) : this.constant(v, st); };

    if (isStar(name)) {
      const op = name === 'Star' ? o[0] : -7 - Number(name.slice(4));
      store(op, acc(), st.acc);
      return;
    }
    if (BIN[name]) return void set(binary(BIN[name], R(o[0]), acc()));
    if (/Smi$/.test(name) && BIN[name.slice(0, -3)]) return void set(binary(BIN[name.slice(0, -3)], acc(), lit(o[0])));
    if (TEST[name]) {
      const k = st.regs.get(o[0]);
      if (name === 'TestIn' && k?.priv) return void set(apply(2, 19, member(R(o[0]), 'has'), 19, '(', [acc()], false));
      return void set(binary(TEST[name], R(o[0]), acc()));
    }

    switch (name) {
      case 'LdaZero': return void set(lit(0));
      case 'LdaSmi': return void set(lit(o[0]));
      case 'LdaUndefined': return void set(lit(undefined));
      case 'LdaNull': return void set(lit(null));
      case 'LdaTrue': return void set(lit(true));
      case 'LdaFalse': return void set(lit(false));
      case 'LdaTheHole': return void set(unit.use('$hole'), { hole: true });
      case 'SetPendingMessage': return void set(lit(undefined));
      case 'LdaConstant': {
        const v = this.poolv(o[0]);
        const e = this.constant(v, st);
        if (v.kind === 'classdesc') return void set(e, { classdesc: v.obj });
        if (v.kind === 'other' && v.obj) return void set(this.lazyUnsupported('constant ' + v.type), { globals: v.obj });
        return void set(e, v.kind === 'sfi' ? { closure: { sfi: this.prog.sfi(v.obj), chain: st.chain } } : null);
      }
      case 'CreateClosure': {
        const v = this.poolv(o[0]);
        const sfi = this.prog.sfi(v.obj);
        return void set(this.constant(v, st), { closure: { sfi, chain: st.chain } });
      }
      case 'Ldar': {
        const op = o[0];
        if (op === -1) return void set(lit(undefined), { ctx: st.chain });
        return void set(R(op), { ...st.regs.get(op), same: op });
      }
      case 'Mov': {
        const [from, to] = o;
        if (from === -1) { st.regs.set(to, { ctx: st.chain }); return; }
        store(to, R(from), st.regs.get(from));
        return;
      }

      case 'LdaGlobal': case 'LdaGlobalInsideTypeof': {
        const g = keyName(o[0]);
        const e = typeof g === 'string' && ID.test(g) ? atom(g, 2) : member(atom('globalThis'), g);
        return void set(e);
      }
      case 'StaGlobal': {
        const g = keyName(o[0]);
        if (typeof g === 'string' && ID.test(g)) return void effect(this.assign(g, acc()));
        return void effect(X(2, 2, 19, 2)`${member(atom('globalThis'), g)} = ${acc()}`);
      }

      case 'LdaContextSlot': case 'LdaContextSlotNoCell': case 'LdaImmutableContextSlot': case 'LdaScriptContextSlot': case 'LdaImmutableScriptContextSlot':
      case 'LdaCurrentContextSlot': case 'LdaCurrentContextSlotNoCell': case 'LdaImmutableCurrentContextSlot': case 'LdaCurrentScriptContextSlot': {
        const current = /Current/.test(name);
        const chain = current ? st.chain : this.info(st, o[0])?.ctx;
        const s = this.slot(chain, current ? 0 : o[2], current ? o[0] : o[1]);
        if (!s) return void set(unit.unsupported('unresolved context slot'));
        // only arrows read a captured `this`, and they see the same one lexically
        if (s.source === 'this') return void set(atom('this', 1));
        return void set(atom(s.text, 1), s.priv ? { priv: true } : null);
      }
      case 'StaContextSlot': case 'StaContextSlotNoCell': case 'StaScriptContextSlot':
      case 'StaCurrentContextSlot': case 'StaCurrentContextSlotNoCell': case 'StaCurrentScriptContextSlot': {
        const current = /Current/.test(name);
        const chain = current ? st.chain : this.info(st, o[0])?.ctx;
        const s = this.slot(chain, current ? 0 : o[2], current ? o[0] : o[1]);
        if (!s) return void effect(unit.unsupported('unresolved context slot'));
        if (s.source === 'this') return;
        if (st.acc?.priv) s.c.priv[s.i] = true;
        if (st.acc?.hole && !unit.checked.has(s.source)) return;
        // sloppy `arguments` aliases the parameters, so a captured parameter must stay the parameter
        const k = st.acc?.same >= 3 ? st.acc.same - 3 : -1;
        if (f.mappedArguments && k >= 0 && !s.c.obj && !f.opts.moduleWrapper) { f.params = f.params.slice(); f.params[k] = s.text; f.decls.splice(f.decls.indexOf(s.text), 1); return; }
        return void effect(this.assign(s.text, acc()));
      }

      case 'GetNamedProperty': return void set(member(R(o[0]), keyName(o[1])));
      case 'GetNamedPropertyFromSuper': return void set(X(2, 19, 2)`Reflect.get(Object.getPrototypeOf(${acc()}), ${this.constant(this.poolv(o[1]), st)}, ${R(o[0])})`);
      case 'GetKeyedProperty': case 'GetEnumeratedKeyedProperty': {
        if (st.acc?.priv) return void set(apply(2, 19, member(acc(), 'get'), 19, '(', [R(o[0])], false));
        return void set(member(R(o[0]), acc()));
      }
      case 'SetNamedProperty': {
        const k = keyName(o[1]);
        // V8 keeps the field initialiser in an invisible property; keep it out of inspection
        if (k?.parts?.[0] === '$fields') return void effect(X(2, 19)`Object.defineProperty(${R(o[0])}, ${k}, { value: ${acc()} })`);
        return void effect(X(2, 2, 19, 2)`${member(R(o[0]), k)} = ${acc()}`);
      }
      case 'SetKeyedProperty': {
        if (st.regs.get(o[1])?.priv) return void effect(apply(2, 19, member(R(o[1]), 'set'), 19, '(', [R(o[0]), acc()], false));
        return void effect(X(2, 2, 19, 2)`${member(R(o[0]), R(o[1]))} = ${acc()}`);
      }
      case 'DefineNamedOwnProperty': return void effect(this.define(R(o[0]), keyName(o[1]), acc(), false));
      case 'DefineKeyedOwnProperty': {
        if (st.regs.get(o[1])?.priv) return void effect(apply(2, 19, member(R(o[1]), 'add'), 19, '(', [R(o[0]), acc()], false));
        return void effect(this.define(R(o[0]), R(o[1]), acc(), !!(o[2] & 1)));
      }
      case 'DefineKeyedOwnPropertyInLiteral': return void effect(this.define(R(o[0]), R(o[1]), acc(), !!(o[2] & 1)));
      case 'StaInArrayLiteral': {
        const call = X(2, 2, 19, 1, 2)`${R(o[0])}[${R(o[1])}] = ${acc()}`;
        return void effect(this.filler(call, (cur, [idx, v]) => {
          const { items, object } = cur.literal;
          if (object || idx.lit === undefined || idx.lit > items.length) return null;
          if (idx.lit < items.length && !items.slice(idx.lit + 1).every((x) => !x || 'lit' in x)) return null;
          const next = items.slice();
          next[idx.lit] = v;
          return this.arrayNode(next);
        }));
      }

      case 'Inc': case 'Dec': {
        const h = name === 'Inc' ? '$inc' : '$dec';
        const e = unit.call(h, [acc()]);
        e.op = h;
        return void set(e);
      }
      case 'Negate': return void set(unary('-', acc()));
      case 'BitwiseNot': return void set(unary('~', acc()));
      case 'LogicalNot': case 'ToBooleanLogicalNot': return void set(unary('!', acc()));
      case 'ToBoolean': return void set(unary('!!', acc()));
      case 'ToNumber': return void set(unary('+', acc()));
      case 'ToNumeric': return void set(unit.call('$toNumeric', [acc()]));
      case 'ToName': return void set(unit.call('$toKey', [acc()]));
      case 'ToString': return void set(X(2, 20, 1)`\`\${${acc()}}\``);
      case 'ToObject': return void store(o[0], X(2, 19)`Object(${acc()})`);
      case 'TypeOf': return void set(unary('typeof ', acc()));
      case 'TestNull': return void set(binary(['===', 9], acc(), lit(null)));
      case 'TestUndefined': return void set(binary(['===', 9], acc(), lit(undefined)));
      case 'TestUndetectable': return void set(binary(['==', 9], acc(), lit(null)));
      case 'TestTypeOf': return void set(binary(['===', 9], unary('typeof ', acc()), lit(TYPEOF[o[0]] ?? 'object')));
      case 'DeletePropertyStrict': case 'DeletePropertySloppy': return void set(unary('delete ', member(R(o[0]), acc())));

      case 'CallProperty': case 'CallAnyReceiver': case 'CallWithSpread': {
        const [recv, ...args] = this.regList(st, o[1], o[2]);
        return void set(this.call(R(o[0]), recv, args, name === 'CallWithSpread'));
      }
      case 'CallUndefinedReceiver': return void set(this.call(R(o[0]), null, this.regList(st, o[1], o[2])));
      case 'CallProperty0': return void set(this.call(R(o[0]), R(o[1]), []));
      case 'CallProperty1': return void set(this.call(R(o[0]), R(o[1]), [R(o[2])]));
      case 'CallProperty2': return void set(this.call(R(o[0]), R(o[1]), [R(o[2]), R(o[3])]));
      case 'CallUndefinedReceiver0': return void set(this.call(R(o[0]), null, []));
      case 'CallUndefinedReceiver1': return void set(this.call(R(o[0]), null, [R(o[1])]));
      case 'CallUndefinedReceiver2': return void set(this.call(R(o[0]), null, [R(o[1]), R(o[2])]));

      case 'Construct': case 'ConstructWithSpread': {
        const args = this.regList(st, o[1], o[2]);
        const spread = name === 'ConstructWithSpread';
        if (st.regs.get(o[0])?.sup) return void set(apply(2, 19, atom('super'), 19, '(', args, spread));
        if (st.acc?.same === o[0]) {
          const n = apply(2, 19, R(o[0]), 20, '(', args, spread);
          n.parts[0] = 'new ';
          return void set(n);
        }
        const n = apply(2, 19, atom('Reflect.construct'), 19, '(', [R(o[0]), this.arrayNode(args.map((a, k) => (spread && k === args.length - 1 ? { ...a, spread: true } : a))), acc()], false);
        return void set(n);
      }
      case 'ConstructForwardAllArgs': return void set(atom('super(...arguments)', 2, 19));
      case 'GetSuperConstructor': return void store(o[0], lit(undefined), { sup: true });
      case 'FindNonDefaultConstructorOrConstruct': {
        // as if there were no shortcut: report "not constructed", then Construct calls super()
        const first = o[2];
        store(first, lit(false));
        store(first - 1, lit(undefined), { sup: true });
        return;
      }
      case 'ThrowIfNotSuperConstructor': case 'ThrowSuperNotCalledIfHole': case 'ThrowSuperAlreadyCalledIfNotHole':
      case 'IncBlockCounter': case 'SwitchOnGeneratorState': return;
      case 'ThrowReferenceErrorIfHole': {
        const n = keyName(o[0]);
        if (n === 'this') return;
        return void set(unit.call('$tdz', [acc(), lit(n)]), st.acc);
      }
      case 'Debugger': return void raw('debugger;');

      case 'CreateArrayLiteral': case 'CreateObjectLiteral': return void set(this.constant(this.poolv(o[0]), st));
      case 'CreateEmptyObjectLiteral': return void set(this.objectNode([]));
      case 'CreateEmptyArrayLiteral': return void set(this.arrayNode([]));
      case 'CreateArrayFromIterable': return void set(this.arrayNode([{ ...acc(), spread: true }]));
      case 'CloneObject': return void set(this.objectNode([{ spread: true, val: R(o[0]) }]));
      case 'CreateRegExpLiteral': {
        let flags = '';
        for (const [c, bit] of RX) if (o[2] & bit) flags += c;
        return void set(atom(`/${keyName(o[0])}/${flags}`));
      }
      case 'GetTemplateObject': return void set(this.templateObject(this.poolv(o[0])));
      case 'CreateMappedArguments': case 'CreateUnmappedArguments': return void set(atom('arguments', 1));
      case 'CreateRestParameter': f.rest = true; return void set(atom('$rest', 1));

      case 'CreateFunctionContext': case 'CreateFunctionContextWithCells': case 'CreateBlockContext': case 'CreateCatchContext': {
        const c = this.makeContext(this.poolv(name === 'CreateCatchContext' ? o[1] : o[0]), ins.off);
        if (!c) return void set(unit.unsupported(name));
        if (c.obj) raw(c.obj + ' = {};');
        if (name === 'CreateCatchContext') effect(node(2, 2, [c.vars[0] + ' = ', ''], [R(o[0])], [2]));
        return void set(lit(undefined), { ctx: [c, ...st.chain] });
      }
      case 'PushContext': {
        st.regs.set(o[0], { ctx: st.chain });
        if (st.acc?.ctx) st.chain = st.acc.ctx;
        return;
      }
      case 'PopContext': {
        st.chain = st.regs.get(o[0])?.ctx || st.chain.slice(1);
        return;
      }

      case 'ForInEnumerate': return void set(unit.call('$forInKeys', [R(o[0])]));
      case 'ForInPrepare': {
        store(o[0], acc());
        store(o[0] - 1, acc());
        store(o[0] - 2, member(acc(), 'length'));
        return;
      }
      case 'ForInContinue': return void set(binary(['!==', 9], R(o[0]), R(o[1])));
      case 'ForInNext': return void set(unit.call('$forInNext', [R(o[0]), R(o[2] - 1), R(o[1])]));
      case 'ForInStep': return void set(binary(['+', 12], R(o[0]), lit(1)));

      case 'GetIterator': return void set(X(2, 19, 19)`${R(o[0])}[Symbol.iterator]()`);

      case 'SuspendGenerator': return void this.suspend(ins, i, st, out);
      case 'ResumeGenerator': return void this.resume(st, out);
      case 'InvokeIntrinsic': return this.lowerIntrinsic(ins, i, st, out, set);
      case 'CallRuntime': effect.store = store; effect.raw = raw; return this.lowerRuntime(ins, st, set, effect);
      case 'CallJSRuntime': {
        const args = this.regList(st, o[1], o[2]);
        // super(...a, b): the arguments were collected into an array first
        if (unit.table.js[o[0]] === 'reflect_construct' && st.regs.get(o[1])?.sup) return void set(apply(2, 19, atom('super'), 19, '(', [args[1]], true));
        const fn = { reflect_construct: 'Reflect.construct', reflect_apply: 'Reflect.apply' }[unit.table.js[o[0]]];
        return void set(fn ? apply(2, 19, atom(fn), 19, '(', args, false) : unit.unsupported('JSRuntime ' + o[0]));
      }
    }
    set(unit.unsupported(name));
  }

  templateObject(v) {
    const desc = v.obj;
    const strings = (w) => {
      const a = w?.t === 'obj' ? this.prog.h.objs[w.id] : null;
      if (!a) return null;
      return a.words.slice(2).map((x) => { const s = this.prog.val(x); return s.kind === 'str' ? quote(s.value) : s.kind === 'undef' ? 'undefined' : null; });
    };
    const rawS = strings(desc?.words[1]), cooked = strings(desc?.words[2]);
    if (!rawS || !cooked || rawS.includes(null) || cooked.includes(null)) return this.unit.unsupported('template literal');
    const name = '$template' + ++this.unit.sites;
    this.unit.prelude.push(`const ${name} = Object.freeze(Object.defineProperty([${cooked.join(', ')}], "raw", { value: Object.freeze([${rawS.join(', ')}]) }));`);
    return atom(name);
  }

  // ---- generators and async functions
  suspend(ins, i, st, out) {
    const f = this.f;
    let j = i - 1;
    while (/^(Mov|Ldar|Star\d*)$/.test(this.insns[j]?.name)) j--;
    const prev = this.intrinsic(this.insns[j]) || '';
    const next = this.insns.slice(i + 1, i + 9);
    f.pending = null;
    if (/Await(Uncaught|Caught)$/.test(prev)) { f.pending = { type: 'await' }; return; }
    if (f.generator && !f.started) { f.started = true; f.pending = { type: 'start' }; return; }
    if (!f.generator) { f.pending = { type: 'bad' }; return; }
    const wrapped = /^(CreateIterResultObject|AsyncGeneratorResolve|AsyncGeneratorYieldWithAwait)$/.test(prev);
    const resumeAt = next.findIndex((x) => x.name === 'ResumeGenerator');
    const delegating = !wrapped || next.slice(resumeAt, resumeAt + 7).some((x) => x.name === 'JumpLoop');
    const guarded = this.handlerRanges.some((h) => ins.off >= h.start && ins.off < h.end);
    f.pending = { type: 'yield', wrapped, emulate: delegating || guarded };
  }
  resume(st, out) {
    const f = this.f;
    const p = f.pending || { type: 'bad' };
    f.pending = null;
    const set = (e) => out.push({ d: 'acc', e });
    st.acc = null;
    f.mode = lit(0);
    if (p.type === 'await') set(X(2, 15, 15)`await ${reg('acc')}`);
    else if (p.type === 'start') set(lit(undefined));
    else if (p.type === 'yield' && !p.emulate) set(X(2, 2, 2)`yield ${reg('acc')}`);
    else if (p.type === 'yield') {
      f.suspendVar = true;
      this.unit.use('$point');
      const result = p.wrapped ? X(0, 20)`{ value: ${reg('acc')}, done: false }` : reg('acc');
      out.push({ d: null, e: X(2, 2)`$s = $point(${result})` });
      const label = 'R' + ++this.unit.sites;
      out.push({ d: null, e: null, raw: `${label}: try {\n  yield* $s;\n} finally {\n  if ($s.mode === 1) break ${label};\n}` });
      set(atom('$s.sent', 1, 19));
      f.mode = atom('$s.mode', 1, 19);
    } else set(this.unit.unsupported('generator resume'));
  }

  lowerIntrinsic(ins, i, st, out, set) {
    const unit = this.unit, f = this.f;
    const args = this.regList(st, ins.ops[1], ins.ops[2]);
    switch (this.intrinsic(ins)) {
      case 'CreateJSGeneratorObject': case 'AsyncFunctionEnter': case 'GeneratorClose': set(lit(undefined)); return;
      case 'AsyncFunctionAwaitUncaught': case 'AsyncFunctionAwaitCaught': case 'AsyncGeneratorAwaitUncaught': case 'AsyncGeneratorAwaitCaught':
      case 'AsyncGeneratorYieldWithAwait': case 'AsyncFunctionResolve': case 'AsyncGeneratorResolve': case 'CreateIterResultObject':
        set(args[this.intrinsic(ins) === 'CreateIterResultObject' ? 0 : 1]);
        return;
      case 'AsyncFunctionReject': case 'AsyncGeneratorReject': return args[1];
      case 'GeneratorGetResumeMode': set(f.mode || lit(0)); return;
      case 'CopyDataProperties': set(args[0]); {
        const call = unit.call('$copyProps', [args[0], args[1]]);
        out[out.length - 1] = { d: null, e: this.filler(call, (cur, [src]) => (cur.literal.object ? this.objectNode([...cur.literal.items, { spread: true, val: src }]) : null)) };
        out.push({ d: 'acc', e: args[0] });
        return;
      }
      case 'CopyDataPropertiesWithExcludedPropertiesOnStack': {
        set(unit.call('$copyProps', [this.objectNode([]), args[0], this.arrayNode(args.slice(1).map((a) => unit.call('$toKey', [a])))]));
        return;
      }
      case 'CreateAsyncFromSyncIterator': set(unit.call('$asyncFromSync', [args[0]])); return;
      default: set(unit.unsupported('intrinsic ' + (this.intrinsic(ins) || ins.ops[0])));
    }
  }

  lowerRuntime(ins, st, set, effect) {
    const unit = this.unit;
    const o = ins.ops;
    const args = this.regList(st, o[1], o[2]);
    const argOps = args.map((_, k) => o[1] - k);
    const error = (type, message) => apply(2, 19, atom('new ' + type), 19, '(', [lit(message)], false);
    let name = this.runtimeName(ins);
    const first = o[2] >= 3 ? this.info(st, o[1]) : null;
    if (first?.classdesc) name = 'DefineClass';
    switch (name) {
      case 'DeclareGlobals': return void this.declareGlobals(st, argOps[0], effect);
      case 'DefineClass': {
        args[0] = { ...args[0], classdesc: first?.classdesc };
        if (!first?.classdesc) return void set(unit.unsupported('class boilerplate'));
        // the constructor register becomes the class; the call itself returns the prototype
        const ctor = this.info(st, argOps[1])?.closure;
        const cls = this.buildClass(args, st, argOps);
        effect.store(argOps[1], cls);
        for (const [op, info] of [...st.regs]) if (ctor && info.closure === ctor && op !== argOps[1]) effect.store(op, this.r(st, argOps[1]));
        return void set({ ...member(this.r(st, argOps[1]), 'prototype'), e: 0 });
      }
      case 'InternalSetPrototype': {
        // only objects and null change the prototype, exactly as the literal form does
        const guarded = this.filler(unit.call('$setProto', [args[0], args[1]]), (cur, [proto]) =>
          (cur.literal.object ? this.objectNode([...cur.literal.items, { key: '__proto__', raw: true, val: proto }]) : null));
        return void effect(guarded);
      }
      case 'ThrowStaticPrototypeError': return error('TypeError', "Classes may not have a static property named 'prototype'");
      case 'CreatePrivateNameSymbol': case 'CreatePrivateBrandSymbol': {
        unit.use('$Private');
        return void set(apply(2, 19, atom('new $Private'), 19, '(', [args[0]], false), { priv: true });
      }
      case 'CreatePrivateAccessors': return void set(X(0, 20)`{ get: ${args[0]}, set: ${args[1]} }`);
      case 'LoadPrivateGetter': return void set(unit.call('$privateGet', [args[0]]));
      case 'LoadPrivateSetter': return void set(unit.call('$privateSet', [args[0]]));
      case 'NewTypeError': return void set(error('TypeError', 'Private member access on the wrong object, or write to a private method'));
      case 'DefineAccessorPropertyUnchecked': return void effect(unit.call('$accessor', args.slice(0, 4)));
      case 'DefineGetterPropertyUnchecked': return void effect(unit.call('$accessor', [args[0], args[1], args[2], lit(null)]));
      case 'DefineSetterPropertyUnchecked': return void effect(unit.call('$accessor', [args[0], args[1], lit(null), args[2]]));
      case 'StoreToSuper': case 'StoreKeyedToSuper': return void set(X(2, 19)`Reflect.set(Object.getPrototypeOf(${args[1]}), ${args[2]}, ${args[3]}, ${args[0]})`);
      case 'LoadFromSuper': case 'LoadKeyedFromSuper': return void set(X(2, 19)`Reflect.get(Object.getPrototypeOf(${args[1]}), ${args[2]}, ${args[0]})`);
      case 'ThrowIteratorResultNotAnObject': return error('TypeError', 'Iterator result is not an object');
      case 'ThrowSymbolIteratorInvalid': return error('TypeError', 'Result of the Symbol.iterator method is not an object');
      case 'ThrowSymbolAsyncIteratorInvalid': return error('TypeError', 'Result of the Symbol.asyncIterator method is not an object');
      case 'ThrowThrowMethodMissing': return error('TypeError', 'The iterator does not provide a throw method');
      case 'ThrowConstAssignError': return error('TypeError', 'Assignment to constant variable.');
      case 'ThrowPatternAssignmentNonCoercible': return error('TypeError', 'Cannot destructure a null or undefined value');
      default: set(unit.unsupported('runtime ' + (name || o[0])));
    }
  }
}

module.exports = { FnDec };
