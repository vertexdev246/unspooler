/**
 * Control-flow recovery for one VM function.
 *
 * Instructions are explored as states (pc, exception stack, K) where K holds
 * the values of the registers that only steer control flow (dispatcher keys,
 * encoded jump targets, flattening state, finally continuations). Those are
 * evaluated here and disappear; everything else stays symbolic. Which register
 * definitions count as control is discovered from the code itself, by slicing
 * backwards from indirect jumps and flattened state comparisons.
 */
import { Sym, sym, mapChildren, children, walk, same } from "./sym.mjs";
import { BINARY, UNARY } from "./interp.mjs";
import { Pure, Closure, Impure } from "./pure.mjs";
import { DecodeError } from "./machine.mjs";

const UNKNOWN = Symbol("unknown");
/** a value that depends on one run-time condition: c ? a : b */
class Sel {
  constructor(c, a, b) { this.c = c; this.a = a; this.b = b; }
}
const mkSel = (c, a, b) => (Object.is(a, b) ? a : new Sel(c, a, b));
const isPrim = (v) => v === null || (typeof v !== "object" && typeof v !== "function" && typeof v !== "symbol");

class Restart { constructor(sites) { this.sites = sites; } }

const MAX_NODES = 60000;

export class Lifter {
  constructor(machine) {
    this.m = machine;
    this.pure = new Pure(machine);
  }

  /** @returns {{blocks: Map<number, object>, entry: number}} */
  lift(info) {
    const control = new Set(); // "pc:index" definition sites
    let graph = null, live = null;
    let relevant = observable(this.functionGraph(info, new Map()));
    for (let pass = 0; pass < 40; pass++) {
      const run = new Pass(this, info, control, control.size ? live : null, relevant);
      let restart = false;
      try {
        run.explore();
      } catch (e) {
        if (!(e instanceof Restart)) throw e;
        restart = true;
      }
      const before = control.size;
      run.discover(control);
      // edges only accumulate, so that liveness can only grow
      graph = merge(graph, run.graph);
      // states were told apart by the registers thought to be live; if the
      // edges found now show more of them, some states were wrongly merged
      const next = control.size ? liveness(graph, control) : null;
      const unsound = run.live !== null && grew(run.live, next, run.graph);
      live = next;
      // a register skipped as dead may turn out to be read by newly seen code
      const now = observable(this.functionGraph(info, graph));
      let missed = false;
      for (const r of now) if (!relevant.has(r)) missed = true;
      relevant = now;
      if (control.size !== before || unsound || missed) continue;
      if (restart || run.failed) {
        if (run.overflow && run.live === null && control.size) continue;
        throw new DecodeError(run.failure ?? "could not resolve an indirect jump");
      }
      return { blocks: run.blocks, entry: run.entry };
    }
    throw new DecodeError("control-flow recovery did not converge");
  }

  /** everything known about this function's instructions */
  functionGraph(info, explored) {
    const out = new Map(explored);
    for (const [pc, g] of this.m.functionCode(info.startPc)) {
      const own = out.get(pc);
      if (!own) out.set(pc, g);
      else if (g.succ.size) out.set(pc, { ...own, succ: new Set([...own.succ, ...g.succ]) });
    }
    return out;
  }
}

/** can evaluating this be noticed (a call, a throw, a getter)? */
function inert(e) {
  if (!(e instanceof Sym)) return true;
  switch (e.k) {
    case "reg": case "this": case "exc": case "fn": return true;
    case "glob": return /^(Object|Array|String|Number|Boolean|Math|JSON|Date|RegExp|Error|Function|Infinity|NaN|undefined|parseInt|parseFloat|isNaN|isFinite)$/.test(e.name);
    case "un": return (e.op === "typeof" && e.a?.k === "glob") || inert(e.a);
    case "bin": return e.op !== "in" && e.op !== "instanceof" && inert(e.a) && inert(e.b);
    case "arr": case "obj": return children(e).every(inert);
    default: return false;
  }
}

/**
 * Registers whose values can reach anything observable. Injected fake
 * instructions compute only among themselves, and are skipped entirely so
 * that they do not turn every dispatcher arm into a block of its own.
 */
