/**
 * Specializes a VM runtime to the bytecode it carries. The runtime boots until
 * it reaches its dispatch loop; from there every iteration is replayed on
 * symbolic program values. Two iterations that start from the same machine
 * state (same program counter, stack depth, handlers, scopes, whatever the VM
 * keeps) are the same basic block. Nothing here knows an opcode or a name.
 *
 * What identifies a state is the content of everything reachable from the
 * loop's variables, except for
 *   - program values, which live in registers named after where they are kept,
 *   - scope objects, which become variables of the program,
 *   - fields the next iteration overwrites before it reads them.
 */
import { MARK } from "./entries.mjs";
import { STEP } from "./steps.mjs";
import { Sym, sym, walk, mapChildren, same } from "../vm/sym.mjs";
import * as opt from "../vm/opt.mjs";
import { Evaluator, Env, Halt, Fork, GuestThrow, PeError, Report, Ret, VAR, isPlain } from "./eval.mjs";

const TEMP = 1_000_000;
const PROBE = 4_000_000_000; // temporaries of steps that are only looked at
const MAX_STATES = 60_000;
const MAX_FORKS = 16;
const FIELDS = ["obj", "key", "val", "fn"];

/** names a program may take for granted, depending on where it is meant to run */
const MACHINE = new Set(["window", "self", "global", "frames", "document", "navigator", "location", "process", "require", "module", "exports", "__dirname", "__filename"]);

export class Restart { }

const OWN = new Set(["name", "length", "prototype", "caller", "arguments"]);

export class Lifter {
  /**
   * @param site what find.mjs found: {loop, path, guard}
   * @param outer for a single function (see entries.mjs): the variables around
   * it, by the name the runtime knows them under
   * @param steps for a program that runs in several calls (see steps.mjs): what
   * each of them declares
   */
  constructor(ast, site, { deadline, maxSteps, outer = null, steps = null, source = null } = {}) {
    this.site = site;
    this.outer = outer;
    this.steps = steps;
    this.stage = 0;
    this.limits = { deadline, maxSteps, source };
    this.start([]);
    this.ast = ast;
    this.live = new Set(); // slots and fields that are read before they are written
    this.containers = new Set(); // arrays that hold program values
    this.freeNames = new WeakMap();
    this.counters = onlyFeedThemselves(ast);
    this.identity = new WeakMap();
    this.identities = 0;
    this.nodeOf = new WeakMap(); // object literal -> syntax node, while booting
  }

  // -------------------------------------------------------------------- boot
  start(machine) {
    const I = (this.I = new Evaluator({ ...this.limits, machine, deep: this.deep }));
    const all = [this.site, ...(this.site.copies ?? [])];
    I.haltLoops = new Set(all.map((s) => s.loop));
    I.guards = new Set(all.map((s) => s.guard).filter(Boolean));
    I.ancestorNodes = new Set(all.flatMap((s) => s.path));
    I.tuples = new WeakSet();
  }

  /** interpreters that call themselves need more than this class has */
  get deep() { return false; }

  /** tell apart states by the constants among the program's operands */
  get literal() { return false; }

  boot() {
    const I = this.I;
    I.hooks = {
      alloc: (o, node) => { if (node) this.nodeOf.set(o, node); return o; },
      isCell: () => false, read() {}, write() {}, needed() {}, scopeSet: () => false, helper: (f, args, run) => run(), isScope: () => false, marker: () => false,
      emit: () => { throw new PeError("program value before the VM started"); },
      effect: () => { throw new PeError("program value before the VM started"); },
    };
    try {
      I.program(this.ast)();
    } catch (e) {
      if (e instanceof Halt) return this.entry(e.env);
      const missing = e instanceof GuestThrow && e.value instanceof ReferenceError && /^(\S+) is not defined$/.exec(e.value.message)?.[1];
      if (missing && MACHINE.has(missing) && !I.machine.includes(missing)) {
        this.start([...I.machine, missing]);
        return this.boot();
      }
      if (e instanceof GuestThrow) throw new PeError("the runtime failed to start: " + (e.value?.message ?? String(e.value)));
      throw e;
    }
    throw new PeError("the VM was never started");
  }

  /** the call that led to the loop, to be made again while lifting */
  entry(env) {
    const I = this.I;
    let e = env;
    while (e && !e.scope.isFunction) e = e.p;
    if (!e?.fn) throw new PeError("the dispatch loop is not inside a function");
    const arrow = !e.scope.names.has("arguments");
    if (this.deep && !I.meta.get(e.fn).node.params.length && (arrow || !e.v[1].length)) {
      // whatever led to the loop happens once: it is part of how the runtime starts
      this.midway = true;
      this.epoch = I.count + 1;
      return { call: () => I.reached(env), start: env, thisv: undefined, args: [] };
    }
    const thisv = arrow ? undefined : e.v[0];
    const args = arrow ? this.loopArguments(e) : e.v[1];
    const known = [thisv, ...args].map((o) => I.order.get(o)).filter((n) => n !== undefined);
    this.epoch = Math.min(...known, I.order.get(e));
    return { call: e.fn, thisv, args };
  }

  loopArguments(e) {
    const { node } = this.I.meta.get(e.fn);
    return node.params.map((p) => (p.type === "Identifier" ? e.v[e.scope.names.get(p.name)] : undefined));
  }

  // -------------------------------------------------------------------- lift
  program() {
    const root = this.boot();
    if (this.outer) this.marks(root);
    const reached = (this.reached = [root.thisv, ...root.args]);
    if (this.steps) {
      const { global } = this.I.host;
      root.call = global[STEP];
      delete global[STEP];
      root.thisv = undefined;
      root.args = [];
    }
    this.found = [];
    this.slots = new Map(); // variables of the runtime that change while it runs
    this.touched = new Map(); // arrays made while booting that change later -> what they held
    this.changing = new Set(); // literals whose objects are changed by later steps
    this.fixed = new Set(); // objects made on the way to the loop that are not
    this.caches = new Map(); // lookup tables the runtime fills on demand, as they were
    this.promoted = new Set(); // those of them that are used as a stack
    this.install();
    this.I.lifting = true;
    this.booted = this.I.count;
    this.mutated = new Set(); // objects of the first call that change later
    this.rootHeap = this.contents(this.reach(reached, true));
    for (let round = 0; ; round++) {
      if (round > 200) throw new PeError("the machine state could not be described");
      try {
        return this.attempt(root);
      } catch (e) {
        if (!(e instanceof Restart)) throw e;
      }
    }
  }

  attempt(root) {
    this.functions = [];
    this.byKey = new Map();
    this.fixed.clear();
    this.sites = new Map();
    this.cells = new WeakMap();
    this.cellCount = 0;
    this.records = new Map(); // variables that hold something of the runtime's (see isRecord)
    this.cellOf = new Map(); // by number, as a state's key names them
    this.states = 0;
    this.registers = new Map();
    this.listing = new Map();
    this.put(this.rootHeap);
    this.put(this.touched);
    this.put(this.caches);
    this.resetSlots();
    if (this.outer) this.surround();
    const main = { id: 0, info: { name: "", arrow: false, async: false }, root: true, heap: new Map([...this.rootHeap, ...this.touched]), call: root.call, start: root.start, thisv: root.thisv, args: root.args };
    if (this.outer) {
      main.callable = true;
      main.thisv = this.given.self(sym("this", { of: main }), main.thisv);
      main.args = main.args.map((a) => this.given.self(sym("this", { of: main }), this.given.args(sym("args", { of: main }), a)));
      for (const a of main.args) if (main.heap.has(a) && Array.isArray(a)) main.heap.set(a, a.slice());
    }
    this.functions.push(main);
    this.current = main;
    this.markCells(this.steps ? this.reached : [main.thisv, ...main.args]);
    for (let i = 0; i < this.functions.length; i++) this.lift(this.functions[i]);
    this.link();
    return this.functions;
  }

