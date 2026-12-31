/** Lifted functions -> statements, with the traces of the interpreter removed. */
import * as t from "@babel/types";
import { Sym, sym, walk, mapChildren, same } from "../vm/sym.mjs";
import * as opt from "../vm/opt.mjs";
import { optimise } from "../scopevm/lift.mjs";
import { tidy } from "../scopevm/tidy.mjs";
import { CodeGen } from "../vm/codegen.mjs";
import { decideKnown, dropRegions } from "./known.mjs";
import { restyle } from "./restyle.mjs";

const IDENT = /^[A-Za-z_$][\w$]*$/;
const FIELDS = ["obj", "key", "val", "fn"];

function each(fns, f) {
  for (const fn of fns) for (const b of fn.cfg.blocks.values()) {
    for (const s of b.stmts) for (const k of FIELDS) if (s[k] !== undefined) s[k] = f(s[k], fn, b, s);
    for (const k of ["val", "c"]) if (b.term[k] !== undefined) b.term[k] = f(b.term[k], fn, b, null);
  }
}

function sets(fns, f) {
  for (const fn of fns) for (const b of fn.cfg.blocks.values()) b.stmts.forEach((s, i) => { if (s.t === "set") f(s, fn, b, i); });
}

const isGlobalObject = (e) => e instanceof Sym && e.k === "glob" && e.name === "globalThis";
const isVar = (e, v) => e instanceof Sym && e.k === "var" && (v === undefined || e.v === v);
const mentions = (e, v) => { let hit = false; walk(e, (n) => { if ((n.k === "var" && n.v === v) || (n.k === "closure" && n.fn.captured.includes(v)) || (n.k === "assign" && n.v === v)) hit = true; }); return hit; };

/** `globalThis["x"]` -> `x` */
function globals(fns) {
  let changed = false;
  const go = (e) => {
    if (!(e instanceof Sym)) return e;
    e = mapChildren(e, go);
    if (e.k === "member" && isGlobalObject(e.obj) && typeof e.key === "string" && IDENT.test(e.key)) { changed = true; return e.key === "undefined" ? undefined : sym("glob", { name: e.key }); }
    if (e.k === "mcall" && isGlobalObject(e.thisv) && typeof e.key === "string" && IDENT.test(e.key)) { changed = true; return sym("call", { fn: sym("glob", { name: e.key }), thisv: null, args: e.args }); }
    return e;
  };
  each(fns, go);
  return changed;
}

/**
 * Names a compiler looks up globally by mistake: only ever set to `undefined`
 * or to themselves, they read as `undefined`.
 */
function emptyGlobals(fns, reserved) {
  const defs = new Map(), values = new Map();
  sets(fns, (s) => { if (!defs.has(s.dst)) defs.set(s.dst, []); defs.get(s.dst).push(s.val); });
  for (const fn of fns) for (const b of fn.cfg.blocks.values()) for (const s of b.stmts) if (s.t === "setGlobal") {
    if (!values.has(s.name)) values.set(s.name, []);
    values.get(s.name).push(s.val);
  }
  // copies may go round in a circle: a variable already looked at adds nothing
  const empty = (name, e, seen = new Set()) => {
    if (e === undefined) return true;
    if (!(e instanceof Sym)) return false;
    if (e.k === "glob") return e.name === name;
    if (e.k !== "var" || e.v.captured || e.v.param >= 0 || e.v.isArguments || !defs.has(e.v)) return false;
    if (seen.has(e.v)) return true;
    seen.add(e.v);
    return defs.get(e.v).every((d) => empty(name, d, seen));
  };
  const names = new Set([...values].filter(([n, list]) => !(n in globalThis) && !reserved.includes(n) && list.every((e) => empty(n, e))).map(([n]) => n));
  if (!names.size) return false;
  const go = (e) => (!(e instanceof Sym) ? e : e.k === "glob" && names.has(e.name) ? undefined : mapChildren(e, go));
  each(fns, go);
  for (const fn of fns) for (const b of fn.cfg.blocks.values()) b.stmts = b.stmts.filter((s) => !(s.t === "setGlobal" && names.has(s.name)));
  return true;
}

const PURE = new Set(["var", "this", "closure", "glob", "arr", "obj", "bin", "un", "logic", "sel", "regex", "exc"]);
/** cannot run program code (reading a missing global aside) */
const quiet = (e) => { let ok = true; walk(e, (n) => { if (!PURE.has(n.k) || (n.k === "bin" && (n.op === "in" || n.op === "instanceof"))) ok = false; }); return ok; };