function observable(graph) {
  const need = new Set(), feeds = new Map();
  const read = (e, into) => walk(e, (n) => {
    if (n.k === "reg") into(n.i);
    else if (n.k === "fn") for (const c of n.info.captures) if (c.local !== undefined) into(c.local);
  });
  const must = (r) => need.add(r);
  const visit = (t) => {
    if (t.cond !== undefined) {
      if (t.pre) visit({ effects: t.pre });
      read(t.cond, must);
      visit(t.then);
      visit(t.else);
      return;
    }
    for (const x of t.effects) {
      if (x.t === "set") {
        if (!inert(x.val)) read(x.val, must);
        if (!feeds.has(x.dst)) feeds.set(x.dst, []);
        feeds.get(x.dst).push(x.val);
      } else {
        for (const f of ["val", "obj", "key", "fn"]) if (x[f] !== undefined) read(x[f], must);
        if (x.t === "tryPush") for (const r of x.rec) must(r);
      }
    }
    for (const f of ["ret", "thr", "next"]) if (f in t) read(t[f], must);
  };
  for (const g of graph.values()) {
    visit(g.tree);
    if (g.contSite) must(g.contSite.reg);
  }
  for (const r of need) for (const val of feeds.get(r) ?? []) read(val, must);
  return need;
}

function merge(old, next) {
  if (!old) return next;
  for (const [pc, g] of next) {
    const o = old.get(pc);
    if (o) {
      for (const s of o.succ) g.succ.add(s);
      g.contSite ??= o.contSite;
    }
    old.set(pc, g);
  }
  return old;
}

function grew(used, now, visited) {
  for (const pc of visited.keys()) {
    const a = used.get(pc), b = now.get(pc);
    if (a && b && b.exceeds(a)) return true;
  }
  return false;
}

class Pass {
  constructor(lifter, info, control, live, relevant) {
    this.relevant = relevant;
    this.lifter = lifter;
    this.m = lifter.m;
    this.info = info;
    this.control = control;
    this.blocks = new Map();
    this.graph = new Map(); // pc -> {succ:Set, tree}
    this.memo = new Map();
    this.queue = [];
    this.nextId = 0;
    this.frames = new Map();
    this.live = live;
  }

  explore() {
    this.entry = this.target(this.info.startPc, [], new Map());
    while (this.queue.length) this.node(this.queue.pop());
  }

  edge(from, to) {
    const g = this.graph.get(from);
    if (g) g.succ.add(to);
  }

  keyOf(pc, stack, K) {
    let s = pc + "|" + stack.map((f) => f.id).join(",");
    if (K.size) {
      const keys = [...K.keys()].sort((a, b) => a - b);
      for (const k of keys) s += ";" + k + "=" + this.show(K.get(k));
    }
    return s;
  }

  show(v) {
    if (typeof v === "string") return JSON.stringify(v);
    if (v instanceof Closure) return "fn" + v.info.startPc;
    if (v instanceof Sel) return `?${v.c.i ?? "e"}:${this.show(v.a)}:${this.show(v.b)}`;
    if (Array.isArray(v)) return "[" + v.map((x) => this.show(x)).join(",") + "]";
    if (v && typeof v === "object") return "{" + Object.entries(v).map(([k, x]) => k + ":" + this.show(x)).join(",") + "}";
    return String(v);
  }

  trim(pc, K) {
    const live = this.live?.get(pc);
    if (!live) return K;
    let out = K;
    for (const k of K.keys()) {
      if (!live.has(k)) {
        if (out === K) out = new Map(K);
        out.delete(k);
      }
    }
    return out;
  }

  /** reference to the block for a state, scheduling it if new */
  target(pc, stack, K) {
    const k = this.trim(pc, K);
    const key = this.keyOf(pc, stack, k);
    let id = this.memo.get(key);
    if (id === undefined) {
      id = this.nextId++;
      this.memo.set(key, id);
      if (id > MAX_NODES) {
        this.overflow = true;
        this.failure = "state explosion while recovering control flow";
        throw new Restart();
      }
      this.queue.push({ id, pc, stack, K: k });
      (this.par ||= new Map()).set(id, [this.cur, this.curpc, [...(this.curK ?? [])].map(([a,b]) => a + "=" + this.show(b)).join(" ")]);
    }
    return id;
  }

