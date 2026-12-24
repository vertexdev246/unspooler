'use strict';
const { FnDec, neg, hasEffect, BIN, TEST, TYPEOF, jkind, isStar } = require('./decompile');
const { E } = require('./ast');
const P = FnDec.prototype;

const REGFLAGS = ['d', 'g', 'i', 'm', 's', 'u', 'v', 'y'];
const CLASS_FIELDS = '%class_fields';
const RX = { g: 1, i: 2, m: 4, y: 8, u: 16, s: 32, d: 128, v: 256 };
const sameExpr = (a, b) => a === b || JSON.stringify(a) === JSON.stringify(b);

P.regList = function (st, startOp, count, out) {
  const list = [];
  for (let j = 0; j < count; j++) {
    const op = startOp - j;
    // a literal still needed after the call must be created once and shared
    const reused = out && op <= -7 && this.live.regs[this.curI + 1]?.has(-7 - op);
    list.push(reused ? this.readReg(st, op, out) : this.regExpr(st, op));
  }
  return list;
};
P.constExpr = function (v, st) {
  switch (v.kind) {
    case 'smi': return E.lit(v.value);
    case 'num': return E.lit(v.value);
    case 'bigint': return E.raw(v.value);
    case 'sym': return E.raw(v.value);
    case 'str': return E.lit(v.value);
    case 'undef': return E.undef();
    case 'null': return E.lit(null);
    case 'true': return E.lit(true);
    case 'false': return E.lit(false);
    case 'hole': case 'uninit': return E.hole();
    case 'sfi': return this.closure(v.obj, st);
    case 'objdesc': return this.objLiteral(v.obj, st);
    case 'arrdesc': return this.arrLiteral(v.obj);
    case 'classdesc': return { k: 'classdesc', obj: v.obj };
    default: return v.ref ? E.id('$' + v.ref) : E.raw('undefined /*const:' + (v.type || v.kind) + '*/');
  }
};
P.closure = function (sfiObj, st) {
  const child = this.prog.sfi(sfiObj);
  if (!child.bc) return E.raw('(function () { /*lazy function*/ })');
  const d = new FnDec(this.prog, child, st.chain, { ...this.cfg, moduleWrapper: false });
  const info = d.run();
  info.directive = info.strict && !this.sfi.scope?.strict;
  return E.fn(info);
};
P.objLiteral = function (o) {
  const props = [];
  const start = this.prog.bcMap <= 43 ? 3 : 4;
  const n = (o.size - start) >> 1;
  for (let i = 0; i < n; i++) {
    const kv = this.prog.val(o.words[start + 2 * i]);
    const vv = this.prog.val(o.words[start + 1 + 2 * i]);
    const key = kv.kind === 'str' ? kv.value : kv.kind === 'smi' ? kv.value : '?';
    let value;
    if (vv.kind === 'uninit' || vv.kind === 'hole') value = null; else value = this.constExpr(vv, { chain: this.chain0 });
    props.push({ key, value, kind: value ? 'init' : 'pending', computed: false });
  }
  return E.obj(props);
};
P.arrLiteral = function (o) {
  const w = o.words[2];
  const fa = w && w.t === 'obj' ? this.prog.h.objs[w.id] : null;
  const elems = [];
  if (fa) {
    const len = (fa.words[1].v | 0) >> 1;
    for (let i = 0; i < len; i++) {
      const v = this.prog.val(fa.words[2 + i]);
      elems.push(v.kind === 'hole' || v.kind === 'uninit' ? null : this.constExpr(v, { chain: this.chain0 }));
    }
    if (fa.words[2] && fa.words[2].t === 'raw' && !fa.words[2].w8 && (fa.size - 2) * 4 >= len * 8 && fa.words.every(x => x.t === 'raw')) {
      elems.length = 0;
      const { rawBytes } = require('./heap');
      const b = rawBytes(fa, 2, fa.size);
      for (let i = 0; i < len; i++) elems.push(E.lit(b.readDoubleLE(i * 8)));
    }
  }
  return E.arr(elems);
};
const isBoolean = (e) => (e.k === 'lit' && typeof e.v === 'boolean') || (e.k === 'un' && (e.op === '!' || e.op === 'delete')) ||
  (e.k === 'bin' && /^([=!]==?|[<>]=?|in|instanceof)$/.test(e.op)) || (e.k === 'logic' && isBoolean(e.l) && isBoolean(e.r));