  /** find what the caller of the runtime supplied among the loop's arguments */
  marks(root) {
    const all = [root.thisv, ...root.args];
    const args = all.find((v) => Array.isArray(v) && v[0] === MARK.args);
    // the same values one by one, in an array the runtime may write to
    const list = all.find((v) => Array.isArray(v) && v[0] === MARK.args + 0) ?? all.findLast((v) => Array.isArray(v) && !v.length);
    const self = all.find((v) => isPlain(v) && !Array.isArray(v) && v[MARK.self] === 1);
    this.scope = all.find((v) => isPlain(v) && !Array.isArray(v) && v[MARK.scope] === 1);
    if (!args && !list) throw new PeError("the runtime repacks its arguments");
    // variables around the function, handed over in an array
    this.scopes = all.find((v) => Array.isArray(v) && v[0] === MARK.scope + 0) ?? null;
    const swap = (mark) => (by, v) => (mark && v === mark ? by : v);
    this.given = {
      args: args ? swap(args) : (by, v) => { if (v === list) list.forEach((_, key) => { v[key] = sym("member", { obj: by, key }); }); return v; },
      self: swap(self),
    };
  }

  /** the variables around the function, which it shares with code that is not lifted */
  surround() {
    if (!this.scope && !this.scopes) return;
    const elsewhere = { id: -1 };
    const vars = new Map();
    for (const [key, name] of this.outer) {
      const v = new opt.Var(elsewhere);
      v.captured = v.keep = v.external = true;
      v.name = name;
      vars.set(key, v);
    }
    if (this.scopes) {
      const now = this.scopes.map((_, i) => sym("var", { v: vars.get(String(i)) }));
      now.forEach((s, i) => { this.scopes[i] = s; });
      this.rootHeap.set(this.scopes, now);
      return;
    }
    this.cells.set(this.scope, { id: ++this.cellCount, vars, fn: elsewhere, parent: null, entry: true });
  }

  /** scope objects that existed before the loop was entered */
  markCells(roots) {
    this.phase = "root";
    this.ordinal = 0;
    this.effects = [];
    for (const o of this.reach(roots, true)) {
      const node = this.nodeOf.get(o);
      if (node) this.classify(o, node, true);
    }
  }

  install() {
    const L = this;
    Object.assign(this.I.hooks, {
      alloc: (o, node) => { if (node) L.nodeOf.set(o, node); return L.classify(o, node, false); },
      isCell: (o) => L.cells.has(o),
      cellGet: (o, k) => L.cellGet(o, k),
      cellSet: (o, k, v) => L.cellSet(o, k, v),
      cellHas: (o, k, inherit) => L.cellHas(o, k, inherit),
      cellParent: (o) => L.cells.get(o).parent,
      emit: (k, props) => L.emit(k, props),
      effect: (x) => { L.effects.push(x); },
      closure: (f) => L.closure(f),
      decide: (c) => L.decide(c),
      readSlot: (env, i) => L.readSlot(env, i),
      writeSlot: (env, i) => L.writeSlot(env, i),
      read: (o, k) => L.readField(o, k),
      write: (o, k, v) => L.writeField(o, k, v),
    });
  }

  emit(k, props) {
    const dst = this.tempBase + this.temps++;
    if (this.temps > 4000) throw new PeError("a handler does too much");
    this.effects.push({ t: "set", dst, val: sym(k, props) });
    return sym("reg", { i: dst });
  }

  decide(cond) {
    if (this.taken < this.choices.length) return this.choices[this.taken++];
    throw new Fork(cond);
  }

  // ------------------------------------------------- which state is looked at
  isStatic(o) {
    if (this.fixed.has(o)) return true;
    const born = this.I.order.get(o);
    if (!(born >= this.epoch)) return !this.promoted.has(o);
    return born <= this.booted && !(o instanceof Env) && !this.mutated.has(o);
  }

  slotKey(env, i) { return `${env.scope.id}:${i}`; }

  /** `env.v[i]` of a variable that outlives this step */
  readSlot(env, i) {
    const born = this.I.order.get(env);
    if (born > this.stepStart) return;
    const key = this.slotKey(env, i);
    if (born < this.epoch || born === undefined) {
      // a call always starts from the same values
      if (this.phase === "entry" || !this.slots.has(key) || this.counters.has(this.slots.get(key).name)) return;
    }
    if (this.live.has(key) || this.written.get(env)?.has(i)) return;
    this.found.push(key);
  }

  writeSlot(env, i) {
    const born = this.I.order.get(env);
    if (born > this.stepStart) return;
    if (born === undefined || born < this.epoch) {
      const key = this.slotKey(env, i);
      if (!this.slots.has(key)) {
        const name = [...env.scope.names.keys()][i];
        this.slots.set(key, { key, name, env, i, first: env.v[i] });
        // earlier steps may have read it as a constant
        this.restart = true;
      }
    }
    let w = this.written.get(env);
    if (!w) this.written.set(env, (w = new Set()));
    w.add(i);
  }

  readField(o, k) {
    if (Array.isArray(o) || typeof o !== "object" || !isPlain(o) || this.I.order.get(o) > this.stepStart || this.isStatic(o)) return;
    const key = "." + String(k);
    if (this.live.has(key) || this.written.get(o)?.has(k)) return;
    this.found.push(key);
  }

  writeField(o, k) {
    if (this.fixed.has(o)) { this.changing.add(this.nodeOf.get(o)); this.restart = true; }
    const born = this.I.order.get(o);
    if (born >= this.epoch && born <= this.booted && !this.mutated.has(o)) { this.mutated.add(o); this.restart = true; }
    if (!Array.isArray(o) && !(born >= this.epoch) && isPlain(o) && !this.caches.has(o)) this.caches.set(o, { ...o });
    if (Array.isArray(o) && this.isStatic(o)) {
      if (!this.touched.has(o)) this.touched.set(o, o.slice());
      if (k === "pop" || k === "shift" || k === "splice") { this.promoted.add(o); this.restart = true; }
    }
    let w = this.written.get(o);
    if (!w) this.written.set(o, (w = new Set()));
    w.add(k);
  }

  /**
   * Tables a call makes on its way to the loop (a decoded function, say) and
   * that never change afterwards are constants, not machine state.
   */
  fix(tree) {
    if (tree.t === "fork") { this.fix(tree.yes); this.fix(tree.no); return; }
    if (tree.t !== "next") return;
    const { saved } = tree.state;
    const pure = new Map();
    const check = (v) => {
      if (v === null || typeof v !== "object") return typeof v !== "function" || this.isStatic(v) || !!this.I.host.nameOf(v);
      if (v instanceof Sym || v instanceof Env || this.cells.has(v)) return false;
      if (!isPlain(v)) return true;
      if (this.isStatic(v)) return true;
      if (pure.has(v)) return pure.get(v);
      pure.set(v, false);
      const node = this.nodeOf.get(v);
      // every part is looked at: one that is constant may sit in one that is not
      const parts = Object.values(Object.getOwnPropertyDescriptors(v)).map((d) => !d.get && !d.set && check(d.value));
      const ok = !!node && !this.changing.has(node) && !this.holdsVariables(node) && !this.promoted.has(v) && parts.every(Boolean);
      pure.set(v, ok);
      return ok;
    };
    for (const o of [...saved.keys()]) if (!(o instanceof Env) && !this.isStatic(o)) check(o);
    for (const [o, ok] of pure) if (ok) this.fixed.add(o);
  }