  decode(pc) {
    const tree = this.m.step(pc);
    if (!this.graph.has(pc)) this.graph.set(pc, { succ: new Set(), tree });
    return tree;
  }

  /**
   * Materialise one block, running through instructions that only steer. A
   * block's code is always keyed by the state at the instruction producing it,
   * so however long the dispatch chain in front of it, it exists once.
   */
  node({ id, pc, stack, K }) {
    const sel = [...K.values()].some((v) => v instanceof Sel);
    K = new Map(K);
    K.sel = sel;
    const start = pc;
    let seen = null;
    for (let steps = 0; ; steps++) {
      this.m.I.tick();
      const tree = this.decode(pc);
      const block = { id, stmts: [], term: null, stack, pc };
      const journal = (this.journal = pc === start ? null : []);
      const term = this.run(pc, tree, block, stack, K);
      // nothing observable happened and there is exactly one way on
      if (!block.stmts.length && term.t === "next") {
        pc = term.pc;
        // a chain this long may be an empty cycle: start remembering states
        if (steps >= 4000) {
          const key = this.keyOf(pc, stack, this.trim(pc, K));
          if ((seen ||= new Set()).has(key)) {
            break;
          }
          seen.add(key);
        }
        continue;
      }
      if (journal) {
        const before = new Map(K);
        for (let i = journal.length - 1; i >= 0; i--) {
          const [map, r, had, old] = journal[i];
          if (map !== K) continue;
          if (had) before.set(r, old);
          else before.delete(r);
        }
        before.sel = true;
        const b = { id, stmts: [], term: { t: "goto", to: this.target(pc, stack, before) }, stack, pc: start };
        this.blocks.set(id, b);
        return;
      }
      block.term = term.t === "next" ? { t: "goto", to: this.target(term.pc, stack, K) } : term;
      this.blocks.set(id, block);
      return;
    }
    this.blocks.set(id, { id, stmts: [], term: { t: "goto", to: this.target(pc, stack, K) }, stack, pc: start });
  }

  /** apply a decision tree to `block`; returns a terminator */
  run(pc, tree, block, stack, K, path = "") {
    if (tree.cond !== undefined) {
      if (tree.pre) {
        const done = this.apply(pc, tree.pre, block, stack, K, path + "p");
        if (done.term) throw new DecodeError(`unsupported instruction shape at pc ${pc}`);
        stack = done.stack;
      }
      const forNext = this.matchForNext(pc, tree, block, stack, K);
      if (forNext) return forNext;
      const v = this.evaluate(tree.cond, K);
      if (v !== UNKNOWN && !(v instanceof Sel)) return this.run(pc, v ? tree.then : tree.else, block, stack, K, path + (v ? "t" : "e"));
      let c, yes = tree.then, no = tree.else;
      if (v instanceof Sel) {
        if (!!v.a === !!v.b) return this.run(pc, v.a ? tree.then : tree.else, block, stack, K);
        c = v.c;
        if (!v.a) [yes, no] = [no, yes];
      } else c = this.substitute(tree.cond, K);
      const side = (sub, tag) => {
        const sid = this.nextId++;
        const b = { id: sid, stmts: [], term: null, stack, pc };
        const K2 = new Map(K);
        K2.sel = K.sel;
        const t = this.run(pc, sub, b, stack, K2, path + tag);
        b.term = t.t === "next" ? { t: "goto", to: this.target(t.pc, stack, K2) } : t;
        this.blocks.set(sid, b);
        return sid;
      };
      return { t: "if", c, yes: side(yes, "t"), no: side(no, "e") };
    }

    const done = this.apply(pc, tree.effects, block, stack, K, path, tree.next);
    if (done.term) return done.term;
    const cur = done.stack;
    if ("ret" in tree) return { t: "ret", val: this.substitute(tree.ret, K) };
    if ("thr" in tree) return { t: "thr", val: this.substitute(tree.thr, K) };
    return this.leave(pc, tree.next, stack, cur, K);
  }

