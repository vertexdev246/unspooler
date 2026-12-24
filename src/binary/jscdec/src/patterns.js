'use strict';
/**
 * Recognisers for the fixed instruction sequences V8 emits for spread, array
 * destructuring and generators. Each one matches the whole sequence or nothing.
 */
const { FnDec, hasEffect } = require('./decompile');
const { E } = require('./ast');
const P = FnDec.prototype;

const starOp = (x) => (!x ? null : x.name === 'Star' ? x.ops[0] : /^Star\d+$/.test(x.name) ? -7 - Number(x.name.slice(4)) : null);
const isTrueJump = (x) => !!x && /^JumpIfToBooleanTrue(Constant)?$/.test(x.name);
const TEMP = /^\$[a-z]+\d+$/;

// Runtime function ids are per V8 version; these are V8 12.4 (Node 22).
const RUNTIME_V124 = {
  43: 'DefineClass', 206: 'ThrowIteratorResultNotAnObject', 209: 'ThrowPatternAssignmentNonCoercible',
  214: 'ThrowSymbolAsyncIteratorInvalid', 216: 'ThrowThrowMethodMissing', 252: 'DefineAccessorPropertyUnchecked',
  254: 'DefineGetterPropertyUnchecked', 255: 'DefineSetterPropertyUnchecked', 267: 'InternalSetPrototype',
  185: 'NewTypeError', 251: 'CreatePrivateAccessors', 274: 'LoadPrivateGetter', 275: 'LoadPrivateSetter',
  405: 'CreatePrivateNameSymbol', 406: 'CreatePrivateBrandSymbol',
};
P.runtimeName = function (id) { return this.prog.retCode === 0xae ? RUNTIME_V124[id] : undefined; };

P.isPropName = function (ins, name) {
  if (ins?.name !== 'GetNamedProperty') return false;
  const v = this.poolv(ins.ops[1]);
  return v.value === name;
};

/** An expression that gives the same value whenever it is evaluated. */
P.isStable = function (e) {
  if (!e) return true;
  switch (e.k) {
    case 'lit': case 'undef': case 'fn': case 'raw': case 'regexp': return true;
    case 'privacc': return true;
    case 'member': return !!e.slot;
    case 'id': return TEMP.test(e.name) && !this.mutable.has(e.name);
    case 'arr': return e.elems.every(x => this.isStable(x?.k === 'spread' ? x.e : x));
    case 'obj': return e.props.every(p => this.isStable(p.value) && (!p.computed || this.isStable(p.key)));
    default: return false;
  }
};
/** Evaluate `e` now, before anything emitted later, unless waiting makes no difference. */
P.pin = function (e, out) {
  if (this.isStable(e)) return e;
  const n = this.newVar();
  out.push({ t: 'var', kind: 'const', name: n, e });
  this.tempDefs.set(n, e);
  return E.id(n);
};
/** The object literal behind `target`, made the newest statement so that properties can still be added to it. */
P.literalTarget = function (target, out) {
  if (target.k === 'obj') return target;
  if (target.k !== 'id') return null;
  const at = out.findIndex(s => s.t === 'var' && s.name === target.name);
  if (at < 0 || out[at].e?.k !== 'obj' || !this.isStable(out[at].e)) return null;
  const rest = out.slice(at + 1);
  if (out[at].e.props.some(p => p.kind === 'spread') && rest.some(s => s.t !== 'var' || hasEffect(s.e))) return null; // the copy cannot move past these
  const uses = (s) => JSON.stringify(s, (k, v) => (k === 'pos' ? undefined : v)).includes(JSON.stringify(target.name));
  if (out.slice(at + 1).some(uses)) return null;
  const [decl] = out.splice(at, 1);
  out.push(decl);
  return decl.e;
};
/** The closure held by a temp, removed from the statements because its new owner prints it. */
P.takeFn = function (e, out) {
  if (e.k === 'fn') return e;
  if (e.k !== 'id') return null;
  const at = out.findIndex(s => s.t === 'var' && s.name === e.name && s.e?.k === 'fn');
  return at < 0 ? null : out.splice(at, 1)[0].e;
};
P.defineAccessor = function (target, key, getter, setter, out) {
  const fns = [['get', getter], ['set', setter]].filter(([, f]) => f && !(f.k === 'lit' && f.v === null));
  const obj = this.literalTarget(target, out);
  const name = key.k === 'lit' ? key.v : null;
  if (obj && fns.every(([, f]) => f.k === 'fn' || (f.k === 'id' && this.tempDefs.get(f.name)?.k === 'fn'))) {
    const props = fns.map(([kind, f]) => ({ kind, key: name ?? key, computed: name === null, value: this.takeFn(f, out) || this.tempDefs.get(f.name) }));
    const p = name === null ? -1 : obj.props.findIndex(x => x.kind === 'pending' && x.key === name);
    if (p >= 0) { // a getter and setter pair has two placeholders
      obj.props.splice(p, 1, ...props);
      obj.props = obj.props.filter(x => !(x.kind === 'pending' && x.key === name));
    } else obj.props.push(...props);
    return;
  }
  const props = fns.map(([k, value]) => ({ key: k, value, kind: 'init' }));
  props.push({ key: 'enumerable', value: E.lit(true), kind: 'init' }, { key: 'configurable', value: E.lit(true), kind: 'init' });
  out.push({ t: 'expr', e: E.call(E.member(E.id('Object'), 'defineProperty'), [target, key, E.obj(props)]) });
};

