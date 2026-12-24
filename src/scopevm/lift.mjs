/**
 * Bytecode -> control-flow graph -> the IR of ../vm (blocks of register
 * statements), whose clean-up, structuring and code generation are reused.
 * A stack slot is a register named by its depth.
 */
import { Sym, sym, walk, mapChildren, same } from "../vm/sym.mjs";
import * as opt from "../vm/opt.mjs";
import { Evaluator, Fork, Scope } from "./evaluate.mjs";
import { VmError } from "./find.mjs";
import { show } from "../vm/disasm.mjs";

const TEMP = 1_000_000;
const MAX_BLOCKS = 60_000;
const FIELDS = ["obj", "key", "val", "fn"];

export class Lifter {
  constructor(vm, data) {
    this.vm = vm;
    this.data = data;
    this.evaluator = new Evaluator(vm, data);
    this.functions = [];
    this.scopeCount = 0;
    this.blocks = 0;
    this.seen = new Map(); // address -> readable effects
  }

  scope(fn, block) {
    const s = new Scope(this.scopeCount++, fn, block);
    s.names = new Set();
    return s;
  }

  program() {
    const root = { info: { startPc: 0, params: [], hasRest: false, arrow: false, async: true, generator: false, name: "" }, root: true, parentChain: [] };
    this.lift(root);
    // closures found on the way are queued; every scope is complete afterwards
    for (let i = 0; i < this.functions.length; i++) if (i) this.lift(this.functions[i]);
    this.resolve();
    return this.functions;
  }

  child(info, chain) {
    const known = this.functions.find((f) => f.info.startPc === info.startPc && f.parentChain.length === chain.length && f.parentChain.every((s, i) => s === chain[i]));
    if (known) return known;
    if (info.generator) throw new VmError("generator functions are not supported yet");
    const fn = { info: { ...info, hasRest: !!info.rest }, parentChain: chain };
    this.functions.push(fn);
    return fn;
  }