  apply(pc, effects, block, stack, K, path, next) {
    let cur = stack;
    for (let i = 0; i < effects.length; i++) {
      const x = effects[i];
      const site = `${pc}:${path}${i}`;
      if (x.t === "set") {
        if (this.relevant.has(x.dst) || !inert(x.val)) this.assign(site, x, block, K);
      }
      else if (x.t === "tryPop") {
        cur = cur.slice(0, -1);
      } else if (x.t === "tryPush") {
        return { term: this.enterTry(pc, x.rec, next, block, cur, K) };
      } else if (x.t === "setProp") {
        block.stmts.push({ t: "setProp", obj: this.substitute(x.obj, K), key: this.substitute(x.key, K), val: this.substitute(x.val, K) });
      } else if (x.t === "setUp" || x.t === "setGlobal") {
        block.stmts.push({ ...x, val: this.substitute(x.val, K) });
      } else if (x.t === "defGet" || x.t === "defSet") {
        block.stmts.push({ t: x.t, obj: this.substitute(x.obj, K), key: this.substitute(x.key, K), fn: this.substitute(x.fn, K) });
      } else block.stmts.push(x);
    }
    return { stack: cur };
  }

  leave(pc, next, stack, cur, K) {
    if (typeof next !== "number") {
      const v = this.evaluate(next, K);
      if (typeof v === "number") next = v;
      else if (v instanceof Sel && typeof v.a === "number" && typeof v.b === "number") {
        this.edge(pc, v.a);
        this.edge(pc, v.b);
        return { t: "if", c: v.c, yes: this.target(v.a, cur, K), no: this.target(v.b, cur, K) };
      } else {
        (this.unresolved ||= []).push({ pc, expr: next });
        this.failure = `unresolved indirect jump at pc ${pc}`;
        this.graph.get(pc).indirect = next;
        this.failed = true;
        return { t: "indirect", val: next };
      }
    }
    this.edge(pc, next);
    if (cur !== stack) return { t: "goto", to: this.target(next, cur, K) };
    return { t: "next", pc: next };
  }

  matchForNext(pc, tree, block, stack, K) {
    const c = tree.cond;
    const isLen = (e) => e?.k === "member" && e.key === "length" && e.obj?.k === "member";
    if (c.k !== "bin") return null;
    const iterSide = isLen(c.b) ? c.a : isLen(c.a) ? c.b : null;
    if (!iterSide || iterSide.k !== "member" || iterSide.obj?.k !== "reg") return null;
    const iter = iterSide.obj;
    const writes = (t) => t.effects?.some((x) => x.t === "set");
    const body = writes(tree.then) ? tree.then : tree.else;
    const exit = body === tree.then ? tree.else : tree.then;
    const set = body.effects?.find((x) => x.t === "set");
    if (!set || typeof body.next !== "number" || typeof exit.next !== "number") return null;
    this.forget(K, set.dst);
    this.edge(pc, body.next);
    this.edge(pc, exit.next);
    return { t: "forNext", iter, dst: set.dst, body: this.target(body.next, stack, K), exit: this.target(exit.next, stack, K) };
  }

  enterTry(pc, rec, next, block, stack, K) {
    this.edge(pc, next);
    // a region cannot contain itself; seeing that means dispatch is still
    // unresolved, and growing the stack would never converge
    const again = stack.findIndex((f) => f.pc === pc);
    if (again >= 0) stack = stack.slice(0, again);
    // the same try statement reached in the same state is one region
    const key = this.keyOf(pc, stack, K) + "#" + rec.join(",");
    const known = this.frames.get(key);
    if (known) return { t: "try", frame: known.id, body: this.target(next, [...stack, known], new Map(K)), handler: known.id };
    const inner = new Map(K);
    const handlerK = new Map(K);
    const hid = this.nextId++;
    // one frame per try statement instance: code duplicated by the walk must
    // not share a region with its twin
    const frame = { id: hid, catch: hid, pc };
    this.frames.set(key, frame);
    const handler = { id: hid, stmts: [], term: null, stack, pc };
    if (rec.length === 2) {
      const [catchPc, excReg] = rec;
      this.edge(pc, catchPc);
      handlerK.delete(excReg);
      handler.stmts.push({ t: "set", dst: excReg, val: sym("exc") });
      handler.term = { t: "goto", to: this.target(catchPc, stack, handlerK) };
    } else if (rec.length === 4) {
      // a finally region is a handler that parks the exception, points the
      // continuation at the re-throw pad and runs the finalizer
      const [finallyPc, contReg, payloadReg, throwPad] = rec;
      this.edge(pc, finallyPc);
      const site = `${pc}:cont`;
      this.graph.get(pc).contSite = { site, reg: contReg, value: throwPad, to: finallyPc };
      if (this.control.has(site)) handlerK.set(contReg, throwPad);
      else {
        handlerK.delete(contReg);
        handler.stmts.push({ t: "set", dst: contReg, val: throwPad });
      }
      handlerK.delete(payloadReg);
      handler.stmts.push({ t: "set", dst: payloadReg, val: sym("exc") });
      handler.term = { t: "goto", to: this.target(finallyPc, stack, handlerK) };
    } else throw new DecodeError("unrecognised exception handler record");
    this.blocks.set(hid, handler);
    return { t: "try", frame: hid, body: this.target(next, [...stack, frame], inner), handler: hid };
  }