/** `v = undefined; … v = x` in a row: the first store is never seen */
function deadStores(fns) {
  let changed = false;
  for (const fn of fns) for (const b of fn.cfg.blocks.values()) {
    if (b.stack.length) continue;
    for (let i = 0; i < b.stmts.length; i++) {
      const s = b.stmts[i];
      if (s.t !== "set" || !s.dst.keep || s.val instanceof Sym) continue;
      for (let j = i + 1; j < b.stmts.length; j++) {
        const n = b.stmts[j];
        if (n.t !== "set") break;
        const reads = (() => { let hit = false; walk(n.val, (x) => { if (x.k === "var" && x.v === s.dst) hit = true; }); return hit; })();
        if (reads || !quiet(n.val)) break;
        if (n.dst === s.dst) { b.stmts.splice(i--, 1); changed = true; break; }
      }
    }
  }
  return changed;
}

/** `v = []; v[v.length] = x; …` -> `v = [x, …]` */
function arrays(fns) {
  let changed = false;
  for (const fn of fns) for (const b of fn.cfg.blocks.values()) {
    for (let i = 0; i + 1 < b.stmts.length; i++) {
      const s = b.stmts[i];
      if (s.t !== "set" || s.dst.captured || s.val?.k !== "arr") continue;
      for (;;) {
        const n = b.stmts[i + 1];
        if (n?.t !== "setProp" || !isVar(n.obj, s.dst) || n.key?.k !== "member" || n.key.key !== "length" || !isVar(n.key.obj, s.dst) || mentions(n.val, s.dst)) break;
        s.val = sym("arr", { elems: [...s.val.elems, n.val] });
        b.stmts.splice(i + 1, 1);
        changed = true;
      }
    }
  }
  return changed;
}

/**
 * The step to the next element, `r = next.call(it); if (r.done) …; x = r.value`,
 * is repeated wherever the source said `continue`: one copy is enough, and
 * makes the loop look like one.
 */
function mergeSteps(fns) {
  for (const fn of fns) {
    const { blocks } = fn.cfg;
    const found = new Map();
    const same2 = (a, b) => a === b || (() => {
      const [x, y] = [blocks.get(a), blocks.get(b)];
      return x.term.t === "ret" && y.term.t === "ret" && !x.stmts.length && !y.stmts.length && same(x.term.val, y.term.val);
    })();
    for (const b of blocks.values()) {
      const s = b.stmts.at(-1);
      const step = s?.t === "set" && !s.dst.captured && s.val;
      if (!step || (step.k !== "call" && step.k !== "mcall") || !isVar(step.thisv) || step.args?.length !== 0 || (step.k === "call" ? !isVar(step.fn) : step.key !== "next")) continue;
      const { t: kind, c, yes, no } = b.term;
      if (kind !== "if" || c?.k !== "member" || c.key !== "done" || !isVar(c.obj, s.dst)) continue;
      const take = blocks.get(no);
      const [first, ...more] = take.stmts;
      if (more.length || take.term.t !== "goto" || first?.t !== "set" || first.val?.k !== "member" || first.val.key !== "value" || !isVar(first.val.obj, s.dst)) continue;
      const it = step.thisv.v;
      if (!found.has(it)) found.set(it, []);
      found.get(it).push({ b, s, yes, no, x: first.dst, to: take.term.to });
    }
    for (const list of found.values()) {
      const [one, ...others] = list;
      if (!others.length || !others.every((o) => o.x === one.x && o.to === one.to && same(o.s.val, one.s.val) && same2(o.yes, one.yes) && o.b.stack.map((f) => f.id).join() === one.b.stack.map((f) => f.id).join())) continue;
      const head = { id: Math.max(...blocks.keys()) + 1, stmts: [one.s], term: one.b.term, stack: one.b.stack };
      blocks.set(head.id, head);
      for (const { b } of list) { b.stmts.pop(); b.term = { t: "goto", to: head.id }; }
    }
    opt.simplifyCfg(fn.cfg);
  }
}

/** blocks that run once, before anything else in their function */
function prefix(fn) {
  const preds = opt.predecessors(fn.cfg);
  const b = fn.cfg.blocks.get(fn.cfg.entry);
  return preds.get(fn.cfg.entry).length ? null : b;
}