/** `[..., ...iterable, ...]`: the loop that appends an iterator's values to an array literal. */
P.matchSpread = function (i, iterable, st, out) {
  const q = this.insns;
  if (starOp(q[i + 1]) === null || !this.isPropName(q[i + 2], 'next') || starOp(q[i + 3]) === null) return null;
  const store = q[i + 11];
  if (!(q[i + 4]?.name === 'CallProperty0' && this.isPropName(q[i + 8], 'done') && isTrueJump(q[i + 9]) && this.isPropName(q[i + 10], 'value') && store?.name === 'StaInArrayLiteral')) return null;
  const jl = q[i + 15];
  if (jl?.name !== 'JumpLoop' || this.jt(jl) !== q[i + 4].off) return null;
  const arr = this.regExpr(st, store.ops[0]);
  this.flush(st, out);
  const item = E.spread(this.pin(iterable, out));
  // the iterable is read now, so the array has to exist now
  if (arr.k === 'arr') {
    arr.elems.push(item);
    const n = this.newVar();
    out.push({ t: 'var', kind: 'const', name: n, e: arr });
    this.tempDefs.set(n, arr);
    for (const [r, x] of st.regs) if (x === arr) st.regs.set(r, E.id(n));
  } else if (!this.appendTo(arr, item, out)) out.push({ t: 'expr', e: E.call(E.member(arr, 'push'), [item]) });
  st.regs.set(-7 - store.ops[1], E.arrayEnd());
  st.acc = null;
  return i + 16;
};