  /** objects made here are scopes of the program */
  holdsVariables() { return false; }

  resetSlots() {
    for (const s of this.slots.values()) s.env.v[s.i] = s.first;
    for (const o of this.promoted) this.put([[o, this.touched.get(o)]]);
  }

  // -------------------------------------------------------------------- cells
  /** scope objects become variables: recognise them where they are made */
  classify(o, node, existing) {
    if (this.cells.has(o)) return o;
    if (node === "create") return this.cell(o, Object.getPrototypeOf(o), {}, false);
    if (!node || node.type !== "ObjectExpression") return o;
    const shape = (node.cellShape ??= boxShape(node));
    if (shape === "box") return this.cell(o, null, o, existing);
    if (shape === "link") {
      const keys = Object.keys(o);
      const arrays = keys.filter((k) => Array.isArray(o[k]));
      const alike = (p) => p === null || (isPlain(p) && !Array.isArray(p) && keys.join() === Object.keys(p).join());
      if (arrays.length === 1 && alike(o[keys[0]])) o[arrays[0]] = this.cell(o[arrays[0]], null, o[arrays[0]], existing);
    }
    return o;
  }

  cell(o, parent, initial, existing) {
    const site = `${this.current.id}|${this.phase}|${this.ordinal++}`;
    let made = this.sites.get(site);
    const fresh = !made;
    if (!made) {
      made = o;
      this.sites.set(site, o);
      this.cells.set(o, { id: ++this.cellCount, vars: new Map(), fn: this.current, parent, entry: this.phase === "entry" || this.phase === "root" });
      this.cellOf.set(this.cellCount, o);
    }
    // what it holds from the start
    for (const k of Object.keys(initial)) {
      const v = fresh ? o[k] : initial[k];
      if (existing) this.variable(made, k);
      else this.cellSet(made, k, v);
    }
    return made;
  }

  variable(o, k) {
    const c = this.cells.get(o);
    k = String(k);
    let v = c.vars.get(k);
    if (!v) {
      v = new opt.Var(c.fn);
      v.captured = v.keep = true;
      if (/^[A-Za-z_$][\w$]*$/.test(k) && !this.isBox(o)) v.hint = k;
      v.entry = c.entry;
      c.vars.set(k, v);
    }
    return v;
  }

  owner(o, k) {
    for (let c = o; c && this.cells.has(c); c = this.cells.get(c).parent) if (this.cells.get(c).vars.has(String(k))) return c;
    return null;
  }

  cellHas(o, k, inherit) { return inherit ? !!this.owner(o, k) : this.cells.get(o).vars.has(String(k)); }

  cellGet(o, k) {
    if (Array.isArray(o)) { if (typeof k !== "number") return k === "length" ? o.length : Array.prototype[k]; }
    else if (!this.isBox(o)) { o = this.owner(o, k); if (!o) return undefined; }
    const kept = this.records.get(`${this.cells.get(o).id}.${k}`);
    if (kept) return kept.value;
    return this.emit("var", { v: this.variable(o, k) });
  }

  isBox(o) { return Object.getPrototypeOf(o) === Object.prototype; }

  cellSet(o, k, v) {
    if (Array.isArray(o) && k === "length") return;
    const known = this.cells.get(o).vars.has(String(k));
    const dst = this.variable(o, k);
    const place = `${this.cells.get(o).id}.${k}`;
    if (this.isRecord(v)) { this.records.set(place, { cell: o, value: v }); return; }
    this.records.delete(place);
    // markers such as "not initialised yet" are the runtime's own
    if (v !== null && (typeof v === "object" || typeof v === "symbol") && !(v instanceof Sym) && !this.I.host.nameOf(v) && (typeof v === "symbol" || (isPlain(v) && !Array.isArray(v) && this.isStatic(v)))) return;
    if (v === undefined && !known && this.phase === "entry") return;
    this.effects.push({ t: "setVar", v: dst, val: this.I.value(v) });
  }

  // -------------------------------------------------------- machine state
  /** an object of the runtime with functions of its own, such as a running iteration, is no value of the program */
  isRecord(v) {
    const node = v !== null && typeof v === "object" && this.nodeOf.get(v);
    if (!node || node.type !== "ObjectExpression" || this.cells.has(v)) return false;
    return (node.isRecord ??= node.properties.some((p) => p.type === "ObjectMethod" || (p.type === "ObjectProperty" && /Function/.test(p.value.type))));
  }

  /** objects that belong to the machine state */
  reach(roots, all = false) {
    const seen = new Set();
    const visit = (v) => {
      if (v === null || (typeof v !== "object" && typeof v !== "function") || v instanceof Sym || seen.has(v)) return;
      if (this.cells?.has(v)) return;
      if (typeof v === "function") { const m = this.I.meta.get(v); if (m && !all && !this.isStatic(v)) visit(m.env); return; }
      if (v instanceof Env) {
        if (this.isStatic(v)) return;
        seen.add(v);
        for (const x of v.v) visit(x);
        visit(v.p);
        return;
      }
      if (!isPlain(v) || (!all && this.isStatic(v)) || (all && seen.size > 5000)) return;
      seen.add(v);
      if (Array.isArray(v)) v.forEach(visit); else for (const k of Object.keys(v)) { const d = Object.getOwnPropertyDescriptor(v, k); if (!d.get && !d.set) visit(d.value); }
    };
    roots.forEach(visit);
    return seen;
  }

  /** a value of the program, or a new object with one in it */
  mentions(v, depth = 0) {
    if (v instanceof Sym) return v.k !== "this" && v.k !== "args";
    return depth < 4 && isPlain(v) && !this.isStatic(v) && Object.values(v).some((x) => this.mentions(x, depth + 1));
  }

  contents(objects) {
    const out = new Map();
    for (const o of objects) out.set(o, o instanceof Env ? o.v.slice() : o instanceof Map ? new Map(o) : Array.isArray(o) ? o.slice() : { ...o });
    return out;
  }

  put(saved) {
    for (const [o, c] of saved) {
      if (this.fixed.has(o)) continue;
      if (o instanceof Env) { for (let i = 0; i < c.length; i++) o.v[i] = c[i]; o.v.length = c.length; }
      else if (o instanceof Map) { o.clear(); for (const [k, v] of c) o.set(k, v); }
      else if (Array.isArray(o)) { o.length = c.length; for (let i = 0; i < c.length; i++) o[i] = c[i]; }
      else {
        for (const k of Object.keys(o)) if (!(k in c)) delete o[k];
        for (const k of Object.keys(c)) if (o[k] !== c[k]) o[k] = c[k];
      }
    }
  }

  idOf(o) {
    let i = this.identity.get(o);
    if (i === undefined) this.identity.set(o, (i = ++this.identities));
    return i;
  }