P.fresh = function (e) {
  if (e.k === 'obj') return E.obj(e.props.map(p => ({ ...p })));
  if (e.k === 'arr') return E.arr(e.elems.slice());
  return e;
};
P.materialize = function (st, out) {
  const a = st.acc;
  if (a && !a.used && hasEffect(a.e)) {
    const n = this.newVar();
    out.push({ t: 'var', kind: 'const', name: n, e: a.e });
    this.tempDefs.set(n, a.e);
    st.acc = { e: E.id(n), used: false };
  }
};
/** `e`, or a variable for it when `e` creates an object that is used again: writing the literal twice would make two. */
P.share = function (st, e, out, accUsed = this.live.acc[this.curI + 1]) {
  if (!['obj', 'arr', 'fn', 'regexp'].includes(e.k)) return e;
  const live = this.live.regs[this.curI + 1];
  const regs = [...st.regs].filter(([r, x]) => x === e && live?.has(r));
  if (!regs.length && !accUsed) return e;
  const n = this.newVar();
  out.push({ t: 'var', kind: 'const', name: n, e });
  this.tempDefs.set(n, e);
  for (const [r] of regs) st.regs.set(r, E.id(n));
  return E.id(n);
};
P.flushValue = function (e, out) { if (hasEffect(e)) out.push({ t: 'expr', e }); };
P.emitStore = function (st, out, target) {
  this.materialize(st, out);
  let v = this.take(st);
  if (v.k === 'hole') return;
  const privateName = target.k === 'id' ? target.name : target.k === 'member' ? target.prop : null;
  if (typeof privateName === 'string' && privateName[0] === '#') {
    const built = this.builtClass?.scope === st.chain[0] ? this.builtClass.info : null; // private accessors are stored once the class exists
    const add = (fn) => { if (built) built.methods.push(this.privateMember(privateName, fn)); else (this.privateFns = this.privateFns || []).push({ key: privateName, fn }); }; // the class prints its private names itself
    if (v.k === 'accpair') { v.fns.forEach(add); return; }
    const f = v.k === 'fn' ? v : this.takeFn(v, out);
    if (f) add(f);
    return;
  }
  { const cls = this.classOf(v); if (cls && target.classBinding) { st.acc = { e: v, used: true }; return; } }
  if (target.selfBinding || (target.k === 'id' && target.name === 'this')) { if (target.name === 'this') { this.flushValue(v, out); st.acc = { e: target, used: true }; } return; }
  if (target.k === 'id' && target.computedField) { (this.fieldKeys = this.fieldKeys || []).push({ field: target.name, key: v, computed: true }); st.acc = { e: v, used: true }; return; }
  if (target.k === 'id' && typeof target.name === 'string' && target.name[0] === '.') return; // V8 internals (.home_object)
  if (target.k === 'member' || target.k === 'index' || v.k !== 'fn') v = this.share(st, v, out, false);
  if ((target.k === 'member' || target.k === 'index') && this.live.acc[this.curI + 1]) { // reading the property back could run a getter
    v = this.pin(v, out);
    st.acc = { e: v, used: true };
    out.push({ t: 'expr', e: E.assign(target, v) });
    return;
  }
  // after a store the value IS the target; keeping the expression would evaluate it twice (++c)
  if (v.k !== 'lit' && v.k !== 'undef') st.acc = { e: target, used: true };
  if (v.k === 'fn' && v.info.name && !v.info.isClass && !v.info.selfName && /^(Normal|Async|Gen|AsyncGen)$/.test(v.info.kind) && target.k === 'id' && target.name === v.info.name) { out.push({ t: 'fndecl', info: v.info }); return; }
  out.push({ t: 'expr', e: E.assign(target, v) });
};
P.keyOf = function (v) { return v.kind === 'sym' ? E.raw(v.value) : v.kind === 'str' ? v.value : v.kind === 'smi' ? String(v.value) : v.ref ? '$' + v.ref : '?'; };