/** Add `item` to the array literal held by temp `arr`, if everything since its declaration only computes `item`. */
P.appendProp = function (obj, key, kexpr, value, out) {
  const at = obj.k === 'id' ? out.findIndex(s => s.t === 'var' && s.name === obj.name && s.e?.k === 'obj') : -1;
  if (at < 0 || (kexpr && !this.isStable(kexpr))) return false;
  const e = this.foldTemps(value, out.slice(at + 1));
  if (!e || JSON.stringify(e).includes(JSON.stringify(obj.name))) return false;
  out[at].e.props.push(kexpr ? { key: kexpr, value: e, kind: 'init', computed: true } : { key, value: e, kind: 'init', computed: false });
  out.length = at + 1;
  return true;
};
P.appendTo = function (arr, item, out) {
  const at = arr.k === 'id' ? out.findIndex(s => s.t === 'var' && s.name === arr.name && s.e?.k === 'arr') : -1;
  const e = at < 0 ? null : this.foldTemps(item, out.slice(at + 1));
  if (!e || JSON.stringify(e).includes(JSON.stringify(arr.name))) return false;
  out[at].e.elems.push(e);
  out.length = at + 1;
  return true;
};
/** The array literal behind `e`, when nothing else needs it: `f(...[a, ...b])` is `f(a, ...b)`. */
P.takeArray = function (e, out) {
  if (e.k === 'arr') return e;
  const last = out[out.length - 1];
  if (e.k !== 'id' || last?.t !== 'var' || last.name !== e.name || last.e?.k !== 'arr') return null;
  out.pop();
  return last.e;
};
/** `const [a, , b = 1, ...c] = iterable` */
P.matchArrayDestruct = function (ins, i, iterable, st, out) {
  const before = new Set(this.doneTry);
  const r = this.arrayDestruct(ins, i, iterable, st, out);
  if (r === null) this.doneTry = before;
  return r;
};
P.arrayDestruct = function (ins, i, iterable, st, out) {
  const q = this.insns;
  if (!(starOp(q[i + 1]) !== null && this.isPropName(q[i + 2], 'next') && starOp(q[i + 3]) !== null && q[i + 4]?.name === 'LdaFalse')) return null;
  const done = starOp(q[i + 5]);
  const h = this.handlers.find(x => x.start > ins.off && x.start < ins.off + 60 && this.parseFinallyPrologue(x.handler));
  if (done === null || !h || this.loopHeads.has(h.start)) return null;
  const pro = this.parseFinallyPrologue(h.handler);
  const disp = this.parseDispatch(pro.fb, pro.tok, pro.exc, pro.msg);
  if (!disp) return null;
  const end = this.at.get(h.end);

  // each element starts with `Ldar done; (Mov...); JumpIfToBooleanTrue; (LdaZero; Star idx;) LdaTrue; Star done`
  const elementAt = (k) => {
    if (!(q[k]?.name === 'Ldar' && q[k].ops[0] === done)) return null;
    let j = k + 1;
    while (q[j]?.name === 'Mov') j++;
    if (!isTrueJump(q[j])) return null;
    const rest = q[j + 1]?.name === 'LdaZero';
    const b = j + (rest ? 3 : 1);
    if (!(q[b]?.name === 'LdaTrue' && starOp(q[b + 1]) === done && q[b + 2]?.name === 'CallProperty0')) return null;
    return { k, jump: j, body: b + 2, skip: this.jt(q[j]), rest };
  };
  const els = [];
  for (let k = this.at.get(h.start); k < end; k++) { const e = elementAt(k); if (e) { els.push(e); k = e.body; } }
  if (!els.length) return null;

  this.doneTry = this.doneTry || new Set();
  this.handlers.filter(x => x.start >= h.start && x.start < disp.cont).forEach(x => this.doneTry.add(x)); // V8's iterator closing, not a try in the source
  const names = [], pat = { defs: {}, rest: -1 }, after = [];
  const s = this.clone(st); s.acc = null;
  const before = [];
  this.walk(h.start, q[els[0].k].off, s, before, null);
  for (let n = 0; n < els.length; n++) {
    const el = els[n];
    const nextOff = n + 1 < els.length ? q[els[n + 1].k].off : h.end;
    for (let m = el.k + 1; m < el.jump; m++) this.step(q[m], m, h.end, s, after, null);
    const val = el.body + 5; // CallProperty0, Star, JumpIfJSReceiver, CallRuntime, GetNamedProperty done, jump
    if (!this.isPropName(q[el.body + 4], 'done') || !isTrueJump(q[val])) return null;
    const name = this.newVar('d');
    let resume;
    if (el.rest) {
      const store = q.slice(val, val + 4).find(x => x.name === 'StaInArrayLiteral');
      if (!store) return null;
      s.regs.set(-7 - store.ops[0], E.id(name));
      s.acc = null;
      pat.rest = names.length;
      resume = el.skip;
    } else if (this.isPropName(q[val + 1], 'value')) {
      const j = q[val + 6];
      if (!j || !/^Jump/.test(j.name)) return null;
      resume = this.jt(j);
      if (/^JumpIfNotUndefined/.test(j.name)) {
        const d = this.clone(s); d.acc = null; const oD = [];
        this.walk(el.skip, resume, d, oD, null);
        // the default may be anything, but it has to fit inside the pattern
        if (!d.acc || oD.length) return null;
        // it can only see earlier elements that are plain bindings of this pattern
        if (after.length && !this.isStable(d.acc.e)) return null;
        pat.defs[names.length] = d.acc.e;
      } else if (!this.isUncond(j)) return null;
      s.acc = { e: E.id(name), used: true };
    } else { // elision
      names.push(null);
      this.walk(el.skip, nextOff, s, after, null);
      continue;
    }
    names.push(name);
    this.walk(resume, nextOff, s, after, null);
  }
  this.flush(st, out);
  out.push(...before);
  out.push({ t: 'var', kind: 'const', name: '[]', e: iterable, destruct: names, pat }, ...after);
  st.regs = s.regs; st.ctxRegs = s.ctxRegs; st.chain = s.chain;
  st.acc = null;
  return this.idxAt(disp.cont);
};