  assign(site, x, block, K) {
    const controlled = this.control.has(site);
    const value = controlled ? this.evaluate(x.val, K) : UNKNOWN;
    const val = this.substitute(x.val, K);
    // selects that hinge on the register being overwritten are stale
    if (K.sel) for (const [r, v] of K) if (v instanceof Sel && r !== x.dst && mentions(v.c, x.dst)) this.forget(K, r);
    if (value === UNKNOWN) {
      this.forget(K, x.dst);
      block.stmts.push({ t: "set", dst: x.dst, val });
      return;
    }
    this.remember(K, x.dst, value);
    const evaluatedCall = x.val instanceof Sym && (x.val.k === "call" || x.val.k === "mcall");
    if (isPrim(value) || value instanceof Sel || evaluatedCall) return;
    block.stmts.push({ t: "set", dst: x.dst, val });
  }

  forget(K, r) {
    if (!K.has(r)) return;
    this.journal?.push([K, r, true, K.get(r)]);
    K.delete(r);
  }

  remember(K, r, v) {
    this.journal?.push([K, r, K.has(r), K.get(r)]);
    if (v instanceof Sel) K.sel = true;
    K.set(r, v);
  }

  /** replace reads of control registers by the values they are known to hold */
  substitute(e, K) {
    if (!(e instanceof Sym) || !K.size) return e;
    if (e.k === "reg") {
      const v = K.get(e.i);
      if (v === undefined && !K.has(e.i)) return e;
      if (isPrim(v)) return v;
      if (v instanceof Sel && isPrim(v.a) && isPrim(v.b)) return sym("sel", { c: v.c, a: v.a, b: v.b });
      return e;
    }
    return mapChildren(e, (c) => this.substitute(c, K));
  }

  evaluate(e, K) {
    if (!(e instanceof Sym)) return e;
    switch (e.k) {
      case "reg": return K.has(e.i) ? K.get(e.i) : UNKNOWN;
      case "bin": return this.lift2(this.evaluate(e.a, K), this.evaluate(e.b, K), (a, b) => {
        if (!isPrim(a) || !isPrim(b) || e.op === "in" || e.op === "instanceof") return UNKNOWN;
        return BINARY[e.op](a, b);
      });
      case "un": {
        const a = this.evaluate(e.a, K);
        if (a === UNKNOWN) return e.op === "!" && e.a.k === "reg" ? new Sel(e.a, false, true) : UNKNOWN;
        return this.lift1(a, (v) => (isPrim(v) ? UNARY[e.op](v) : UNKNOWN));
      }
      case "member": return this.lift2(this.evaluate(e.obj, K), this.evaluate(e.key, K), (o, k) => {
        if (o === UNKNOWN || k === UNKNOWN || o === null || typeof o !== "object") return UNKNOWN;
        return Object.prototype.hasOwnProperty.call(o, k) ? o[k] : UNKNOWN;
      });
      case "arr": {
        const out = e.elems.map((x) => this.evaluate(x, K));
        return out.includes(UNKNOWN) ? UNKNOWN : out;
      }
      case "obj": {
        const o = {};
        for (const [k, v] of e.entries) {
          const key = this.evaluate(k, K), val = this.evaluate(v, K);
          if (!isPrim(key) || val === UNKNOWN || key === "__proto__") return UNKNOWN;
          o[key] = val;
        }
        return o;
      }
      case "fn": return e.info.captures.length ? UNKNOWN : new Closure(e.info, []);
      case "call": {
        if (e.spread !== undefined) return UNKNOWN;
        const fn = this.evaluate(e.fn, K);
        if (!(fn instanceof Closure)) return UNKNOWN;
        const args = e.args.map((a) => this.evaluate(a, K));
        if (args.includes(UNKNOWN)) return UNKNOWN;
        const sel = args.find((a) => a instanceof Sel);
        const invoke = (pick) => {
          try {
            return this.lifter.pure.call(fn, args.map((a) => (a instanceof Sel ? (pick ? a.a : a.b) : a)));
          } catch (err) {
            if (err instanceof Impure) return UNKNOWN;
            throw err;
          }
        };
        if (!sel) return invoke(true);
        if (args.some((a) => a instanceof Sel && !same(a.c, sel.c))) return UNKNOWN;
        const a = invoke(true), b = invoke(false);
        if (a === UNKNOWN || b === UNKNOWN) return UNKNOWN;
        if (Array.isArray(a) && Array.isArray(b) && a.length === b.length) return a.map((x, i) => mkSel(sel.c, x, b[i]));
        if (!isPrim(a) && !isPrim(b)) {
          const o = {};
          for (const k of Object.keys(a)) o[k] = mkSel(sel.c, a[k], b[k]);
          return o;
        }
        return mkSel(sel.c, a, b);
      }
      default: return UNKNOWN;
    }
  }