/** `v = p` at the start, with the parameter used for nothing else: they are one variable */
function mergeParameters(fns) {
  const uses = new Map();
  each(fns, (e) => { walk(e, (n) => { if (n.k === "var") uses.set(n.v, (uses.get(n.v) ?? 0) + 1); }); return e; });
  const defined = new Set();
  sets(fns, (s) => defined.add(s.dst));
  const to = new Map();
  for (const fn of fns) {
    const b = prefix(fn);
    if (!b || usesArguments(fn)) continue;
    for (let i = 0; i < b.stmts.length; i++) {
      const s = b.stmts[i];
      if (s.t !== "set") break;
      const p = s.val;
      if (isVar(p) && fn.params.includes(p.v) && !to.has(p.v) && uses.get(p.v) === 1 && !defined.has(p.v) && s.dst.fn === fn && s.dst.param < 0 && !s.dst.entryReached &&
        !b.stmts.slice(0, i).some((x) => x.dst === s.dst || FIELDS.some((f) => mentions(x[f], s.dst)))) {
        // the variable takes over the parameter's place
        const at = fn.params.indexOf(p.v);
        to.set(p.v, s.dst);
        s.dst.param = at;
        fn.params[at] = s.dst;
        b.stmts.splice(i--, 1);
      } else if (!quiet(s.val)) break;
    }
  }
  return to.size > 0;
}

function usesArguments(fn) {
  let hit = false;
  each([fn], (e) => { walk(e, (n) => { if (n.k === "var" && n.v.isArguments) hit = true; }); return e; });
  return hit;
}

/** captured variables that are set once, at the start, can be read at any time */
function markStable(fns) {
  const defs = new Map();
  sets(fns, (s) => defs.set(s.dst, (defs.get(s.dst) ?? 0) + 1));
  for (const fn of fns) for (const p of fn.params) defs.set(p, (defs.get(p) ?? 0) + 1);
  const seen = new Set();
  let changed = false;
  const mark = (v) => { if (!v.stable && !v.external && v.captured && defs.get(v) === 1) { v.stable = true; changed = true; } };
  for (const fn of fns) {
    for (const p of fn.params) mark(p);
    const b = prefix(fn);
    if (!b) continue;
    for (const s of b.stmts) {
      const early = new Set();
      for (const f of FIELDS) walk(s[f], (n) => { if (n.k === "var") early.add(n.v); if (n.k === "closure") for (const v of n.fn.captured) if (s.dst !== v) early.add(v); });
      // a function that mentions a later variable cannot run before that one is set unless something calls it
      if (s.t === "set" && s.dst.fn === fn && !seen.has(s.dst)) mark(s.dst);
      for (const v of early) if (FIELDS.some((f) => { let direct = false; walk(s[f], (n) => { if (n.k === "var" && n.v === v) direct = true; }); return direct; })) seen.add(v);
    }
  }
  return changed;
}

const ARITH = new Set(["-", "*", "/", "%", "**", "&", "|", "^", "<<", ">>", ">>>"]);
/** variables that always hold a number need no conversion */
function numbers(fns) {
  const defs = new Map();
  sets(fns, (s) => { if (!defs.has(s.dst)) defs.set(s.dst, []); defs.get(s.dst).push(s.val); });
  each(fns, (e) => { walk(e, (n) => { if (n.k === "assign") { if (!defs.has(n.v)) defs.set(n.v, []); defs.get(n.v).push(n.val); } }); return e; });
  const good = new Set([...defs.keys()].filter((v) => v.param < 0 && !v.entryReached && !v.isArguments));
  const numeric = (e) => {
    if (!(e instanceof Sym)) return typeof e === "number";
    if (e.k === "var") return good.has(e.v);
    if (e.k === "assign") return numeric(e.val);
    if (e.k === "un") return e.op === "+" || (e.op === "-" && numeric(e.a));
    if (e.k === "sel") return numeric(e.a) && numeric(e.b);
    if (e.k !== "bin") return false;
    if (e.op === "+") return numeric(e.a) && numeric(e.b);
    return e.op === ">>>" || (ARITH.has(e.op) && (numeric(e.a) || numeric(e.b)));
  };
  for (let again = true; again; ) {
    again = false;
    for (const v of good) if (!defs.get(v).every(numeric)) { good.delete(v); again = true; }
  }
  let changed = false;
  const go = (e) => {
    if (!(e instanceof Sym)) return e;
    e = mapChildren(e, go);
    if (e.k === "un" && e.op === "+" && numeric(e.a)) { changed = true; return e.a; }
    return e;
  };
  each(fns, go);
  return changed;
}

const sameStatement = (a, b) => a.t === b.t && a.dst === b.dst && a.name === b.name && FIELDS.every((f) => same(a[f], b[f]));
const hasClosure = (s) => { let hit = false; for (const f of FIELDS) walk(s[f], (n) => { if (n.k === "closure") hit = true; }); return hit; };