  lift(fn) {
    if (fn.root) this.functions.push(fn);
    const end = this.data.end;
    const scope = this.scope(fn, false);
    fn.scope = scope;
    for (const p of fn.info.params) scope.names.add(p);
    if (fn.info.rest) scope.names.add(fn.info.rest);
    const start = {
      pc: fn.info.startPc, values: [], scopes: [...fn.parentChain, scope], tries: [],
      // returning pops this frame, which leaves the interpreter
      frames: fn.root ? [] : [[end, [], 0]],
    };
    const blocks = new Map(), byKey = new Map(), work = [];
    const inner = new Map(); // block scopes, one per instruction that opens them
    let nextId = 0, temps = 0;
    const cfg = { blocks, entry: 0 };
    fn.cfg = cfg;
    const add = (stack) => {
      if (++this.blocks > MAX_BLOCKS) throw new VmError("the program is too large to lift");
      const b = { id: nextId++, stmts: [], term: null, stack };
      blocks.set(b.id, b);
      return b;
    };
    const key = (m, stack) => [m.pc, m.values.length, m.scopes.map((s) => s.id).join("."), m.frames.length, JSON.stringify(m.tries), stack.map((f) => f.id).join(".")].join("|");
    const target = (m, stack) => {
      const k = key(m, stack);
      let id = byKey.get(k);
      if (id === undefined) {
        id = add(stack).id;
        byKey.set(k, id);
        work.push({ id, m });
      }
      return id;
    };
    const copy = (m) => ({
      pc: m.pc, scopes: m.scopes.slice(), frames: m.frames.map((f) => f.slice()), tries: m.tries.map((x) => (Array.isArray(x) ? x.slice() : { ...x })),
      values: m.values.map((_, i) => sym("reg", { i })),
    });
    const newScope = (n) => {
      const at = this.evaluator.where + ":" + n;
      let s = inner.get(at);
      if (!s) inner.set(at, (s = this.scope(fn, true)));
      return s;
    };

    // one instruction (or the catch clause); forks become `if` blocks
    const step = (block, before, stack, how, choices = [], done = 0) => {
      const m = copy(before);
      let n = 0;
      const base = TEMP + temps;
      const ev = this.evaluator;
      ev.newScope = newScope;
      ev.initScope = (s, k, v) => ev.write(s, k, v);
      const temp = () => { const r = base + n++; return r; };
      let effects, fork = null;
      try {
        effects = ev.run(m, choices, temp, how);
      } catch (e) {
        if (!(e instanceof Fork)) throw e;
        fork = e;
        effects = ev.effects;
      }
      if (choices.length > 24) throw new VmError("a handler branches too much");
      block.stmts.push(...effects.slice(done));
      if (fork) {
        const yes = add(stack), no = add(stack);
        block.term = { t: "if", c: fork.cond, yes: yes.id, no: no.id };
        const mark = effects.length;
        // the prefix is replayed with the same registers
        step(yes, before, stack, how, [...choices, true], mark);
        step(no, before, stack, how, [...choices, false], mark);
        if (!choices.length) temps += 1000;
        return;
      }
      if (n > 1000) throw new VmError("a handler does too much");
      if (!choices.length) temps += Math.max(n, 1);
      if (!how.exception && !choices.length) this.seen.set(before.pc, describe(effects, before, m));
      if (m.thrown) { block.term = { t: "thr", val: m.thrown.val }; return; }
      this.settle(block, m, temp);

      if (!fn.root && !m.frames.length || m.pc >= end || m.pc < 0) {
        if (m.pc !== end) throw new VmError(`jump outside the bytecode (${m.pc})`);
        const val = m.values.length ? sym("reg", { i: m.values.length - 1 }) : undefined;
        if (fn.root) {
          // the program's completion value: only its effects matter
          if (val) block.stmts.push({ t: "expr", val });
          block.term = { t: "ret", val: undefined };
        } else block.term = { t: "ret", val };
        return;
      }
      if (m.frames.length !== before.frames.length) throw new VmError("unknown use of the call frames");
      const depth = m.tries.length, had = before.tries.length;
      if (depth > had) {
        if (depth !== had + 1) throw new VmError("several exception handlers opened at once");
        const site = JSON.stringify(m.tries) + key(before, stack);
        let frame = frames.get(site);
        if (!frame) {
          const handler = add(stack);
          frame = { id: handler.id, catch: handler.id };
          frames.set(site, frame);
          // what the interpreter's own catch clause does with the machine
          const state = copy(m);
          step(handler, state, stack, { exception: sym("exc") });
        }
        const id = target(m, [...stack, frame]);
        block.term = { t: "try", body: id, handler: frame.catch };
      } else block.term = { t: "goto", to: target(m, stack.slice(0, stack.length - (had - depth))) };
    };
    const frames = new Map();

    cfg.entry = target(start, []);
    while (work.length) {
      const { id, m } = work.pop();
      const b = blocks.get(id);
      step(b, m, b.stack, {});
    }
    // every scope snapshot a closure took names its function
    for (const b of blocks.values()) {
      const link = (e) => {
        if (!(e instanceof Sym)) return e;
        if (e.k === "fn") return sym("closure", { fn: this.child(e.info, e.chain) });
        return mapChildren(e, link);
      };
      for (const s of b.stmts) for (const f of FIELDS) if (s[f] !== undefined) s[f] = link(s[f]);
      for (const f of ["val", "c"]) if (b.term[f] !== undefined) b.term[f] = link(b.term[f]);
    }
  }

  /** write the new stack contents to the registers named by depth */
  settle(block, m, temp) {
    const moves = [];
    m.values.forEach((v, i) => { if (!(v instanceof Sym && v.k === "reg" && v.i === i)) moves.push([i, v]); });
    if (moves.length > 1) {
      const written = new Set(moves.map(([i]) => i));
      const clash = moves.some(([i, v]) => {
        let hit = false;
        walk(v, (n) => { if (n.k === "reg" && written.has(n.i) && n.i !== i) hit = true; });
        return hit;
      });
      if (clash) for (const mv of moves) {
        const r = temp();
        block.stmts.push({ t: "set", dst: r, val: mv[1] });
        mv[1] = sym("reg", { i: r });
      }
    }
    for (const [i, val] of moves) block.stmts.push({ t: "set", dst: i, val });
    m.values = m.values.map((_, i) => sym("reg", { i }));
  }