  lift1(a, f) {
    if (a === UNKNOWN) return UNKNOWN;
    if (a instanceof Sel) {
      const x = f(a.a), y = f(a.b);
      return x === UNKNOWN || y === UNKNOWN ? UNKNOWN : mkSel(a.c, x, y);
    }
    return f(a);
  }

  lift2(a, b, f) {
    if (a === UNKNOWN || b === UNKNOWN) return UNKNOWN;
    const s = a instanceof Sel ? a : b instanceof Sel ? b : null;
    if (!s) return f(a, b);
    if (a instanceof Sel && b instanceof Sel && !same(a.c, b.c)) return UNKNOWN;
    const x = f(a instanceof Sel ? a.a : a, b instanceof Sel ? b.a : b);
    const y = f(a instanceof Sel ? a.b : a, b instanceof Sel ? b.b : b);
    return x === UNKNOWN || y === UNKNOWN ? UNKNOWN : mkSel(s.c, x, y);
  }

  /** grow the set of control definitions from what this pass saw */
  discover(control) {
    if (!this.control.size && !this.graph.size) return;
    // with code behind jumps that are still unresolved, so that one pass sees
    // the definitions of every jump site at once
    const graph = this.failed || this.overflow || control.size
      ? this.lifter.functionGraph(this.info, this.graph)
      : this.graph;
    const info = summarise(graph);
    const slice = new Slicer(info, control);
    for (const [pc, g] of graph) if (g.indirect) slice.uses(pc, g.indirect);
    // flattened dispatch: `if (state === c)` with `c` accumulated by constants
    const compares = new Map();
    for (const d of info.defs) {
      const v = d.val;
      if (v?.k !== "bin" || v.op !== "===" || v.a?.k !== "reg" || v.b?.k !== "reg") continue;
      for (const [s, c] of [[v.a.i, v.b.i], [v.b.i, v.a.i]]) {
        if (slice.accumulates(d.pc, c, d.idx) && slice.accumulates(d.pc, s, d.idx)) {
          if (!compares.has(s)) compares.set(s, []);
          compares.get(s).push(d);
        }
      }
    }
    for (const sites of compares.values()) {
      if (sites.length < 2) continue;
      for (const d of sites) slice.uses(d.pc, d.val, d.idx);
    }
    // any comparison that consumes a control value steers control too
    if (control.size) {
      let grew = true;
      while (grew) {
        grew = false;
        for (const d of info.defs) {
          if (control.has(d.site) || d.val?.k !== "bin" || !/^([!=]==?|[<>]=?)$/.test(d.val.op)) continue;
          if (slice.reads(d.pc, d.val, d.idx).some((s) => control.has(s))) {
            control.add(d.site);
            slice.uses(d.pc, d.val, d.idx);
            grew = true;
          }
        }
      }
    }
  }
}

function mentions(e, r) {
  let found = false;
  walk(e, (n) => { if (n.k === "reg" && n.i === r) found = true; });
  return found;
}