/** Where normal execution continues after `SuspendGenerator` at index i, and where the sent value lands. */
P.resumePoint = function (i) {
  const q = this.insns;
  if (q[i + 1]?.name !== 'ResumeGenerator' || q[i + 3]?.name !== 'InvokeIntrinsic') return null;
  const sent = starOp(q[i + 2]);
  const sw = q[i + 4];
  if (sw?.name === 'SwitchOnSmiNoFeedback') {
    const next = this.switchTargets(sw).find(t => t.value === 0);
    return next ? { sent, next: next.off } : null;
  }
  const j = q[i + 7];
  if (starOp(sw) !== null && q[i + 5]?.name === 'LdaZero' && q[i + 6]?.name === 'TestReferenceEqual' && /^JumpIfTrue/.test(j?.name)) return { sent, next: this.jt(j) };
  return null;
};
P.bindResult = function (op, e, off, st, out) {
  const r = -7 - op;
  if (!this.liveAt(off).has(r)) out.push({ t: 'expr', e });
  else if (this.vars.has(r)) { out.push({ t: 'expr', e: E.assign(E.id(this.vars.get(r)), e) }); st.regs.set(r, E.id(this.vars.get(r))); }
  else {
    const n = this.newVar();
    out.push({ t: 'var', kind: 'const', name: n, e });
    this.tempDefs.set(n, e);
    st.regs.set(r, E.id(n));
  }
  st.acc = null;
};
P.doSuspend = function (i, st, out) {
  const s = st.susp, r = this.resumePoint(i);
  st.susp = null;
  if (!r) { out.push({ t: 'comment', text: 'unsupported suspend point' }); return i + 1; }
  this.flush(st, out);
  if (s.kind === 'start') { st.acc = null; return this.idxAt(r.next); }
  this.bindResult(r.sent, s.kind === 'await' ? E.await_(s.e) : E.yield_(s.e.k === 'undef' ? null : s.e), r.next, st, out);
  return this.idxAt(r.next);
};
/** `yield* iterable` */
P.matchYieldStar = function (i, iterable, st, out) {
  const q = this.insns;
  const mode = starOp(q[i + 7]);
  if (!(this.isPropName(q[i + 2], 'next') && q[i + 4]?.name === 'LdaUndefined' && q[i + 6]?.name === 'LdaZero' && mode !== null && q[i + 8]?.name === 'Ldar' && q[i + 8].ops[0] === mode && q[i + 9]?.name === 'SwitchOnSmiNoFeedback')) return null;
  const jl = this.loopHeads.get(q[i + 8].off);
  const k = jl && this.at.get(jl.off);
  if (!jl || !this.isPropName(q[k + 1], 'value') || q[k + 4]?.name !== 'TestReferenceEqual' || !/^JumpIfFalse/.test(q[k + 5]?.name)) return null;
  const next = this.jt(q[k + 5]);
  this.flush(st, out);
  this.bindResult(starOp(q[k + 2]), E.yield_(iterable, true), next, st, out);
  return this.idxAt(next);
};
/** `for await (x of iterable)` and `yield* iterable` in an async generator: fetch the async iterator, or wrap the sync one. */
P.matchAsyncIteration = function (i, reg, st, out) {
  const q = this.insns;
  let test = i + 1;
  while (q[test]?.name === 'Mov') test++;
  if (!/^JumpIfUndefinedOrNull/.test(q[test]?.name)) return null;
  const sync = this.at.get(this.jt(q[test]));
  const wrap = q.findIndex((x, k) => k > sync && k < sync + 8 && x.name === 'InvokeIntrinsic' && x.ops[0] === 17);
  if (wrap < 0 || !(q[sync]?.name === 'GetNamedProperty' && this.poolv(q[sync].ops[1]).value === 'Symbol.iterator')) return null;
  for (let k = i + 1; k < test; k++) this.step(q[k], k, q[test].off, st, out, null);
  const iterable = this.readReg(st, reg, out);
  const star = this.matchYieldStar(wrap, iterable, st, out);
  if (star !== null) return star;
  const loop = this.matchForOf(q[wrap], wrap, iterable);
  if (!loop) return null;
  this.flush(st, out);
  st.forOf = { ...loop, isAwait: true };
  st.acc = null;
  return this.idxAt(loop.H);
};
module.exports = { TEMP, starOp };