  /**
   * Describe the state reachable from `env`: its key, a copy that `restore`
   * puts back, and the registers its program values have to be moved to.
   */
  capture(env, settle, names = null) {
    const scopes = new Map();
    const parts = [], saved = new Map(), moves = [], seen = new Map(), stacks = [], cells = new Set();
    const put = (s) => parts.push(s);
    const register = (path, v) => {
      let i = this.registers.get(path);
      if (i === undefined) this.registers.set(path, (i = this.registers.size));
      if (this.deep && settle) this.fed(path, v);
      moves.push([i, this.I.value(v)]);
      return sym("reg", { i });
    };
    const constant = (v) => v.k === "this" || v.k === "args";
    const visit = (v, path, edge, inContainer) => {
      if (v instanceof Sym) {
        if (constant(v) && (!inContainer || (this.literal && v.k === "this"))) { put(v.k + v.of.id); return v; }
        if (!settle && this.deep) { put("u"); return this.unknown(); }
        if (!settle) { put("?"); return v; }
        put("R");
        return register(path, v);
      }
      const type = typeof v;
      if (v === null || (type !== "object" && type !== "function")) {
        if (inContainer && settle && (!this.literal || this.scattered || (type === "number" && this.counts(path, v)))) { put("R"); return register(path, v); }
        put(Object.is(v, -0) ? "-0" : type === "string" ? JSON.stringify(v) : type === "symbol" ? "s" : String(v));
        return v;
      }
      const cell = this.cells.get(v);
      if (cell) { cells.add(v); put("c" + cell.id); return v; }
      if (seen.has(v)) { put("@" + seen.get(v)); return v; }
      if (this.I.host.nameOf(v) && inContainer && settle) { put("R"); return register(path, v); }
      if (type === "function") {
        const m = this.I.meta.get(v);
        if (inContainer && settle) { put("R"); return register(path, v); }
        if (!m || this.isStatic(v)) { put("#" + this.idOf(v)); return v; }
        seen.set(v, seen.size);
        put("f" + this.I.id(m.node));
        visit(m.env, path + "()", edge, false);
        // what the runtime has to remember of a function it may keep there
        if (this.deep) for (const k of Object.getOwnPropertyNames(v)) if (!OWN.has(k)) { put(`.${k}=`); visit(v[k], `${path}.${k}`, `${edge}.${k}`, false); }
        return v;
      }
      if (v instanceof Env) {
        if (this.isStatic(v)) { put("#"); return v; }
        seen.set(v, seen.size);
        const copy = v.v.slice();
        saved.set(v, copy);
        put("E" + v.scope.id + "(");
        // an interpreter that called itself has several of the same scope
        const again = scopes.get(v.scope) ?? 0;
        scopes.set(v.scope, again + 1);
        const old = !(this.I.order.get(v) > this.booted); // helpers the function calls may need it
        for (const [name, i] of v.scope.names) {
          const key = this.slotKey(v, i);
          if (names ? !(names.has(name) || (this.deep && old)) || (this.deep && !this.live.has(key)) : !this.live.has(key)) { copy[i] = undefined; continue; }
          if (this.deep && settle && !again && v.v[i] instanceof Sym && !constant(v.v[i])) this.varies(key, name);
          if (this.deep && settle && !again && !(v.v[i] instanceof Sym) && this.widen(key, name, v.v[i])) { put("R,"); copy[i] = register(again ? `${key}'${again}` : key, v.v[i]); continue; }
          copy[i] = visit(v.v[i], again ? `${key}'${again}` : key, key, false);
          put(",");
        }
        put(")");
        visit(v.p, path + "^", edge, false);
        return v;
      }
      if (this.deep && v instanceof Map && !this.isStatic(v)) {
        seen.set(v, seen.size);
        const copy = new Map();
        saved.set(v, copy);
        put("M{");
        for (const [k, x] of v) {
          if (!settle && x instanceof Sym && !constant(x)) this.unsettled(v, k);
          put(typeof k === "object" ? "#" + this.idOf(k) : String(k));
          put(":");
          if (settle && x !== VAR && this.loose(`${path}.${String(k)}`, x)) { put("R,"); copy.set(k, register(`${path}.${String(k)}`, x)); continue; }
          copy.set(k, x === VAR ? x : visit(x, `${path}.${String(k)}`, edge + ".get", !this.isRecord(x)));
          put(x === VAR ? "v," : ",");
        }
        // what else hangs on it, such as the scope around this one
        for (const k of Object.keys(v)) if (v[k] !== null && typeof v[k] === "object") { put(k + "="); visit(v[k], `${path}.${k}`, edge + "." + k, false); }
        put("}");
        return v;
      }
      if (!isPlain(v) || this.isStatic(v)) { put("#" + this.idOf(v)); return v; }
      seen.set(v, seen.size);
      if (Array.isArray(v)) {
        const tuple = this.I.tuples.has(v);
        if (v.length && v.every((x) => x === VAR)) { put(`v[${v.length}]`); saved.set(v, v.slice()); return v; }
        if (inContainer && settle) { seen.delete(v); put("R"); return register(path, v); }
        let holds = this.containers.has(edge) && !tuple;
        if (!holds && settle && !tuple && v.some((x) => x instanceof Sym && !constant(x))) { this.containers.add(edge); this.restart = true; }
        const copy = v.slice();
        saved.set(v, copy);
        if (holds) {
          const at = parts.length;
          let own = "";
          const kinds = [];
          for (let i = 0; i < v.length; i++) {
            const from = parts.length;
            if (this.literal) kinds.push("");
            copy[i] = visit(v[i], `${path}[${i}]`, edge + "[]", true);
            if (this.literal) kinds[i] = parts.slice(from).join("");
            if (this.isRecord(v[i])) own += `${i}:${parts.slice(from).join("")};`;
          }
          if (this.literal) {
            put("]");
            const runs = [];
            v.forEach((x, i) => { if (kinds[i] !== "R") return; if (kinds[i - 1] === "R") runs.at(-1).push(i); else runs.push([i]); });
            stacks.push({ path, runs, kinds, from: at, to: parts.length });
            return v;
          }
          parts.length = at;
          put("[" + v.length + own + "]");
          if (!own) stacks.push({ path, length: v.length, at });
          return v;
        }
        put("[");
        for (let i = 0; i < v.length; i++) {
          const place = `${path}[${i}]`;
          copy[i] = settle && this.literal && !(v[i] instanceof Sym && constant(v[i])) && !(typeof v[i] === "string" && /^[\w$]+$/.test(v[i])) && this.loose(place, v[i]) ? (put("R"), register(place, v[i])) : visit(v[i], place, edge + "[]", holds);
          put(",");
        }
        put("]");
        return v;
      }
      if (inContainer && settle && !this.isRecord(v)) { seen.delete(v); put("R"); return register(path, v); }
      const copy = {};
      saved.set(v, copy);
      put("{");
      for (const k of Object.keys(v)) {
        const d = Object.getOwnPropertyDescriptor(v, k);
        if (d.get || d.set) throw new PeError("the machine state has accessors");
        if (d.value === VAR) { put(k + "=v,"); copy[k] = VAR; continue; }
        if (this.deep && !settle && d.value instanceof Sym && !constant(d.value)) this.unsettled(v, k);
        const program = this.literal && settle && this.mentions(d.value);
        if (!program && !this.live.has("." + k) && !/^\d+$/.test(k)) { copy[k] = d.value; continue; }
        put(k + ":");
        if (this.deep && settle && ((typeof d.value === "function" && this.nodeOf.has(v)) || this.isDynamic(v, k)) && this.loose(`${path}.${k}`, d.value)) { put("R,"); copy[k] = register(`${path}.${k}`, d.value); continue; }
        copy[k] = visit(d.value, `${path}.${k}`, "." + k, false);
        put(",");
      }
      put("}");
      if (this.deep) { const up = Object.getPrototypeOf(v); if (up && up !== Object.prototype) { put("^"); visit(up, path + "^", edge + "^", false); } }
      return v;
    };
    visit(env, "", "", false);
    this.surroundings(visit, put, settle);
    const slots = new Map();
    if (settle) for (const s of this.slots.values()) {
      if (!this.live.has(s.key)) continue;
      put(s.key + "=");
      slots.set(s.key, visit(s.env.v[s.i], s.key, s.key, false));
    }
    const records = new Map();
    if (settle) for (const [place, { cell, value }] of this.records) {
      if (!cells.has(cell)) continue;
      put(place + "=");
      records.set(place, { cell, value: visit(value, place, place, false) });
    }
    for (const o of this.touched.keys()) if (!saved.has(o)) saved.set(o, o.slice()); // filled while running
    if (this.midway) for (const o of this.caches.keys()) if (!saved.has(o)) saved.set(o, { ...o });
    const key = parts.join("");
    if (this.literal) return { key, shape: outline(parts, stacks), stacks, saved, slots, records, moves, env };
    for (const x of stacks) parts[x.at] = "[*]";
    return { key, shape: stacks.length ? parts.join("") : key, stacks, saved, slots, records, moves, env };
  }