/** statements every way into a block ends with belong to that block */
function sinkTails(fns) {
  let changed = false;
  for (const fn of fns) {
    const { blocks } = fn.cfg;
    const preds = opt.predecessors(fn.cfg);
    const handlers = new Set([...blocks.values()].flatMap((b) => b.stack.map((f) => f.catch)));
    for (const [id, b] of blocks) {
      const from = [...new Set(preds.get(id))].map((p) => blocks.get(p));
      if (from.length < 2 || id === fn.cfg.entry || handlers.has(id) || from.includes(b)) continue;
      const region = b.stack.map((f) => f.id).join();
      if (!from.every((p) => p.term.t === "goto" && p.stack.map((f) => f.id).join() === region)) continue;
      for (;;) {
        const s = from[0].stmts.at(-1);
        if (!s || hasClosure(s) || !from.every((p) => p.stmts.length && sameStatement(p.stmts.at(-1), s))) break;
        for (const p of from) p.stmts.pop();
        b.stmts.unshift(s);
        changed = true;
      }
    }
    // the same code reached in two places
    const byText = new Map();
    for (const [id, b] of blocks) {
      if (handlers.has(id) || (b.term.t !== "ret" && b.term.t !== "thr" && b.term.t !== "goto") || b.stmts.some(hasClosure) || b.stmts.length > 40) continue;
      const list = byText.get(b.term.t + b.stmts.length) ?? byText.set(b.term.t + b.stmts.length, []).get(b.term.t + b.stmts.length);
      const twin = list.find(([, x]) => x.stack.map((f) => f.id).join() === b.stack.map((f) => f.id).join() && x.term.to === b.term.to && same(x.term.val, b.term.val) && x.stmts.every((s, i) => sameStatement(s, b.stmts[i])));
      if (!twin) { list.push([id, b]); continue; }
      if (!b.stmts.length || id === fn.cfg.entry) continue;
      b.stmts = [];
      b.term = { t: "goto", to: twin[0] };
      changed = true;
    }
    if (changed) opt.simplifyCfg(fn.cfg);
  }
  return changed;
}

/** a handler that is also reached by a jump, as after a `throw` in its own `try`, gets an entrance of its own */
function separateHandlers(fns) {
  for (const fn of fns) {
    const { blocks } = fn.cfg;
    let next = Math.max(...blocks.keys()) + 1;
    const preds = opt.predecessors(fn.cfg);
    for (const b of [...blocks.values()]) {
      const { handler } = b.term;
      if (b.term.t !== "try" || preds.get(handler).length < 2) continue;
      const entrance = { id: next++, stmts: [], term: { t: "goto", to: handler }, stack: blocks.get(handler).stack };
      blocks.set(entrance.id, entrance);
      b.term.handler = entrance.id;
    }
  }
}

/** @returns {{params: object[], body: object[]}} of the first function */
export function polishFunction(fns, reserved = [], deep = false) {
  for (let round = 0; round < 20; round++) {
    markStable(fns);
    optimise(fns);
    let changed = globals(fns);
    changed = emptyGlobals(fns, reserved) || changed;
    changed = deadStores(fns) || changed;
    changed = arrays(fns) || changed;
    changed = mergeParameters(fns) || changed;
    changed = numbers(fns) || changed;
    changed = sinkTails(fns) || changed;
    changed = markStable(fns) || changed;
    if (deep) changed = [decideKnown(fns), dropRegions(fns)].some(Boolean) || changed;
    if (!changed) break;
  }
  mergeSteps(fns);
  separateHandlers(fns);
  const names = new Set(["undefined", "arguments", "Object", "NaN", "Infinity", ...reserved]);
  each(fns, (e) => { walk(e, (n) => { if (n.k === "glob") names.add(n.name); }); return e; });
  for (const fn of fns) for (const b of fn.cfg.blocks.values()) for (const s of b.stmts) if (s.t === "setGlobal") names.add(s.name);
  const { params, body } = new CodeGen(names).body(fns[0]);
  return { params, body: restyle(tidy(body)) };
}

export function polish(fns, reserved = [], deep = false) {
  const { body } = polishFunction(fns, reserved, deep);
  const returns = body.some(hasReturn);
  return returns ? [t.expressionStatement(t.callExpression(t.functionExpression(null, [], t.blockStatement(body)), []))] : body;
}

function hasReturn(n) {
  if (n.type === "ReturnStatement") return true;
  if (t.isFunction(n)) return false;
  return (t.VISITOR_KEYS[n.type] ?? []).some((k) => (Array.isArray(n[k]) ? n[k] : [n[k]]).some((c) => c && hasReturn(c)));
}