/** flatten the explored instruction graph into definitions and predecessors */
function summarise(graph) {
  const defs = [], byPc = new Map(), preds = new Map(), captured = new Set();
  const collect = (pc, tree, path) => {
    if (tree.cond !== undefined) {
      if (tree.pre) collect(pc, { effects: tree.pre }, path + "p");
      collect(pc, tree.then, path + "t");
      collect(pc, tree.else, path + "e");
      return;
    }
    tree.effects.forEach((x, i) => {
      if (x.t !== "set") return;
      const d = { pc, site: `${pc}:${path}${i}`, reg: x.dst, val: x.val };
      defs.push(d);
      if (!byPc.has(pc)) byPc.set(pc, []);
      d.idx = byPc.get(pc).length;
      byPc.get(pc).push(d);
      if (x.val?.k === "fn") for (const c of x.val.info.captures) if (c.local !== undefined) captured.add(c.local);
    });
  };
  for (const [pc, g] of graph) {
    collect(pc, g.tree, "");
    if (g.contSite) {
      const d = { pc, site: g.contSite.site, reg: g.contSite.reg, val: g.contSite.value };
      defs.push(d);
      if (!byPc.has(pc)) byPc.set(pc, []);
      d.idx = byPc.get(pc).length;
      byPc.get(pc).push(d);
    }
    for (const s of g.succ) {
      if (!preds.has(s)) preds.set(s, []);
      preds.get(s).push(pc);
    }
  }
  return { defs, byPc, preds, captured };
}

class Slicer {
  constructor(info, control) {
    this.info = info;
    this.control = control;
    this.done = new Set();
    this.accumulation = null;
    this.reachCache = new Map();
  }

  /** definitions of `r` that reach effect number `before` of `pc` */
  reaching(pc, r, before = Infinity) {
    const own = this.info.byPc.get(pc)?.filter((d) => d.reg === r && d.idx < before);
    if (own?.length) return [own[own.length - 1]];
    return this.entering(pc, r);
  }

  entering(pc, r) {
    const key = pc + ":" + r;
    let out = this.reachCache.get(key);
    if (out) return out;
    out = [];
    const seen = new Set();
    const stack = [...(this.info.preds.get(pc) ?? [])];
    while (stack.length) {
      const p = stack.pop();
      if (seen.has(p)) continue;
      seen.add(p);
      const here = this.info.byPc.get(p)?.filter((d) => d.reg === r);
      if (here?.length) out.push(here[here.length - 1]);
      else stack.push(...(this.info.preds.get(p) ?? []));
    }
    this.reachCache.set(key, out);
    return out;
  }

  /** registers read by `e` for value purposes (not the operand of `!`) */
  regs(e, out = []) {
    if (!(e instanceof Sym)) return out;
    if (e.k === "reg") out.push(e.i);
    else if (!(e.k === "un" && e.op === "!")) mapChildren(e, (c) => (this.regs(c, out), c));
    return out;
  }

  reads(pc, e, before) {
    const out = [];
    for (const r of this.regs(e)) for (const d of this.reaching(pc, r, before)) out.push(d.site);
    return out;
  }

  uses(pc, e, before = Infinity) {
    const work = this.regs(e).map((r) => [pc, r, before]);
    while (work.length) {
      const [at, r, limit] = work.pop();
      if (this.info.captured.has(r)) continue;
      for (const d of this.reaching(at, r, limit)) {
        if (this.done.has(d.site)) continue;
        this.done.add(d.site);
        this.control.add(d.site);
        for (const s of this.regs(d.val)) work.push([d.pc, s, d.idx]);
      }
    }
  }

  /** is `r` at `pc` built only from constants, copies and +/- ? */
  accumulates(pc, r, before) {
    const { bad, arithmetic } = (this.accumulation ||= this.classify());
    const defs = this.reaching(pc, r, before);
    return defs.length > 0 && defs.every((d) => !bad.has(d)) && defs.some((d) => arithmetic.has(d));
  }