  /** what else the state consists of (see nested.mjs) */
  surroundings() {}

  /**
   * Some compilers leave the value of a statement on the stack, so that the
   * same instruction is reached with different depths. Only the top of the
   * stack is in use then: move it to where it was the first time.
   */
  align(state, byKey, byShape) {
    if (byKey.has(state.key)) return state;
    const known = byShape.get(state.shape);
    if (!known || known.stacks.length !== state.stacks.length) return state;
    const values = new Map(state.moves);
    const reg = (path) => { let i = this.registers.get(path); if (i === undefined) this.registers.set(path, (i = this.registers.size)); return i; };
    const moved = new Set(), extra = [];
    state.stacks.forEach((s, n) => {
      const to = known.stacks[n];
      for (let i = 0; i < s.length; i++) moved.add(reg(`${s.path}[${i}]`));
      for (let i = 0; i < to.length; i++) {
        const from = s.length - to.length + i;
        extra.push([reg(`${to.path}[${i}]`), from >= 0 ? values.get(reg(`${s.path}[${from}]`)) : undefined]);
      }
    });
    return { ...known, moves: [...state.moves.filter(([i]) => !moved.has(i)), ...extra] };
  }

  /**
   * A decryption key left over from the previous instruction makes two states
   * look different although the next instruction starts by replacing it: they
   * are the same when one step from either does the same and ends the same.
   */
  unify(state, byKey, loose) {
    if (byKey.has(state.key)) return state;
    for (const known of loose.get(roughly(state.key)) ?? []) {
      if (this.sameTree(this.probe(known), this.probe(state), 0)) return { ...known, moves: state.moves };
    }
    return state;
  }

  /**
   * Leaving a block early can leave its scope behind, one more on every round
   * of the loop. An instruction belongs to one depth: reached with a scope
   * below the one it had, what lies in between is out of reach by name.
   */
  leaked(state, byKey, nested) {
    if (byKey.has(state.key)) return state;
    const ids = (key) => key.match(CELL) ?? [];
    const mine = ids(state.key);
    for (const known of nested.get(state.key.replace(CELL, "c")) ?? []) {
      const theirs = ids(known.key);
      if (theirs.every((c, i) => c === mine[i] || this.within(mine[i], c))) return { ...known, moves: state.moves };
    }
    return state;
  }

  within(inner, outer) {
    const wanted = this.cellOf.get(Number(outer.slice(1)));
    for (let c = this.cellOf.get(Number(inner.slice(1))); c && this.cells.has(c); c = this.cells.get(c).parent) if (c === wanted) return true;
    return false;
  }

  probe(state) {
    const { phase, nextTemp } = this;
    this.phase = "probe";
    this.nextTemp = PROBE;
    state.next ??= this.explore(() => this.restore(state), () => this.resume(state.env));
    this.phase = phase;
    this.nextTemp = nextTemp;
    return state.next;
  }

  /**
   * The program handed over a value and stopped; its caller stores that and
   * calls again, which carries on where it was.
   */
  proceed(result) {
    if (!this.steps || !this.current.root) return result;
    const { call } = this.current;
    const { reached } = this.I;
    for (;;) {
      const { name } = this.steps[this.stage];
      this.I.reached = () => new Ret(result);
      let value;
      try { value = call(); } finally { this.I.reached = reached; }
      if (name) this.effects.push({ t: "setGlobal", name, val: this.I.value(value) });
      if (++this.stage >= this.steps.length) return undefined;
      result = call();
    }
  }

  restore(state) {
    this.stage = state.stage ?? 0;
    this.records = new Map(state.records);
    // a table and what it was made from have to fit together
    if (this.midway) for (const all of [this.touched, this.caches]) for (const [o, first] of all) if (!state.saved.has(o)) this.put([[o, first]]);
    this.put(state.saved);
    for (const s of this.slots.values()) s.env.v[s.i] = state.slots.has(s.key) ? state.slots.get(s.key) : undefined;
  }

  // ----------------------------------------------------------------- closures
  names(node) {
    let set = this.freeNames.get(node);
    if (!set) this.freeNames.set(node, (set = mentioned(node)));
    return set;
  }

  /** the variables a function needs once it is called */
  uses({ node }) { return this.names(node); }

  closure(f) {
    const m = this.I.meta.get(f);
    if (this.isStatic(f) && f !== this.functions[0].call) {
      // a helper of the runtime handed to the program
      const key = "static" + this.idOf(f);
      return this.func(key, f, new Map(), m);
    }
    const state = this.capture(m.env, false, this.uses(m));
    if (state.key.includes("?")) throw new PeError("a function captures an intermediate value");
    return this.func(`${this.I.id(m.node)}|${state.key}`, f, state.saved, m);
  }

  func(key, f, heap, m) {
    let fn = this.byKey.get(key);
    if (!fn) {
      const { node } = m;
      fn = {
        id: this.byKey.size + 1, call: f, heap, parent: this.current,
        info: { name: f.name, arrow: node.type === "ArrowFunctionExpression", async: !!node.async, generator: !!node.generator, method: !!node.method },
      };
      fn.thisv = sym("this", { of: fn });
      fn.args = sym("args", { of: fn });
      this.byKey.set(key, fn);
      if (this.byKey.size > 5000) throw new PeError("too many functions");
      if (fn.info.generator) throw new PeError("generator functions are not supported yet");
    }
    if (!fn.listed && this.phase !== "probe") { fn.listed = true; this.functions.push(fn); }
    return sym("closure", { fn });
  }

  // ------------------------------------------------------------ running steps
  /** a runtime may have a copy of its loop for callbacks, or for async functions */
  siteOf(env) {
    const { node } = this.I.loopParts.get(env.scope);
    return this.site.copies?.find((s) => s.loop === node) ?? this.site;
  }