  // --------------------------------------------------------------- variables
  /** names -> variables, once it is known which scope declares what */
  resolve() {
    const taken = new Map(); // function -> names in use
    const variable = (scope, name) => {
      let v = scope.declared.get(name);
      if (v) return v;
      v = new opt.Var(scope.fn);
      v.captured = true; // reads and writes stay in program order
      v.keep = true;
      const used = taken.get(scope.fn) ?? taken.set(scope.fn, new Set()).get(scope.fn);
      let unique = name;
      if (scope.block) for (let n = 2; used.has(unique) || (unique === name && scope.fn.scope.names.has(name)); n++) unique = `${name}_${n}`;
      used.add(unique);
      v.name = unique;
      v.original = name;
      scope.declared.set(name, v);
      return v;
    };
    const owner = (chain, name) => {
      for (let i = chain.length - 1; i >= 0; i--) if (chain[i].names.has(name)) return chain[i];
      return null;
    };
    for (const fn of this.functions) {
      fn.captured = [];
      fn.params = fn.info.params.map((n, i) => Object.assign(variable(fn.scope, n), { param: i }));
      if (fn.info.rest) fn.params.push(Object.assign(variable(fn.scope, fn.info.rest), { param: fn.info.params.length }));
    }
    for (const fn of this.functions) {
      const at = (e) => {
        if (e.name === "this") return sym("this");
        const scope = e.scope && e.scope.names.has(e.name) ? e.scope : owner(e.chain, e.name);
        if (scope) {
          if (scope.block && scope.fn !== fn && loops(scope.fn)) throw new VmError("a closure captures a per-iteration variable");
          return sym("var", { v: variable(scope, e.name) });
        }
        return e.name === "undefined" ? undefined : sym("glob", { name: e.name });
      };
      const rewrite = (e) => (!(e instanceof Sym) ? e : e.k === "name" ? at(e) : mapChildren(e, rewrite));
      for (const b of fn.cfg.blocks.values()) {
        for (const s of b.stmts) for (const f of FIELDS) if (s[f] !== undefined) s[f] = rewrite(s[f]);
        for (const f of ["val", "c"]) if (b.term[f] !== undefined) b.term[f] = rewrite(b.term[f]);
        for (const s of b.stmts) {
          if (s.t !== "setName") continue;
          const dst = at({ name: s.name, chain: s.chain, scope: s.scope });
          if (dst?.k === "var") { s.t = "setVar"; s.var = dst.v; }
          else if (dst?.k === "glob") s.t = "setGlobal";
          else throw new VmError(`assignment to ${s.name}`);
        }
      }
    }
    // `this` of the outermost function is the global object, as in a script
    for (const fn of this.functions) {
      const info = fn.info;
      fn.info = { ...info, paramCount: -1 };
      fn.upvars = [];
      opt.simplifyCfg(fn.cfg);
      const params = fn.params;
      opt.buildVariables(fn);
      fn.params = params;
      for (const b of fn.cfg.blocks.values()) {
        for (const s of b.stmts) if (s.t === "setVar") { s.t = "set"; s.dst = s.var; delete s.var; delete s.name; }
      }
    }
    // a function mentions its free variables wherever it is created
    const direct = new Map();
    for (const fn of this.functions) {
      const vars = new Set(), kids = new Set();
      const look = (e) => walk(e, (n) => { if (n.k === "var") vars.add(n.v); if (n.k === "closure") kids.add(n.fn); });
      for (const b of fn.cfg.blocks.values()) {
        for (const s of b.stmts) { if (s.t === "set") vars.add(s.dst); for (const f of FIELDS) look(s[f]); }
        for (const f of ["val", "c"]) look(b.term[f]);
      }
      direct.set(fn, { vars, kids });
    }
    for (const fn of this.functions) {
      const seen = new Set([fn]), out = new Set();
      for (const f of seen) {
        for (const v of direct.get(f).vars) if (v.fn !== f && !seen.has(v.fn)) out.add(v);
        for (const k of direct.get(f).kids) seen.add(k);
      }
      fn.captured = [...out].filter((v) => v.keep);
    }
  }
}