P.step = function (ins, i, end, st, out, loop, ifctx) {
  this.curI = i;
  const n = ins.name, o = ins.ops;
  const RAW = (op) => this.regExpr(st, op);
  const R = (op) => this.readReg(st, op, out);
  const put = (e) => this.put(st, e, out);
  const nextI = i + 1;

  if (isStar(n)) {
    const op = n === 'Star' ? o[0] : -7 - Number(n.slice(4));
    if (this.finStack && this.finStack.length) {
      const f = this.finStack.find(x => x.tok === op);
      if (f) { const a = st.acc && st.acc.e; if (a && a.k === 'lit' && typeof a.v === 'number') st.token = { k: a.v, fin: f }; return nextI; }
      const fe = this.finStack.find(x => x.exc === op);
      if (fe) { const e = this.take(st); st.regs.set(-7 - op, e); st.acc = { e, used: true }; return nextI; }
    }
    this.materialize(st, out);
    const e = this.take(st);
    if (this.skipRegs?.get(-7 - op)?.some(([a, b]) => ins.off >= a && ins.off <= b)) return nextI;
    if (e.chain) { st.regs.set(-7 - op, e); return nextI; }
    this.setReg(st, op, e, out);
    if (op >= 3) st.acc = { e: this.regExpr(st, op), used: true };
    else if (st.regs.has(-7 - op)) st.acc = { e: st.regs.get(-7 - op), used: true };
    return nextI;
  }
  if (BIN[n]) { const r = this.take(st); put(E.bin(BIN[n], R(o[0]), r)); return nextI; }
  if (/Smi$/.test(n) && BIN[n.slice(0, -3)]) { const l = this.take(st); put(E.bin(BIN[n.slice(0, -3)], l, E.lit(o[0]))); return nextI; }
  if (TEST[n]) { const r = this.take(st); put(E.bin(TEST[n], R(o[0]), r)); return nextI; }

  switch (n) {
    case 'LdaZero': put(E.lit(0)); return nextI;
    case 'LdaSmi': put(E.lit(o[0])); return nextI;
    case 'LdaUndefined': put(E.undef()); return nextI;
    case 'LdaNull': put(E.lit(null)); return nextI;
    case 'LdaTheHole': put(E.hole()); return nextI;
    case 'LdaTrue': put(E.lit(true)); return nextI;
    case 'LdaFalse': put(E.lit(false)); return nextI;
    case 'LdaConstant': put(this.fresh(this.constExpr(this.poolv(o[0]), st))); return nextI;
    case 'Ldar': put(R(o[0])); return nextI;
    case 'Mov': {
      if (o[0] === -1) { st.ctxRegs.set(-7 - o[1], st.chain); return nextI; }
      const e = R(o[0]);
      if (this.skipRegs?.get(-7 - o[1])?.some(([a, b]) => ins.off >= a && ins.off <= b)) return nextI;
      if (e.chain) { st.regs.set(-7 - o[1], e); return nextI; }
      if (o[1] > -7 && o[1] < 3) return nextI;
      this.setReg(st, o[1], e, out);
      return nextI;
    }
    case 'LdaGlobal': case 'LdaGlobalInsideTypeof': { const v = this.poolv(o[0]); put(E.id(this.keyOf(v))); return nextI; }
    case 'StaGlobal': { const v = this.poolv(o[0]); this.emitStore(st, out, E.id(this.keyOf(v))); return nextI; }
    case 'LdaContextSlot': case 'LdaContextSlotNoCell': case 'LdaImmutableContextSlot': case 'LdaScriptContextSlot': case 'LdaImmutableScriptContextSlot': put(this.ctxVar(st, o[0], o[1], o[2])); return nextI;
    case 'LdaCurrentContextSlot': case 'LdaCurrentContextSlotNoCell': case 'LdaImmutableCurrentContextSlot': case 'LdaCurrentScriptContextSlot': put(this.ctxVar(st, undefined, o[0], 0)); return nextI;
    case 'StaContextSlot': case 'StaContextSlotNoCell': case 'StaScriptContextSlot': this.emitStore(st, out, this.ctxVar(st, o[0], o[1], o[2])); return nextI;
    case 'StaCurrentContextSlot': case 'StaCurrentContextSlotNoCell': case 'StaCurrentScriptContextSlot': this.emitStore(st, out, this.ctxVar(st, undefined, o[0], 0)); return nextI;
    case 'LdaLookupSlot': case 'LdaLookupSlotInsideTypeof': case 'LdaLookupGlobalSlot': case 'LdaLookupGlobalSlotInsideTypeof': put(E.id(this.keyOf(this.poolv(o[0])))); return nextI;
    case 'LdaLookupContextSlot': case 'LdaLookupContextSlotNoCell': case 'LdaLookupContextSlotInsideTypeof': case 'LdaLookupContextSlotNoCellInsideTypeof': case 'LdaLookupScriptContextSlot': case 'LdaLookupScriptContextSlotInsideTypeof': put(E.id(this.keyOf(this.poolv(o[0])))); return nextI;
    case 'StaLookupSlot': this.emitStore(st, out, E.id(this.keyOf(this.poolv(o[0])))); return nextI;

    case 'GetNamedProperty': {
      const v = this.poolv(o[1]);
      // `ctor[class_fields_symbol]`: V8 running the field initialisers, which the class prints as fields
      if (v.kind === 'sym' && v.value === CLASS_FIELDS) { const j = this.insns[i + 1]; if (/^JumpIfUndefined/.test(j?.name)) { st.acc = null; return this.idxAt(this.jt(j)); } }
      const arr = RAW(o[0]);
      if (arr.k === 'arr' && v.value === 'length' && arr.elems.some(x => x?.k === 'spread')) {
        const idx = this.insns[i + 1]?.name === 'Star' ? this.insns[i + 1].ops[0] : -7 - Number(this.insns[i + 1]?.name.slice(4));
        if (this.insns.slice(i + 2).some(x => x.name === 'StaInArrayLiteral' && x.ops[0] === o[0] && x.ops[1] === idx)) { this.flush(st, out); st.acc = { e: E.arrayEnd(), used: true }; return nextI; }
      }
      if (v.kind === 'sym' && v.value === 'Symbol.asyncIterator') { const at = this.matchAsyncIteration(i, o[0], st, out); if (at !== null) return at; }
      put(E.prop(R(o[0]), this.keyOf(v)));
      return nextI;
    }
    case 'GetNamedPropertyFromSuper': { put(E.member(E.id('super'), this.keyOf(this.poolv(o[1])))); return nextI; }
    case 'GetKeyedProperty': {
      const k = this.take(st);
      if (k.k === 'id' && k.name === '.brand') { this.brandObj = R(o[0]); st.acc = null; return nextI; } // checks that the object has the private methods
      put(E.at(R(o[0]), k));
      return nextI;
    }
    case 'SetNamedProperty': {
      const v = this.poolv(o[1]);
      if (v.kind === 'sym' && v.value === CLASS_FIELDS) {
        const cls = this.classOf(RAW(o[0])), f = this.take(st);
        if (cls && f.k === 'fn') { cls.info.fieldsInit = f.info; return nextI; }
        put(f);
      }
      this.emitStore(st, out, E.prop(R(o[0]), this.keyOf(v)));
      return nextI;
    }
    case 'SetKeyedProperty': { this.materialize(st, out); const v0 = this.share(st, this.take(st), out), v = this.live.acc[nextI] ? this.pin(v0, out) : v0; out.push({ t: 'expr', e: E.assign(E.at(R(o[0]), R(o[1])), v) }); st.acc = { e: v, used: true }; return nextI; }
    case 'DefineNamedOwnProperty': case 'DefineKeyedOwnProperty': case 'DefineKeyedOwnPropertyInLiteral': {
      this.materialize(st, out);
      const v = this.pin(this.take(st), out);
      const target = RAW(o[0]);
      const key = n === 'DefineNamedOwnProperty' ? this.keyOf(this.poolv(o[1])) : null;
      const kexpr = key === null ? R(o[1]) : null;
      this.defineProp(target, key, kexpr, this.share(st, v, out), out);
      st.acc = { e: v, used: true };
      return nextI;
    }
    case 'StaInArrayLiteral': {
      this.materialize(st, out);
      const arr = RAW(o[0]), idx = R(o[1]);
      const v = this.pin(this.share(st, this.take(st), out), out);
      if (idx.arrayEnd) { if (arr.k === 'arr') arr.elems.push(v); else if (!this.appendTo(arr, v, out)) out.push({ t: 'expr', e: E.call(E.member(arr, 'push'), [v]) }); }
      else if (arr.k === 'arr' && idx.k === 'lit') { while (arr.elems.length < idx.v) arr.elems.push(null); arr.elems[idx.v] = v; }
      else out.push({ t: 'expr', e: E.assign(E.index(arr, idx), v) });
      st.acc = { e: v, used: true };
      return nextI;
    }
    case 'Inc': { const a = this.take(st); put(a.k === 'lit' && ['number', 'string'].includes(typeof a.v) && !/n$/.test(a.v) ? E.lit(Number(a.v) + 1) : a.arrayEnd ? a : { ...E.bin('+', a, E.lit(1)), step: true }); return nextI; }
    case 'Dec': { const a = this.take(st); put(a.k === 'lit' && ['number', 'string'].includes(typeof a.v) && !/n$/.test(a.v) ? E.lit(Number(a.v) - 1) : { ...E.bin('-', a, E.lit(1)), step: true }); return nextI; }
    case 'Negate': { const a = this.take(st); put(E.un('-', a)); return nextI; }
    case 'BitwiseNot': { const a = this.take(st); put(E.un('~', a)); return nextI; }
    case 'ToBooleanLogicalNot': case 'LogicalNot': { const a = this.take(st); put((a.k === 'arr' && !a.elems.length) ? E.lit(false) : neg(a)); return nextI; }
    case 'TypeOf': { const a = this.take(st); put(E.un('typeof', a)); return nextI; }
    case 'DeletePropertyStrict': case 'DeletePropertySloppy': { const k = this.take(st); put(E.un('delete', E.index(R(o[0]), k))); return nextI; }
    case 'TestNull': { const a = this.take(st); put(E.bin('===', a, E.lit(null))); return nextI; }
    case 'TestUndefined': { const a = this.take(st); put(E.bin('===', a, E.undef())); return nextI; }
    case 'TestUndetectable': { const a = this.take(st); put(E.bin('==', a, E.lit(null))); return nextI; }
    case 'TestTypeOf': { const a = this.take(st); put(E.bin('===', E.un('typeof', a), E.lit(TYPEOF[o[0]] || 'object'))); return nextI; }
    case 'ToBoolean': { const a = st.acc && st.acc.e; if (a && a.k === 'arr' && !a.elems.length) { this.take(st); put(E.lit(true)); }
      // only `!!x` keeps the converted value; a jump tests it either way
      else if (a && !isBoolean(a) && !this.isCond(this.insns[nextI] || ins)) { this.take(st); put(E.un('!', E.un('!', a))); }
      return nextI; }
    case 'ToNumber': { const a = this.take(st); put(E.un('+', a)); return nextI; }
    case 'ToNumeric': { const a = this.take(st); put(a.k === 'lit' && ['number', 'string'].includes(typeof a.v) && !/n$/.test(a.v) ? E.lit(Number(a.v)) : { k: 'tonum', e: a }); return nextI; }
    case 'ToName': return nextI;
    case 'ToString': { const a = this.take(st); put(E.tostr(a)); return nextI; }
    case 'ToObject': { const a = this.take(st); if (o[0] <= -7) this.setReg(st, o[0], a, out); st.acc = { e: a, used: true }; return nextI; }
    case 'GetSuperConstructor': {
      if (this.insns[i + 1]?.name === 'ThrowIfNotSuperConstructor') { const at = this.superCall(i, end, st, out, loop); if (at !== null) return at; }
      st.regs.set(-7 - o[0], E.id('super'));
      return nextI;
    }

    case 'CallProperty': case 'CallAnyReceiver': case 'CallUndefinedReceiver': case 'CallWithSpread': {
      const callee = R(o[0]); const list = this.regList(st, o[1], o[2], out);
      return this.finishCall(callee, n === 'CallUndefinedReceiver' ? null : list[0], n === 'CallUndefinedReceiver' ? list : list.slice(1), n === 'CallWithSpread', st, out, nextI);
    }
    case 'CallProperty0': return this.finishCall(R(o[0]), R(o[1]), [], false, st, out, nextI);
    case 'CallProperty1': return this.finishCall(R(o[0]), R(o[1]), [R(o[2])], false, st, out, nextI);
    case 'CallProperty2': return this.finishCall(R(o[0]), R(o[1]), [R(o[2]), R(o[3])], false, st, out, nextI);
    case 'CallUndefinedReceiver0': return this.finishCall(R(o[0]), null, [], false, st, out, nextI);
    case 'CallUndefinedReceiver1': return this.finishCall(R(o[0]), null, [R(o[1])], false, st, out, nextI);
    case 'CallUndefinedReceiver2': return this.finishCall(R(o[0]), null, [R(o[1]), R(o[2])], false, st, out, nextI);
    case 'Construct': case 'ConstructWithSpread': {
      let args = this.regList(st, o[1], o[2], out);
      if (n === 'ConstructWithSpread' && args.length) args[args.length - 1] = E.spread(args[args.length - 1]);
      this.flush(st, out);
      const ctor = R(o[0]);
      put(ctor.k === 'id' && ctor.name === 'super' ? E.call(ctor, args) : E.new_(ctor, args));
      return nextI;
    }
    case 'CallRuntime': case 'CallRuntimeForPair': {
      const args = this.regList(st, o[1], o[2], out);
      this.flush(st, out);
      const rt = this.runtimeName(o[0]);
      if (rt === 'DefineGetterPropertyUnchecked' || rt === 'DefineSetterPropertyUnchecked' || rt === 'DefineAccessorPropertyUnchecked') {
        this.flush(st, out);
        const [get, set] = rt[6] === 'G' ? [args[2], null] : rt[6] === 'S' ? [null, args[2]] : [args[2], args[3]];
        this.defineAccessor(args[0], args[1], get, set, out);
        return nextI;
      }
      if (rt === 'InternalSetPrototype') {
        this.flush(st, out);
        const obj = this.literalTarget(args[0], out);
        if (obj) obj.props.push({ key: '__proto__', value: this.pin(args[1], out), kind: 'init', computed: false });
        else out.push({ t: 'expr', e: E.call(E.member(E.id('Object'), 'setPrototypeOf'), args) });
        return nextI;
      }
      if (rt === 'CreatePrivateAccessors') { put({ k: 'accpair', fns: args.map(a => (a.k === 'fn' ? a : this.takeFn(a, out))).filter(Boolean) }); return nextI; }
      if (rt === 'LoadPrivateGetter' || rt === 'LoadPrivateSetter') { put({ k: 'privacc', name: args[0].prop, setter: rt === 'LoadPrivateSetter' }); return nextI; }
      if (rt === 'NewTypeError') { put(E.new_(E.id('TypeError'), [E.lit('invalid receiver for a private member of ' + (args[1]?.v ?? 'the class'))])); return nextI; }
      if (/^CreatePrivate/.test(rt || '')) { put({ k: 'raw', text: '/*private name*/' }); return nextI; }
      if (/^Throw/.test(rt || '')) {
        this.flush(st, out);
        out.push({ t: 'throw', e: E.new_(E.id('TypeError'), [E.lit(rt.slice(5).replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase())]) });
        return nextI;
      }
      if ((args[0]?.k === 'classdesc' || (o[0] >= 41 && o[0] <= 50)) && args.length >= 3) {
        const cls = this.buildClass(args, st, out);
        if (cls) { this.flush(st, out); st.acc = { e: cls, used: true }; return nextI; }
      }
      // DefineAccessorPropertyUnchecked(obj, name, getter, setter, attributes)
      const isNull = (a) => a.k === 'lit' && a.v === null;
      if (args.length === 5 && args[1].k === 'lit' && args[4].k === 'lit' && !(isNull(args[2]) && isNull(args[3]))) {
        const props = [];
        if (!isNull(args[2])) props.push({ key: 'get', value: args[2], kind: 'init' });
        if (!isNull(args[3])) props.push({ key: 'set', value: args[3], kind: 'init' });
        props.push({ key: 'enumerable', value: E.lit(true), kind: 'init' }, { key: 'configurable', value: E.lit(true), kind: 'init' });
        this.flush(st, out);
        out.push({ t: 'expr', e: E.call(E.member(E.id('Object'), 'defineProperty'), [args[0], args[1], E.obj(props)]) });
        return nextI;
      }
      put(E.call(E.id('%Runtime' + o[0]), args));
      return nextI;
    }
    case 'FindNonDefaultConstructorOrConstruct': { const at = this.superCall(i, end, st, out, loop); return at !== null ? at : nextI; }
    case 'ConstructForwardAllArgs': this.flush(st, out); out.push({ t: 'expr', e: E.call(E.id('super'), [E.spread(E.id('arguments'))]) }); st.acc = null; return nextI;
    case 'CallJSRuntime': {
      const args = this.regList(st, o[1], o[2], out);
      if (this.prog.retCode === 0xae && o[0] === 8) { // reflect_apply
        return this.finishCall(args[0], args[1], this.takeArray(args[2], out)?.elems ?? [E.spread(args[2])], false, st, out, nextI);
      }
      if (this.prog.retCode === 0xae && o[0] === 9) { // reflect_construct
        const list = this.takeArray(args[1], out)?.elems ?? [E.spread(args[1])];
        put(args[0].k === 'id' && args[0].name === 'super' ? E.call(args[0], list) : args[2] === undefined || sameExpr(args[0], args[2]) ? E.new_(args[0], list) : E.call(E.member(E.id('Reflect'), 'construct'), args));
        return nextI;
      }
      put(E.call(E.id('%JSRuntime' + o[0]), args));
      return nextI;
    }
    case 'InvokeIntrinsic': {
      const args = this.regList(st, o[1], o[2], out);
      const id = this.prog.retCode <= 0xae ? ({ 0: 0, 1: 0, 2: 1, 3: 2, 4: 3, 11: 9, 14: 12 }[o[0]] ?? o[0]) : o[0];
      if (this.prog.retCode === 0xae) { // V8 12.4 numbering
        const suspend = (kind, e) => { this.flush(st, out); st.acc = null; st.susp = { kind, e }; return nextI; };
        if (o[0] === 10) return suspend('start');
        if (o[0] === 16) return suspend('yield', args[0]);
        if (o[0] === 9) return suspend('yield', args[1]);
        if (o[0] === 5 || o[0] === 6) return suspend('await', args[1]);
        if (o[0] === 7) { put({ k: 'raw', text: '/*reject*/', reject: true }); return nextI; }
        if (o[0] === 8) { put(args[1]); return nextI; }
        if (o[0] === 12) { st.acc = null; return nextI; }
        if (o[0] === 15 && args.length > 1) {
          const keys = args.slice(1).map((_, k) => `[k${k}]: _${k}`).join(', ');
          const params = args.slice(1).map((_, k) => `k${k}`).join(', ');
          put(E.call(E.raw(`((o, ${params}) => { const { ${keys}, ...rest } = o; return rest; })`), args)); return nextI;
        }
      }
      switch (id) {
        case 1: put({ k: 'raw', text: '/*async-state*/' }); return nextI;
        case 0:
          if (this.prog.retCode === 0xae) { this.flush(st, out); st.acc = null; st.susp = { kind: 'await', e: args[1] }; return nextI; }
          put(E.await_(args[1])); return nextI;
        case 3: put(args[1]); return nextI;
        case 2: put({ k: 'raw', text: '/*reject*/', reject: true }); return nextI;
        case 9: put(E.lit(0)); return nextI;
        case 12: {
          const obj = this.literalTarget(args[0], out);
          this.flush(st, out);
          if (obj) obj.props.push({ kind: 'spread', value: this.pin(args[1], out) });
          else out.push({ t: 'expr', e: E.call(E.member(E.id('Object'), 'assign'), args) });
          st.acc = { e: args[0], used: true };
          return nextI;
        }
      }
      put(E.call(E.id('%Intrinsic' + o[0]), args)); return nextI;
    }

    case 'CreateClosure': put(this.constExpr(this.poolv(o[0]), st)); {
      const e = st.acc.e;
      return nextI;
    }
    case 'CreateObjectLiteral': if (this.poolv(o[0]).ref) { put(E.obj([])); return nextI; } // the shared empty description
      put(this.fresh(this.constExpr(this.poolv(o[0]), st))); return nextI;
    case 'CreateEmptyObjectLiteral': put(E.obj([])); return nextI;
    case 'CreateArrayLiteral': if (this.poolv(o[0]).ref) { put(E.arr([])); return nextI; }
      put(this.fresh(this.constExpr(this.poolv(o[0]), st))); return nextI;
    case 'CreateEmptyArrayLiteral': put(E.arr([])); return nextI;
    case 'CreateArrayFromIterable': { const a = this.take(st); put(E.arr([E.spread(a)])); return nextI; }
    case 'CloneObject': put(E.obj([{ kind: 'spread', value: R(o[0]) }])); return nextI;
    case 'CreateRegExpLiteral': {
      const pat = this.keyOf(this.poolv(o[0]));
      let fl = '';
      for (const c of 'dgimsuvy') if (o[2] & RX[c]) fl += c;
      put(E.regexp(pat, fl)); return nextI;
    }
    case 'GetTemplateObject': {
      const pv = this.poolv(o[0]);
      const rawArrObj = pv && pv.obj && pv.obj.words[1]?.t === 'obj' ? this.prog.h.objs[pv.obj.words[1].id] : null;
      if (rawArrObj && rawArrObj.words.length >= 3) {
        const raw = [];
        const count = this.prog.val(rawArrObj.words[1]).value;
        for (let k = 0; k < count; k++) { const sv = this.prog.val(rawArrObj.words[2 + k]); if (sv.kind === 'str') raw.push(sv.value); }
        if (raw.length === count) { put({ k: 'tmplobj', raw }); return nextI; }
      }
      put(E.raw('/*template-object*/'));
      return nextI;
    }

    case 'CreateFunctionContext': case 'CreateFunctionContextWithCells': case 'CreateBlockContext': {
      const sv = this.poolv(o[0]);
      const isFnCtx = n === 'CreateFunctionContext' || n === 'CreateFunctionContextWithCells';
      const sc = sv.kind === 'scope' ? this.prog.scope(sv.obj) : (isFnCtx ? this.sfi.scope : null);
      this.flush(st, out);
      const ctx = { k: 'raw', text: '/*ctx*/', chain: [sc || { names: [], extSlot: 0 }, ...st.chain] };
      st.acc = { e: ctx, used: true };
      if (sc) this.declScope(sc, out, isFnCtx, st.chain);
      return nextI;
    }
    case 'CreateCatchContext': {
      const sv = this.poolv(o[1]);
      const sc = sv.kind === 'scope' ? this.prog.scope(sv.obj) : { names: ['e'], extSlot: 0, modes: ['let'] };
      if (!sc.names[0] || sc.names[0][0] === '.') sc.names[0] = this.newVar('c'); // `catch ({ message })` has no name of its own
      { const ex = R(o[0]); if (this.catchState && ex === this.catchState.exc) { ex.name = sc.names[0] || 'e'; this.catchState.param = ex.name; } }
      this.flush(st, out);
      st.acc = { e: { k: 'raw', text: '/*catchctx*/', chain: [sc, ...st.chain], catchVar: sc.names[0] }, used: true };
      return nextI;
    }
    case 'CreateWithContext': {
      const sv = this.poolv(o[1]);
      const sc = sv.kind === 'scope' ? this.prog.scope(sv.obj) : { names: [], extSlot: 0 };
      this.flush(st, out);
      st.acc = { e: { k: 'raw', text: '/*withctx*/', chain: [sc, ...st.chain], withObj: R(o[0]) }, used: true };
      return nextI;
    }
    case 'PushContext': {
      const a = st.acc && st.acc.e;
      st.ctxRegs.set(-7 - o[0], st.chain);
      if (a && a.chain) st.chain = a.chain;
      return nextI;
    }
    case 'PopContext': {
      const c = st.ctxRegs.get(-7 - o[0]);
      st.chain = c || st.chain.slice(1);
      return nextI;
    }
    case 'CreateMappedArguments': case 'CreateUnmappedArguments': put(E.id('arguments')); return nextI;
    case 'CreateRestParameter': { const n = '__p' + this.paramNames.length; this.paramNames.push('...' + n); put(E.id(n)); return nextI; }

    case 'ThrowReferenceErrorIfHole':
      if (st.acc?.e.k === 'hole') { out.push({ t: 'throw', e: E.new_(E.id('ReferenceError'), [E.lit("Cannot access '" + this.poolv(o[0]).value + "' before initialization")]) }); return nextI; }
      // falls through
    case 'ThrowSuperNotCalledIfHole': case 'ThrowSuperAlreadyCalledIfNotHole': case 'ThrowIfNotSuperConstructor':
    case 'IncBlockCounter': case 'SetPendingMessage': case 'Wide': case 'ExtraWide': return nextI;
    case 'Debugger': out.push({ t: 'expr', e: E.raw('debugger') }); return nextI;
    case 'Return': { const e = this.take(st); out.push({ t: 'return', e: e.k === 'undef' ? null : e }); return nextI; }
    case 'Throw': case 'ReThrow': { const e = this.take(st); out.push({ t: 'throw', e }); return nextI; }
    case 'Abort': out.push({ t: 'comment', text: 'abort' }); return nextI;

    case 'ForInContinue': return this.insns[i + 1]?.name.startsWith('JumpIfFalse') ? i + 2 : nextI; // loop exit is implicit in for-in
    case 'ForInEnumerate': { const e = R(o[0]); this.forinSource = e; this.flush(st, out); st.acc = { e: { k: 'raw', text: '/*forin*/', forinObj: e }, used: true }; return nextI; }
    case 'ForInPrepare': { const a = this.take(st); for (let j = 0; j < 3; j++) st.regs.set(-7 - (o[0] - j), { k: 'raw', text: '/*forin-state*/', forinObj: a.forinObj || a }); return nextI; }
    case 'ForInNext': {
      const objE = R(o[0]);
      let fo = (st.regs.get(-7 - o[2]) || {}).forinObj || objE;
      if (fo.k === 'undef' && this.forinSource) fo = this.forinSource;
      const key = st.forinKey || (st.forinKey = this.newVar('k'));
      this.flush(st, out);
      if (loop && !loop.forin) loop.forin = { key, obj: fo };
      st.acc = { e: E.id(key), used: false, forinKey: key, forinObj: fo };
      return nextI;
    }
    case 'ForInStep': return nextI;
    case 'GetIterator': {
      const obj = R(o[0]);
      { const at = this.matchSpread(i, obj, st, out) ?? this.matchYieldStar(i, obj, st, out); if (at !== null) return at; }
      { const fo = this.matchForOf(ins, i, obj); if (fo) { st.forOf = fo; this.flush(st, out); st.acc = null; return this.idxAt(fo.H); } }
      { const ad = this.matchArrayDestruct(ins, i, obj, st, out); if (ad !== null) return ad; }
      this.flush(st, out);
      st.acc = { e: E.call(E.index(obj, E.raw('Symbol.iterator')), [], obj), used: false };
      return nextI;
    }
    case 'Jump': case 'JumpConstant': case 'JumpLoop':
      return this.doJump(ins, i, end, st, out, loop);
    case 'SwitchOnSmiNoFeedback': { out.push({ t: 'comment', text: 'switch-table' }); return nextI; }
    case 'SwitchOnGeneratorState': case 'ResumeGenerator': return nextI;
    case 'SuspendGenerator': return st.susp ? this.doSuspend(i, st, out) : nextI;
  }
  // `for (k in x)` is guarded by a null check the loop itself already implies; keep acc for ToObject
  if (/^JumpIfUndefinedOrNull/.test(n) && this.insns[i + 1]?.name === 'ToObject' && this.insns[i + 2]?.name === 'ForInEnumerate') return nextI;
  if (this.isCond(ins)) return this.doCond(ins, i, end, st, out, loop, ifctx);
  out.push({ t: 'comment', text: 'unsupported ' + n + ' ' + o.join(',') });
  return nextI;
};