  /** leave the loop's function the way the iteration says */
  resume(env, thrown = null) {
    const loop = this.I.loopParts.get(env.scope);
    const ancestors = this.siteOf(env).path.map((n) => this.I.ancestors.get(n)).filter(Boolean);
    let c;
    const guard = (f) => {
      try { c = f(); thrown = null; } catch (e) { if (!(e instanceof GuestThrow)) throw e; thrown = e; }
    };
    if (!thrown) guard(() => loop.iterate(env));
    let { scope } = loop, at = env;
    for (const a of ancestors) {
      while (scope !== a.scope) { scope = scope.parent; at = at.p; }
      if (!thrown) guard(() => a.after(at, c));
      else if (thrown.value instanceof Error) throw new Report(thrown.value);
      else if (a.caught) { const { value } = thrown; guard(() => a.caught(at, value)); }
    }
    if (thrown) throw thrown;
    return this.proceed(c instanceof Ret ? c.v : undefined);
  }

  /** every way one step can go, as a tree of conditions */
  explore(prepare, run) {
    const base = (this.tempBase = this.nextTemp);
    let used = 0;
    const go = (choices) => {
      if (choices.length > MAX_FORKS) throw new PeError("a handler branches too much");
      prepare();
      this.stepStart = this.I.count;
      this.tempBase = base;
      this.temps = 0;
      this.ordinal = 0;
      this.choices = choices;
      this.taken = 0;
      this.effects = [];
      this.written = new Map();
      this.found = [];
      this.I.trip = null;
      let out;
      try {
        out = { t: "ret", val: run() };
      } catch (e) {
        if (e instanceof Fork) {
          used = Math.max(used, this.temps);
          const at = this.effects.length;
          this.found = [];
          return this.merge({ t: "fork", cond: e.cond, at, effects: this.effects, yes: go([...choices, true]), no: go([...choices, false]) });
        }
        if (e instanceof Halt) {
          out = { t: "next", state: this.capture(e.env, true) };
          if (this.steps && this.current.root) {
            const { state } = out;
            state.stage = this.stage;
            state.key = `${this.stage}:${state.key}`;
            state.shape = `${this.stage}:${state.shape}`;
          }
        }
        else if (e instanceof Report || e.value instanceof Error) out = { t: "bad", error: e.error ?? e.value };
        else if (e instanceof GuestThrow) out = { t: "thr", val: e.value };
        else if (this.deep && this.found.length && !(e instanceof Restart)) {
          // no wonder it failed: it read what earlier steps should have kept
          for (const k of this.found) this.live.add(k);
          throw new Restart();
        } else throw e;
      }
      if ("val" in out) out.val = this.finish(out);
      // what an error report looks at does not matter
      if (this.found.length && !(!this.deep && out.t === "bad" && this.I.reports.has(out.error))) { for (const k of this.found) this.live.add(k); this.restart = true; }
      out.effects = this.effects;
      used = Math.max(used, this.temps);
      return out;
    };
    const tree = go([]);
    this.nextTemp += used + 1;
    if (this.restart) { this.restart = false; throw new Restart(); }
    return tree;
  }

  finish(out) {
    const v = out.val;
    if (this.current.root && !this.current.callable && out.t === "ret") return undefined;
    // the interpreter answers with a record that its caller unpacks
    if (out.t === "ret" && isPlain(v) && !Array.isArray(v) && this.isStatic(v) && !this.I.host.nameOf(v)) return this.unpack(v);
    return this.I.value(v);
  }

  unpack(v) {
    const { current: fn } = this;
    const keep = this.effects;
    this.put(fn.heap);
    this.resetSlots();
    this.choices = fn.entryChoices ?? [];
    this.taken = 0;
    this.effects = [];
    this.phase = "leave";
    const { reached } = this.I;
    this.I.reached = () => { this.effects = keep; return new Ret(v); };
    try {
      return this.I.value(this.I.meta.get(fn.call).run(fn.thisv, fn.args));
    } catch (e) {
      if (e instanceof Fork) throw new PeError("the way out of the interpreter depends on program values");
      throw e;
    } finally {
      this.I.reached = reached;
    }
  }

  merge(node) {
    const { yes, no } = node;
    // the runtime's own error reports stand for what the operation itself throws
    if (yes.t === "bad" && no.t === "bad") return yes;
    if (yes.t === "bad" && no.t !== "bad") return no;
    if (no.t === "bad" && yes.t !== "bad") return yes;
    if (this.sameTree(yes, no, node.at)) return yes;
    return node;
  }

  sameTree(a, b, from) {
    if (a.t !== b.t || a.effects.length !== b.effects.length) return false;
    for (let i = from; i < a.effects.length; i++) if (!sameEffect(a.effects[i], b.effects[i])) return false;
    switch (a.t) {
      case "next": return a.state.key === b.state.key && a.state.moves.length === b.state.moves.length && a.state.moves.every((m, i) => m[0] === b.state.moves[i][0] && same(m[1], b.state.moves[i][1]));
      case "ret": case "thr": return same(a.val, b.val);
      case "bad": return true;
      default: return same(a.cond, b.cond) && a.at === b.at && this.sameTree(a.yes, b.yes, a.at) && this.sameTree(a.no, b.no, a.at);
    }
  }

  // ------------------------------------------------------------ control flow
  lift(fn) {
    this.current = fn;
    this.nextTemp = TEMP;
    const blocks = new Map(), byKey = new Map(), byShape = new Map(), work = [];
    const loose = new Map(), nested = new Map();
    const place = (state) => this.leaked(this.unify(this.align(state, byKey, byShape), byKey, loose), byKey, nested);
    let nextId = 0;
    const cfg = (fn.cfg = { blocks, entry: 0 });
    const add = (stack) => {
      if (++this.states > MAX_STATES) throw new PeError("the program is too large to lift");
      const b = { id: nextId++, stmts: [], term: null, stack };
      blocks.set(b.id, b);
      return b;
    };

    const target = (state) => {
      let s = byKey.get(state.key);
      if (!s) {
        s = { state, id: -1, stack: null };
        byKey.set(state.key, s);
        const rough = roughly(state.key);
        loose.set(rough, [...(loose.get(rough) ?? []), state]);
        const flat = state.key.replace(CELL, "c");
        nested.set(flat, [...(nested.get(flat) ?? []), state]);
        if (!byShape.has(state.shape)) byShape.set(state.shape, state);
        s.stack = this.handlers(state, target, add, emitTree, place);
        s.id = add(s.stack).id;
        work.push(s);
      }
      return s;
    };

    /** go from `block` to a state, entering and leaving protected regions */
    const connect = (block, state) => {
      const s = target(state);
      let common = 0;
      while (common < block.stack.length && common < s.stack.length && block.stack[common].id === s.stack[common].id) common++;
      if (s.stack.length > common && block.stack.length > common) {
        const out = add(s.stack.slice(0, common));
        block.term = { t: "goto", to: out.id };
        block = out;
      }
      for (let i = common; i < s.stack.length; i++) {
        const inner = i + 1 === s.stack.length ? { id: s.id } : add(s.stack.slice(0, i + 1));
        block.term = { t: "try", body: inner.id, handler: s.stack[i].catch };
        if (i + 1 === s.stack.length) return;
        block = inner;
      }
      block.term = { t: "goto", to: s.id };
    };

    const emitTree = (block, node, from) => {
      if (node.t === "fork") {
        block.stmts.push(...node.effects.slice(from, node.at));
        const yes = add(block.stack), no = add(block.stack);
        block.term = { t: "if", c: node.cond, yes: yes.id, no: no.id };
        emitTree(yes, node.yes, node.at);
        emitTree(no, node.no, node.at);
        return;
      }
      block.stmts.push(...node.effects.slice(from));
      if (node.t === "ret") block.term = { t: "ret", val: node.val };
      else if (node.t === "thr") block.term = { t: "thr", val: node.val };
      else if (node.t === "bad" && this.I.vague.has(node.error)) {
        // this one can happen: do it again and take down what they say
        this.I.exact = true;
        throw new Restart();
      } else if (node.t === "bad") block.term = { t: "thr", val: sym("new", { fn: sym("glob", { name: node.error.name }), args: [node.error.message] }) };
      else {
        const state = place(node.state);
        this.settle(block, state.moves);
        connect(block, state);
      }
    };

    const first = add([]);
    this.phase = "entry";
    const start = this.explore(() => {
      this.put(fn.heap);
      this.resetSlots();
      this.records.clear();
      this.stage = 0;
    }, () => (fn.root ? fn.call.apply(fn.thisv, fn.args) : this.I.meta.get(fn.call).run(fn.thisv, fn.args)));
    this.fix(start);
    fn.entryChoices = [];
    for (let n = start; n.t === "fork"; n = n.yes) fn.entryChoices.push(true);
    emitTree(first, start, 0);
    while (work.length) {
      const s = work.pop();
      this.phase = s.id;
      const tree = this.explore(() => this.restore(s.state), () => this.resume(s.state.env));
      const block = blocks.get(s.id);
      emitTree(block, tree, 0);
    }
    cfg.entry = first.id;
  }