/** one listing line: intermediate results are folded into the text */
function describe(effects, before, m) {
  const known = new Map(before.values.map((_, i) => [i, `s${i}`]));
  const text = (e) => (e instanceof Sym && e.k === "reg" ? known.get(e.i) ?? "?" : show(e, text));
  const out = [];
  for (const x of effects) {
    if (x.t === "set") known.set(x.dst, text(x.val));
    else if (x.t === "setName") out.push(`${x.name} = ${text(x.val)}`);
    else if (x.t === "setProp") out.push(`${text(x.obj)}[${text(x.key)}] = ${text(x.val)}`);
  }
  if (m.thrown) out.push(`throw ${text(m.thrown.val)}`);
  const kept = m.values.findIndex((v, i) => !(v instanceof Sym && v.k === "reg" && v.i === i));
  if (kept >= 0) for (let i = kept; i < m.values.length; i++) out.push(`s${i} = ${text(m.values[i])}`);
  else if (m.values.length < before.values.length) out.push(`drop ${before.values.length - m.values.length}`);
  if (m.pc !== before.pc + 1) out.push(`-> ${m.pc}`);
  return out.join("; ") || "-";
}

function loops(fn) {
  const { blocks } = fn.cfg, state = new Map();
  const stack = [[fn.cfg.entry, 0]];
  while (stack.length) {
    const top = stack[stack.length - 1], [id] = top;
    state.set(id, 1);
    const next = opt.successors(blocks.get(id).term)[top[1]++];
    if (next === undefined) { state.set(id, 2); stack.pop(); }
    else if (state.get(next) === 1) return true;
    else if (!state.has(next)) stack.push([next, 0]);
  }
  return false;
}

// ----------------------------------------------------------------- clean-up

function eachExpr(fns, visit) {
  for (const fn of fns) for (const b of fn.cfg.blocks.values()) {
    for (const s of b.stmts) for (const f of FIELDS) if (s[f] !== undefined) s[f] = visit(s[f], s);
    for (const f of ["val", "c"]) if (b.term[f] !== undefined) b.term[f] = visit(b.term[f], b.term);
  }
}

function count(fns) {
  const defs = new Map(), uses = new Map();
  const bump = (m, v) => m.set(v, (m.get(v) ?? 0) + 1);
  for (const fn of fns) for (const b of fn.cfg.blocks.values()) for (const s of b.stmts) if (s.t === "set") bump(defs, s.dst);
  eachExpr(fns, (e) => { walk(e, (n) => { if (n.k === "var") bump(uses, n.v); }); return e; });
  return { defs, uses };
}

/** constants and copies of values that never change are used directly */
export function propagateCopies(fns) {
  const { defs } = count(fns);
  const to = new Map();
  for (const fn of fns) for (const b of fn.cfg.blocks.values()) for (const s of b.stmts) {
    if (s.t !== "set" || s.dst.keep || s.dst.entryReached || defs.get(s.dst) !== 1) continue;
    const v = s.val;
    if (!(v instanceof Sym) || v.k === "this" || v.k === "var" && (v.v.stable || !v.v.keep && !v.v.entryReached && defs.get(v.v) === 1)) to.set(s.dst, v);
  }
  if (!to.size) return false;
  let changed = false;
  const sub = (e) => {
    if (!(e instanceof Sym)) return e;
    if (e.k === "var" && to.has(e.v)) { changed = true; return sub(to.get(e.v)); }
    return mapChildren(e, sub);
  };
  eachExpr(fns, sub);
  return changed;
}