/** `super(...)` in a derived constructor: from the lookup of the parent up to the store to `this`. */
P.superCall = function (i, end, st, out, loop) {
  const q = this.insns;
  const viaReflect = (x) => x.name === 'CallJSRuntime' && x.ops[0] === 9 && this.prog.retCode === 0xae; // reflect_construct(parent, args, new.target)
  let call = -1, store = -1;
  for (let k = i + 1; k < Math.min(q.length, i + 24); k++) {
    if (call < 0 && (/^Construct(WithSpread)?$/.test(q[k].name) || viaReflect(q[k]))) call = k;
    if (call >= 0 && q[k].name === 'Mov' && q[k].ops[1] === 2) { store = k; break; }
  }
  if (store < 0) return null;
  for (let k = i + 1; k < call; k++) if (q[k].name === 'Mov') this.step(q[k], k, end, st, out, loop); // arguments moved into place
  this.curI = call;
  let args;
  if (viaReflect(q[call])) {
    const list = this.regExpr(st, q[call].ops[1] - 1);
    args = this.takeArray(list, out)?.elems ?? [E.spread(list)];
  } else {
    args = this.regList(st, q[call].ops[1], q[call].ops[2]);
    if (q[call].name === 'ConstructWithSpread') args.push(E.spread(args.pop()));
  }
  this.flush(st, out);
  out.push({ t: 'expr', e: E.call(E.id('super'), args) });
  st.acc = null;
  return store + 1;
};
P.defineProp = function (target, key, kexpr, v, out) {
  if (kexpr?.k === 'id' && kexpr.name === '.brand') return; // marks an object that has the class's private methods
  if (/^Class(MembersInit|StaticInit)$/.test(this.sfi.kind) && target.k === 'id' && target.name === 'this') {
    if (kexpr?.k === 'id' && kexpr.name[0] === '.' && !kexpr.computedField) return; // private-method brand
    if (kexpr?.k === 'id' && kexpr.name[0] === '#') { key = kexpr.name; kexpr = null; }
    out.push({ t: 'field', key: key ?? kexpr, e: v });
    return;
  }
  if (key === null) {
    kexpr = this.pin(kexpr, out);
    if (kexpr.k === 'lit' && typeof kexpr.v === 'string' && kexpr.v !== '__proto__') key = kexpr.v;
  }
  const obj = this.literalTarget(target, out);
  if (obj) {
    if (key !== null) {
      const p = obj.props.find(x => x.kind === 'pending' && x.key === key);
      if (p) { p.value = v; p.kind = 'init'; return; }
      obj.props.push({ key, value: v, kind: 'init', computed: false });
    } else obj.props.push({ key: kexpr, value: v, kind: 'init', computed: true });
    return;
  }
  if (this.appendProp(target, key, key === null ? kexpr : null, v, out)) return;
  out.push({ t: 'expr', e: E.call(E.member(E.id('Object'), 'defineProperty'), [target, key !== null ? E.lit(key) : kexpr, E.obj([{ key: 'value', value: v, kind: 'init' }, { key: 'enumerable', value: E.lit(true), kind: 'init' }, { key: 'writable', value: E.lit(true), kind: 'init' }, { key: 'configurable', value: E.lit(true), kind: 'init' }])]) });
};
P.finishCall = function (callee, recv, args, spreadLast, st, out, nextI) {
  {
    const f = callee.k === 'id' ? this.tempDefs.get(callee.name) : callee;
    const cls = f?.k === 'fn' && f.info.kind === 'ClassStaticInit' && recv ? this.classOf(recv) : null;
    if (cls) { this.takeFn(callee, out); cls.info.staticInit = f.info; st.acc = null; return nextI; }
  }
  this.flush(st, out);
  if (callee.k === 'privacc') { // obj.#accessor
    const place = E.member(recv, callee.name);
    if (!callee.setter) { this.put(st, place, out); return nextI; }
    out.push({ t: 'expr', e: E.assign(place, args[0]) });
    return nextI;
  }
  if (callee.slot && recv) { this.put(st, E.call(E.member(recv, callee.prop), spreadLast ? args.slice(0, -1).concat([E.spread(args[args.length - 1])]) : args), out); return nextI; }
  if (spreadLast && args.length) args = args.slice(0, -1).concat([E.spread(args[args.length - 1])]);
  let e;
  if (args[0]?.k === 'tmplobj') { this.put(st, { k: 'tagged', fn: callee, raw: args[0].raw, args: args.slice(1) }, out); return nextI; }
  const def = callee.k === 'id' ? this.tempDefs.get(callee.name) : callee;
  const shape = def && (def.k === 'member' || def.k === 'index') ? def : null;
  if (!recv || recv.k === 'undef' || (recv.k === 'id' && recv.name === 'undefined')) e = { ...E.call(callee, args), bare: true };
  else if (shape && sameExpr(shape.obj, recv)) e = E.call(callee, args, callee === def ? undefined : recv); // printed as callee.call(recv) unless the member is inlined
  else e = E.call(E.member(callee, 'call'), [recv, ...args]);
  this.put(st, e, out);
  return nextI;
};
P.declScope = function (sc, out, isFn, chain) {
  if (sc.type === 'class') return; // its bindings are the class name and private names
  // V8 scopes become one JavaScript block here, so an inner name that hides an outer one needs its own
  if (!isFn && sc.owner !== this) {
    sc.owner = this;
    const taken = (n) => chain.some(o => o.names.includes(n)) || this.paramNames.includes(n) || this.scopeNames?.has(n);
    sc.names = sc.names.map(n => { let m = n; for (let k = 2; n && taken(m); k++) m = n + '_' + k; return m; });
  }
  sc.names.forEach(n => (this.scopeNames = this.scopeNames || new Set()).add(n));
  const by = {};
  sc.names.forEach((nm, i) => { if (nm && nm[0] !== '.' && nm[0] !== '#') (by[sc.modes[i] || 'let'] = by[sc.modes[i] || 'let'] || []).push(nm); });
  for (const k of Object.keys(by)) out.push({ t: 'decl', kind: k, names: by[k], fnScope: isFn });
};
P.privateMember = function (key, fn) {
  fn.info.directive = false;
  return { key, computed: false, static: /^Static/.test(fn.info.kind), fn };
};
P.buildClass = function (args, st, out) {
  const val = (a) => (a && a.k === 'id' && this.tempDefs.has(a.name)) ? this.tempDefs.get(a.name) : a;
  const cb = val(args[0]), ctor = val(args[1]);
  const sup = args[2] && args[2].k !== 'hole' ? args[2] : null;
  if (!cb || cb.k !== 'classdesc' || !ctor || ctor.k !== 'fn') return null;
  const methods = [];
  const addMember = (keyWord, valueWord, isStatic) => {
    const kv = this.prog.val(keyWord), v = this.prog.val(valueWord);
    if (kv.kind !== 'str' && kv.kind !== 'smi') return;
    const add = (x) => { const f = x.kind === 'smi' && x.value >= 3 ? val(args[x.value]) : null; if (f?.k === 'fn') methods.push({ idx: x.value, key: String(kv.value), computed: false, static: isStatic, fn: f }); };
    if (v.obj?.size === 3) { add(this.prog.val(v.obj.words[1])); add(this.prog.val(v.obj.words[2])); } else add(v); // accessor pair
  };
  // members are (key, details, value) descriptors, or a (key, value, details) dictionary once a key is computed
  const scanMembers = (d, isStatic) => {
    const n = smiOf(d.words[1]), cap = smiOf(d.words[4]);
    const isDict = d.words[1]?.t === 'raw' && d.words[1].lo === 0 && n === d.size - 2 && [4, 6].some(h => n === h + 3 * cap);
    if (isDict) for (let p = d.size - 3 * cap; p + 2 < d.size; p += 3) addMember(d.words[p], d.words[p + 1], isStatic);
    else for (let p = 3; p + 2 < d.words.length; p += 3) addMember(d.words[p], d.words[p + 2], isStatic);
  };
  const smiOf = (w) => (w?.t === 'raw' ? this.prog.val(w).value : -1);
  const scanDesc = (w, isStatic) => {
    if (!w || w.t !== 'obj') return;
    const d = this.prog.h.objs[w.id];
    if (this.prog.h.W === 8 && this.prog.retCode === 0xae) return scanMembers(d, isStatic);
    const p0 = this.prog.h.W === 8 ? 3 : 4;
    for (let p = p0; p + 2 < d.words.length; p += 3) {
      const kv = this.prog.val(d.words[p]);
      if (kv.kind !== 'str' || ['constructor', 'length', 'name', 'prototype'].includes(kv.value)) continue;
      const v1 = this.prog.val(d.words[p + 1]), v2 = this.prog.val(d.words[p + 2]);
      if (v2.obj && v2.obj.size === 3) {
        for (const w of [v2.obj.words[1], v2.obj.words[2]]) {
          const av = this.prog.val(w);
          if (av.kind === 'smi' && av.value >= 3 && av.value < args.length && val(args[av.value])?.k === 'fn') {
            methods.push({ idx: av.value, key: kv.value, computed: false, static: isStatic, fn: val(args[av.value]) });
          }
        }
        continue;
      }
      const idx = (v2.kind === 'smi' && v2.value >= 3 && v2.value < args.length && val(args[v2.value])?.k === 'fn') ? v2.value
                : (v1.kind === 'smi' && v1.value >= 3 && v1.value < args.length && val(args[v1.value])?.k === 'fn') ? v1.value : -1;
      if (idx >= 3) methods.push({ idx, key: kv.value, computed: false, static: isStatic, fn: val(args[idx]) });
    }
  };
  const scanComp = (w, isStatic) => {
    if (!w || w.t !== 'obj') return;
    const c = this.prog.h.objs[w.id];
    for (let p = 2; p < c.words.length; p++) {
      const idx = (c.words[p].v | 0) >> 3;
      if (idx >= 3 && idx + 1 < args.length && val(args[idx + 1])?.k === 'fn') {
        const kExpr = val(args[idx]);
        const unlit = kExpr && kExpr.k === 'lit' && typeof kExpr.v === 'string';
        methods.push({ idx, key: unlit ? kExpr.v : args[idx], computed: !unlit, static: isStatic, fn: val(args[idx + 1]) });
      }
    }
  };
  const cs = cb.obj.size === 9 ? 1 : 0;
  scanDesc(cb.obj.words[2 + cs], true);
  scanDesc(cb.obj.words[5 + cs], false);
  if (this.prog.h.W === 8 && this.prog.retCode === 0xae) { // members with integer keys
    for (const [w, isStatic] of [[cb.obj.words[3], true], [cb.obj.words[6], false]]) if (w?.t === 'obj') scanMembers(this.prog.h.objs[w.id], isStatic);
  }
  scanComp(cb.obj.words[4 + cs], true);
  scanComp(cb.obj.words[7 + cs], false);
  methods.sort((a, b) => a.idx - b.idx);
  methods.push(...(this.fieldKeys || []));
  this.fieldKeys = null;
  const b = ctor.info.body;
  if (b.length && b[b.length - 1].t === 'return' && b[b.length - 1].e && b[b.length - 1].e.k === 'id' && b[b.length - 1].e.name === 'this') b.pop();
  const ctorIdx = args[1] && args[1].k === 'id' ? out.findIndex(s => s.t === 'var' && s.name === args[1].name) : -1;
  if (ctorIdx >= 0) {
    const sub = (e, nm, rpl) => {
      if (!e || typeof e !== 'object') return e;
      if (e.k === 'id' && e.name === nm) return rpl;
      if (e.k === 'fn') return e;
      const c = Array.isArray(e) ? e.slice() : { ...e };
      for (const k of Object.keys(c)) {
        if (Array.isArray(c[k])) c[k] = c[k].map(x => sub(x, nm, rpl));
        else if (c[k] && typeof c[k] === 'object') c[k] = sub(c[k], nm, rpl);
      }
      return c;
    };
    for (let j = out.length - 1; j > ctorIdx; j--) {
      const s = out[j];
      if (s.t === 'var' && s.name && s.name[0] === '$') {
        for (const m of methods) if (m.computed && m.key) m.key = sub(m.key, s.name, s.e);
      }
    }
    out.splice(ctorIdx + 1);
  }
  if (/^Default/.test(ctor.info.kind)) { ctor.info.body = []; ctor.info.params = []; }
  for (const f of this.privateFns || []) methods.push(this.privateMember(f.key, f.fn));
  this.privateFns = null;
  for (const f of [ctor, ...methods.map(m => m.fn).filter(Boolean)]) f.info.directive = false; // class code is always strict
  this.builtClass = { scope: st.chain[0], info: ctor.info };
  ctor.info.isClass = true;
  ctor.info.superClass = sup;
  ctor.info.methods = methods;
  return args[1];
};

/** The class expression a register refers to. */
P.classOf = function (e) {
  const c = e.k === 'id' ? this.tempDefs.get(e.name) : e;
  return c?.k === 'fn' && c.info.isClass ? c : null;
};

require('./patterns');
require('./decompile-flow');