  /** the regions a state is protected by, outermost first */
  handlers(state, target, add, emitTree, place) {
    const { guard, path } = this.siteOf(state.env);
    if (!guard) return [];
    const exc = sym("exc");
    this.phase = "catch";
    const inside = !path.includes(guard);
    this.I.sprung = !inside;
    const tree = this.explore(() => this.restore(state), () => {
      if (!inside) return this.resume(state.env, new GuestThrow(exc));
      this.I.trip = guard;
      this.I.tripped = exc;
      return this.resume(state.env);
    });
    if (!this.I.sprung) return []; // the loop is left before it gets to the `try`
    return this.protect(tree, exc, target, add, emitTree, place);
  }

  /** what `tree` does with the exception is a handler, unless it passes it on */
  protect(tree, exc, target, add, emitTree, place) {
    if (tree.t === "thr" && tree.val === exc) return [];
    if (tree.t !== "next") return []; // the loop ends before anything can go wrong
    tree.state = place(tree.state);
    const next = target(tree.state);
    // one handler block per place the exception is sent to
    const { key } = tree.state;
    let frame = (this.current.frames ??= new Map()).get(key);
    if (!frame) {
      const block = add(next.stack);
      frame = { id: block.id, catch: block.id };
      this.current.frames.set(key, frame);
      emitTree(block, tree, 0);
    }
    return [...next.stack, frame];
  }

  /** parallel assignment of the values that survive the step */
  settle(block, moves) {
    const list = moves.filter(([i, v]) => !(v instanceof Sym && v.k === "reg" && v.i === i));
    const written = new Set(list.map(([i]) => i));
    const clash = list.length > 1 && list.some(([i, v]) => { let hit = false; walk(v, (n) => { if (n.k === "reg" && n.i !== i && written.has(n.i)) hit = true; }); return hit; });
    if (clash) {
      for (const mv of list) {
        if (!(mv[1] instanceof Sym)) continue;
        const r = this.nextTemp++;
        block.stmts.push({ t: "set", dst: r, val: mv[1] });
        mv[1] = sym("reg", { i: r });
      }
    }
    for (const [i, val] of list) block.stmts.push({ t: "set", dst: i, val });
  }

  /** a scope variable no other function mentions is as good as a register */
  unbox(each) {
    const shared = new Set(), slot = new Map();
    for (const fn of this.functions) {
      const look = (v) => { if (v.fn !== fn) shared.add(v); };
      each(fn, (e) => { walk(e, (n) => { if (n.k === "var") look(n.v); }); return e; });
      for (const b of fn.cfg.blocks.values()) for (const s of b.stmts) if (s.t === "setVar") look(s.v);
    }
    const local = (v) => v.keep && !shared.has(v);
    const names = new Map();
    const reg = (v) => { if (!slot.has(v)) { slot.set(v, UNBOXED + slot.size); names.set(slot.get(v), v.hint); } return slot.get(v); };
    this.hints = names;
    const go = (e) => (!(e instanceof Sym) ? e : e.k === "var" && local(e.v) ? sym("reg", { i: reg(e.v) }) : mapChildren(e, go));
    for (const fn of this.functions) {
      each(fn, go);
      for (const b of fn.cfg.blocks.values()) for (const s of b.stmts) if (s.t === "setVar" && local(s.v)) { s.t = "set"; s.dst = reg(s.v); delete s.v; }
    }
  }

  // -------------------------------------------------------------------- link
  link() {
    const each = (fn, f) => {
      for (const b of fn.cfg.blocks.values()) {
        for (const s of b.stmts) for (const k of FIELDS) if (s[k] !== undefined) s[k] = f(s[k]);
        for (const k of ["val", "c"]) if (b.term[k] !== undefined) b.term[k] = f(b.term[k]);
      }
    };
    // the scopes around a function are carried along, whether it looks at them or not
    if (this.deep) for (const fn of this.functions) dropDeadRegisters(fn.cfg);
    for (const fn of this.functions) {
      // the arguments: named parameters, unless `arguments` itself is used
      let whole = false, max = -1;
      const look = (e) => {
        if (!(e instanceof Sym)) return;
        if (e.k === "member" && e.obj?.k === "args") { if (typeof e.key === "number") max = Math.max(max, e.key); else whole = true; return; }
        if (e.k === "args") whole = true;
        if (e.k === "member" || true) for (const c of kids(e)) look(c);
      };
      fn.uses = { own: false, args: false, outer: new Set() };
      each(fn, (e) => { look(e); walk(e, (n) => { if (n.k === "this" || n.k === "args") { if (n.of === fn) fn.uses[n.k === "args" ? "args" : "own"] = true; else if (n.of) fn.uses.outer.add(n.of); } }); return e; });
      fn.params = [];
      const count = Math.min(max + 1, 64);
      for (let i = 0; i < count; i++) { const v = new opt.Var(fn); v.param = i; fn.params.push(v); }
      const list = new opt.Var(fn);
      list.isArguments = true;
      const rewrite = (e) => {
        if (!(e instanceof Sym)) return e;
        if (e.k === "member" && e.obj?.k === "args" && typeof e.key === "number" && e.key < count) return sym("var", { v: fn.params[e.key] });
        if (e.k === "args") return sym("var", { v: list });
        if (e.k === "this") return e.of ? sym("this") : e;
        return mapChildren(e, rewrite);
      };
      // an arrow function has parameters of its own, but no `arguments`
      if (fn.uses.args && (whole || !fn.info.arrow)) fn.uses.own = true;
      each(fn, rewrite);
    }
    for (const fn of this.functions) if (!fn.root && !fn.uses.own && fn.uses.outer.size) fn.info.arrow = true;
      else if (fn.uses.own && fn.uses.outer.size) throw new PeError("a function uses its own and the outer `this`");
    this.unbox(each);
    for (const fn of this.functions) {
      fn.info = { ...fn.info, paramCount: -1 };
      fn.upvars = [];
      opt.simplifyCfg(fn.cfg);
      dropDeadRegisters(fn.cfg);
      const { params } = fn;
      opt.buildVariables(fn, (v, r) => { if (this.hints.get(r)) v.hint = this.hints.get(r); });
      fn.params = params;
      for (const b of fn.cfg.blocks.values()) for (const s of b.stmts) if (s.t === "setVar") { s.t = "set"; s.dst = s.v; delete s.v; }
    }
    // a function mentions its free variables wherever it is created
    const direct = new Map();
    for (const fn of this.functions) {
      const vars = new Set(), inner = new Set();
      each(fn, (e) => { walk(e, (n) => { if (n.k === "var") vars.add(n.v); if (n.k === "closure") inner.add(n.fn); }); return e; });
      for (const b of fn.cfg.blocks.values()) for (const s of b.stmts) if (s.t === "set") vars.add(s.dst);
      direct.set(fn, { vars, inner });
    }
    for (const fn of this.functions) {
      const seen = new Set([fn]), out = new Set();
      for (const f of seen) {
        for (const v of direct.get(f).vars) if (!seen.has(v.fn)) out.add(v);
        for (const k of direct.get(f).inner) seen.add(k);
      }
      fn.captured = [...out].filter((v) => v.keep);
    }
  }
}