/** `t = E; x = t; …t…` -> `…(x = E)…`, as the source had it */
function recoverAssignments(fns) {
  const { defs, uses } = count(fns);
  let changed = false;
  for (const fn of fns) for (const b of fn.cfg.blocks.values()) {
    for (let i = 0; i + 1 < b.stmts.length; i++) {
      const [a, s] = [b.stmts[i], b.stmts[i + 1]];
      if (a.t !== "set" || a.dst.keep || defs.get(a.dst) !== 1 || uses.get(a.dst) !== 2) continue;
      if (s.t !== "set" || !s.dst.keep || s.val?.k !== "var" || s.val.v !== a.dst) continue;
      a.val = sym("assign", { v: s.dst, val: a.val });
      b.stmts.splice(i + 1, 1);
      changed = true;
    }
  }
  return changed;
}

/** `t = {}; t.a = 1; t.b = 2` and `t = []; t.push(1)` -> literals */
function growLiterals(fns) {
  let changed = false;
  const mentions = (e, v) => { let hit = false; walk(e, (n) => { if (n.k === "var" && n.v === v || n.k === "closure" && n.fn.captured.includes(v)) hit = true; }); return hit; };
  for (const fn of fns) for (const b of fn.cfg.blocks.values()) {
    for (let i = 0; i < b.stmts.length; i++) {
      const a = b.stmts[i];
      if (a.t !== "set" || a.dst.keep || (a.val?.k !== "obj" && a.val?.k !== "arr")) continue;
      while (i + 1 < b.stmts.length) {
        const s = b.stmts[i + 1];
        if (a.val.k === "obj" && s.t === "setProp" && s.obj?.k === "var" && s.obj.v === a.dst && s.key !== "__proto__" && !mentions(s.val, a.dst) && !mentions(s.key, a.dst) &&
          (typeof s.key !== "string" || !a.val.entries.some(([k]) => k === s.key))) a.val = sym("obj", { entries: [...a.val.entries, [s.key, s.val]] });
        else if (a.val.k === "arr" && s.t === "expr" && s.val?.k === "mcall" && s.val.key === "push" && s.val.thisv?.k === "var" && s.val.thisv.v === a.dst && s.val.args && !s.val.args.some((x) => mentions(x, a.dst))) {
          a.val = sym("arr", { elems: [...a.val.elems, ...s.val.args] });
        } else break;
        b.stmts.splice(i + 1, 1);
        changed = true;
      }
    }
  }
  return changed;
}

/** `o.m.call(o, …)` seen as one expression */
function recoverCalls(fns) {
  let changed = false;
  const { uses, defs } = count(fns);
  const simple = (e) => e?.k === "this" || e?.k === "var" && (e.v.keep || defs.get(e.v) === 1);
  const go = (e) => {
    if (!(e instanceof Sym)) return e;
    if (e.k === "call" && e.fn?.k === "member" && e.thisv !== null && simple(e.thisv) && same(e.fn.obj, e.thisv)) {
      changed = true;
      return go(sym("mcall", e.spread !== undefined ? { thisv: e.thisv, key: e.fn.key, spread: e.spread } : { thisv: e.thisv, key: e.fn.key, args: e.args }));
    }
    return mapChildren(e, go);
  };
  eachExpr(fns, go);
  return changed;
}

/** `if (!c) A else B` -> `if (c) B else A` */
function straighten(fns) {
  for (const fn of fns) for (const { term } of fn.cfg.blocks.values()) {
    while (term.t === "if" && term.c?.k === "un" && term.c.op === "!") {
      term.c = term.c.a;
      [term.yes, term.no] = [term.no, term.yes];
    }
  }
}

export function optimise(fns) {
  for (let round = 0; round < 60; round++) {
    let changed = opt.removeDead(fns);
    changed = propagateCopies(fns) || changed;
    changed = opt.recoverMethodCalls(fns) || changed;
    changed = recoverAssignments(fns) || changed;
    changed = opt.inlineExpressions(fns) || changed;
    changed = recoverCalls(fns) || changed;
    changed = growLiterals(fns) || changed;
    for (const fn of fns) opt.simplifyCfg(fn.cfg);
    straighten(fns);
    changed = opt.recoverConditionals(fns) || changed;
    for (const fn of fns) opt.simplifyCfg(fn.cfg);
    if (!changed) break;
  }
  for (const fn of fns) opt.makeReducible(fn.cfg);
  const { defs } = count(fns);
  for (const [v, n] of defs) v.defs = n;
}