  /** one pass over all definitions, propagating along def-use edges */
  classify() {
    const bad = new Set(), arithmetic = new Set(), users = new Map();
    const badWork = [], arithmeticWork = [];
    const feed = (d, r) => {
      for (const s of this.reaching(d.pc, r, d.idx)) {
        if (!users.has(s)) users.set(s, []);
        users.get(s).push(d);
      }
    };
    for (const d of this.info.defs) {
      const v = d.val;
      if (typeof v === "number") continue;
      if (v?.k === "reg") feed(d, v.i);
      else if (v?.k === "bin" && (v.op === "+" || v.op === "-") && v.a?.k === "reg" && v.b?.k === "reg") {
        arithmetic.add(d);
        arithmeticWork.push(d);
        feed(d, v.a.i);
        feed(d, v.b.i);
      } else {
        bad.add(d);
        badWork.push(d);
      }
    }
    for (const [set, work] of [[bad, badWork], [arithmetic, arithmeticWork]]) {
      while (work.length) {
        for (const u of users.get(work.pop()) ?? []) if (!set.has(u)) { set.add(u); work.push(u); }
      }
    }
    return { bad, arithmetic };
  }
}

/** a set of registers, one bit per control register */
class Bits {
  constructor(index, regs) {
    this.index = index;
    this.regs = regs;
    this.w = new Uint32Array((regs.length + 31) >> 5);
  }
  has(r) {
    const i = this.index.get(r);
    return i !== undefined && (this.w[i >> 5] >>> (i & 31) & 1) === 1;
  }
  add(r) {
    const i = this.index.get(r);
    if (i !== undefined) this.w[i >> 5] |= 1 << (i & 31);
  }
  /** is some register here missing from `other`? */
  exceeds(other) {
    for (let k = 0; k < this.w.length; k++) {
      let bits = this.w[k];
      while (bits) {
        const low = bits & -bits;
        if (!other.has(this.regs[(k << 5) + 31 - Math.clz32(low)])) return true;
        bits ^= low;
      }
    }
    return false;
  }
}

/** which control registers may still be read from each pc on */
function liveness(graph, control) {
  const info = summarise(graph);
  const index = new Map(), regs = [];
  for (const d of info.defs) {
    if (control.has(d.site) && !index.has(d.reg)) index.set(d.reg, regs.push(d.reg) - 1);
  }
  const live = new Map(), def = new Map();
  for (const [pc, g] of graph) {
    const u = new Bits(index, regs), k = new Bits(index, regs);
    const note = (r) => { if (!k.has(r)) u.add(r); };
    const read = (e) => walk(e, (n) => { if (n.k === "reg") note(n.i); });
    const visit = (t) => {
      if (t.cond !== undefined) {
        if (t.pre) visit({ effects: t.pre });
        read(t.cond); visit(t.then); visit(t.else); return;
      }
      for (const x of t.effects) {
        for (const f of ["val", "obj", "key", "fn"]) if (x[f] !== undefined) read(x[f]);
        if (x.t === "set") {
          if (t === g.tree) k.add(x.dst);
          if (x.val?.k === "fn") for (const c of x.val.info.captures) if (c.local !== undefined) u.add(c.local);
        }
      }
      if ("ret" in t) read(t.ret);
      if ("thr" in t) read(t.thr);
      if ("next" in t) read(t.next);
    };
    visit(g.tree);
    def.set(pc, k);
    live.set(pc, u);
  }
  // successors unknown: keep everything
  const all = new Bits(index, regs);
  for (const r of regs) all.add(r);
  const work = [...graph.keys()];
  const queued = new Set(work);
  while (work.length) {
    const pc = work.pop();
    queued.delete(pc);
    const g = graph.get(pc);
    const set = live.get(pc).w, kill = def.get(pc).w;
    let changed = false;
    const merge = (from, spare) => {
      for (let k = 0; k < set.length; k++) {
        let add = from[k] & ~kill[k];
        if (spare !== undefined && spare >> 5 === k) add &= ~(1 << (spare & 31));
        const next = (set[k] | add) >>> 0;
        if (next !== set[k]) { set[k] = next; changed = true; }
      }
    };
    for (const s of g.succ) {
      // the edge into a finalizer overwrites the continuation register
      merge((live.get(s) ?? all).w, g.contSite?.to === s ? index.get(g.contSite.reg) : undefined);
    }
    if (g.indirect) merge(all.w);
    if (changed) {
      for (const p of info.preds.get(pc) ?? []) if (!queued.has(p)) { queued.add(p); work.push(p); }
    }
  }
  return live;
}