const UNBOXED = 5_000_000_000;
const kids = (e) => { const out = []; mapChildren(e, (c) => { out.push(c); return c; }); return out; };

const PURE = new Set(["reg", "var", "this", "closure", "glob", "arr", "obj", "bin", "un", "regex", "exc"]);

/** what is left on the stack or in a register without being read again */
function dropDeadRegisters({ blocks }) {
  const reads = (e, live) => walk(e, (n) => { if (n.k === "reg") live.add(n.i); });
  const pure = (e) => { let ok = true; walk(e, (n) => { if (!PURE.has(n.k)) ok = false; }); return ok; };
  const before = new Map([...blocks.keys()].map((id) => [id, new Set()]));
  const flow = (b, drop) => {
    const caught = b.stack.flatMap((f) => (blocks.has(f.catch) ? [...before.get(f.catch)] : []));
    const live = new Set(caught);
    for (const s of opt.successors(b.term)) for (const r of before.get(s)) live.add(r);
    for (const k of ["val", "c"]) reads(b.term[k], live);
    for (let i = b.stmts.length - 1; i >= 0; i--) {
      const s = b.stmts[i];
      if (s.t === "set") {
        if (!live.has(s.dst) && pure(s.val)) { if (drop) b.stmts.splice(i, 1); continue; }
        if (!live.has(s.dst) && drop) b.stmts[i] = { t: "expr", val: s.val };
        live.delete(s.dst);
        for (const r of caught) live.add(r);
      }
      for (const k of FIELDS) reads(s[k], live);
    }
    return live;
  };
  const ids = [...blocks.keys()].reverse();
  for (let again = true; again; ) {
    again = false;
    for (const id of ids) {
      const live = flow(blocks.get(id), false);
      if (live.size !== before.get(id).size) { before.set(id, live); again = true; }
    }
  }
  for (const id of ids) flow(blocks.get(id), true);
}

/** a state's key without what lies on its stacks */
function outline(parts, stacks) {
  let at = 0, out = "";
  for (const s of [...stacks].sort((a, b) => a.from - b.from)) {
    if (s.from < at) continue; // inside another one
    out += parts.slice(at, s.from).join("") + "[*";
    at = s.to - 1;
  }
  return out + parts.slice(at).join("");
}

/** the scopes a state's key mentions */
const CELL = /\bc\d+\b/g;

/** a state's key without the large numbers in it */
const roughly = (key) => key.replace(/-?\d{4,}/g, "N");

function sameEffect(a, b) {
  if (a.t !== b.t || a.dst !== b.dst || a.name !== b.name || a.v !== b.v) return false;
  return FIELDS.every((f) => same(a[f], b[f]));
}

/** could this literal be a boxed variable, or a scope with a link to its parent? */
function boxShape(node) {
  const ps = node.properties;
  const isUndefined = (n) => (n.type === "Identifier" && n.name === "undefined") || (n.type === "UnaryExpression" && n.operator === "void");
  if (ps.length === 1 && ps[0].type === "ObjectProperty" && isUndefined(ps[0].value)) return "box";
  if (ps.length >= 2 && ps.length <= 4 && ps.every((p) => p.type === "ObjectProperty" && !p.computed)) return "link";
  return "none";
}

/** variables that are only read to compute their own next value */
function onlyFeedThemselves(ast) {
  const seen = new Set(), used = new Set();
  const together = []; // [variable, the one that has to be a counter as well]
  const visit = (n, within) => {
    if (!n || typeof n.type !== "string") return;
    if (n.type === "IfStatement" && n.test.type === "BinaryExpression" && /^[<>]$/.test(n.test.operator) && n.test.left.type === "Identifier" && n.test.right.type === "Identifier") {
      together.push([n.test.left.name, n.test.right.name], [n.test.right.name, n.test.left.name]);
      visit(n.consequent, within);
      visit(n.alternate, within);
      return;
    }
    if (n.type === "Identifier") { if (n.name !== within) used.add(n.name); return; }
    if (n.type === "MemberExpression" && !n.computed) return visit(n.object, within);
    if (n.type === "ExpressionStatement") {
      const e = n.expression;
      if (e.type === "SequenceExpression") { for (const x of e.expressions) visit({ type: "ExpressionStatement", expression: x }, within); return; }
      if (e.type === "UpdateExpression" && e.argument.type === "Identifier") { seen.add(e.argument.name); return; }
      if (e.type === "AssignmentExpression" && e.left.type === "Identifier") {
        seen.add(e.left.name);
        if (e.right.type === "Identifier") together.push([e.right.name, e.left.name]);
        else visit(e.right, e.left.name);
        return;
      }
    }
    if (n.type === "VariableDeclarator" && n.id.type === "Identifier") return visit(n.init, within);
    for (const k in n) {
      const v = n[k];
      if (k === "loc") continue;
      if (Array.isArray(v)) v.forEach((c) => visit(c, within));
      else if (v && typeof v === "object") visit(v, within);
    }
  };
  visit(ast.program, null);
  // a check that a counter never went backwards still is about counters only
  const counters = new Set([...seen].filter((x) => !used.has(x)));
  for (let size = -1; size !== counters.size;) {
    size = counters.size;
    for (const [a, b] of together) if (!counters.has(b)) counters.delete(a);
  }
  return counters;
}

function mentioned(node) {
  const out = new Set();
  const visit = (n) => {
    if (!n || typeof n.type !== "string") return;
    if (n.type === "Identifier") out.add(n.name);
    if (n.type === "ThisExpression") out.add("this");
    for (const k in n) {
      const v = n[k];
      if (k === "loc" || k === "cellShape") continue;
      if (Array.isArray(v)) v.forEach(visit);
      else if (v && typeof v === "object") visit(v);
    }
  };
  visit(node.body);
  node.params.forEach(visit);
  if (node.type !== "ArrowFunctionExpression") { out.delete("this"); }
  return out;
}
