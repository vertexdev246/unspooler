/**
 * Lifter for interpreters that call themselves: one call per block, `try` or
 * loop of the program, or a wrapper that sets a call up and unpacks its result.
 *
 * Such a machine is not described by the variables of its innermost loop alone.
 * What the calls around it still have to do belongs to its state as well. That
 * rest is kept as a `frame`: the step the outer call was in the middle of. To
 * carry on with it, the step is made a second time up to the inner call, which
 * then answers with the result that was worked out in the meantime.
 *
 * Scope objects are found by what happens to them, too: a field that a function
 * keeps for later and that changes afterwards is a variable of the program.
 */
import * as t from "@babel/types";
import { Lifter, Restart } from "./lift.mjs";
import { Env, Halt, GuestThrow, PeError, Report, Ret, VAR, isPlain } from "./eval.mjs";
import { Sym, sym, walk, mapChildren, same } from "../vm/sym.mjs";
import * as opt from "../vm/opt.mjs";

const MAX_DEPTH = 40;

export class NestedLifter extends Lifter {
  constructor(ast, site, options) {
    const own = (s) => ({ ...s, guard: s.covers ? s.guard : null });
    super(ast, { ...own(site), copies: site.copies?.map(own) }, options);
    this.keepsLiterals = !!options.literal;
    this.scopeNodes = new Set(); // syntax nodes that make scope objects
    this.scopeFields = new Map(); // node -> written-out fields that are variables
    this.bootVars = new Map(); // object made before the program started -> its fields that are variables
    this.bootHeld = new Map(); // what those objects held at first
    this.bootOrigin = new WeakMap();
    this.frameIds = new Map();
    const { fields, flags } = privateNames(ast);
    this.markers = fields;
    this.flags = flags; // variables only the runtime knows
    this.frames = [];
    this.widened = new Set(); // slots whose constants are treated as values of the program
    this.helpers = new Set(); // functions of the runtime that belong into the result
    this.unknowns = new Set(); // slots that held a value of the program
    this.constants = new Set(); // slots that held a constant
    this.numbers = new Map(); // place -> numbers seen in it
    this.scratch = new Set(); // those of them that were only a guess
    this.held = new Map(); // slot -> constants seen in it
    this.mixed = new Map(); // variable -> whether it held constants and other values
    this.noisy = new Set(); // those that merely held many constants
    this.cleared = new Set(); // slots that got a second chance
    this.trial = null; // which of the guesses is behind a failure
    this.essential = new Set(); // slots the machine could not do without
    this.quiet = false;
    this.patience = 1500;
    this.pinned = positions(ast);
    this.alarms = alarms(ast);
    markSelfFeeding(ast);
  }

  get deep() { return true; }

  get literal() { return this.keepsLiterals; }

  attempt(root) {
    try {
      return this.once(root);
    } catch (e) {
      // the machine did need to know one of the variables that were given up
      if (!(e instanceof PeError) || !this.scratch.size || /limit reached/.test(e.message)) throw e;
      if (this.noisy.size) {
        // the wildest guess goes first
        for (const key of this.noisy) { this.widened.delete(key); this.scratch.delete(key); }
        this.noisy.clear();
        this.quiet = true;
        throw new Restart();
      }
      // then what the machine tripped over, or else the latest
      const guilty = [], seen = new Set(), origin = this.here(this.sources(e.blame).join());
      if (this.trial && this.trial.origin !== origin) this.acquit();
      this.trial ??= { origin, states: 0, suspects: [] };
      this.trial.states = Math.max(this.trial.states, this.states);
      for (let from = this.sources(e.blame); from.length && !guilty.length;) {
        for (const path of from) { seen.add(path); for (const p of [path, this.here(path)]) if (this.scratch.has(p)) guilty.push(p); }
        from = [...new Set(from.flatMap((path) => [...(this.feeds.get(path) ?? [])]))].filter((path) => !seen.has(path));
      }
      if (!guilty.length) guilty.push([...this.scratch].at(-1));
      for (const key of guilty) {
        this.widened.delete(key);
        this.scratch.delete(key);
        this.essential.add(key);
        this.trial.suspects.push(key);
      }
      throw new Restart();
    }
  }

  /** past the trouble: only what was taken back last had to do with it */
  acquit() {
    const { suspects } = this.trial;
    this.trial = null;
    for (const key of suspects.slice(0, -1)) {
      if (this.cleared.has(key)) continue;
      this.cleared.add(key);
      this.essential.delete(key);
      this.numbers.delete(key);
      this.mixed.delete(key);
    }
  }

  /** the places whose values an expression is made of */
  sources(e) {
    const out = [];
    walk(e, (n) => { if (n.k === "reg" && this.placeOf.has(n.i)) out.push(this.placeOf.get(n.i)); });
    return out;
  }

  fed(path, v) {
    this.placeOf.set(this.registers.get(path), path);
    if (!(v instanceof Sym)) return;
    let from = this.feeds.get(path);
    if (!from) this.feeds.set(path, (from = new Set()));
    for (const p of this.sources(v)) from.add(p);
  }

  once(root) {
    this.feeds = new Map(); // place -> places it got its values from
    this.placeOf = new Map(); // register -> place
    this.kept = new WeakSet(); // objects a function holds on to
    this.scopeCells = new WeakMap();
    this.helperVars = new Map();
    this.declared = new Map(); // variables of a script, which are the global object's
    this.calling = new Map(); // functions of the runtime that are running -> how often
    this.made = new Map();
    this.late = new Map(); // scope -> variables it got after a function captured it
    this.frames = [];
    this.replaying = false;
    // steps leave out what they do not need of these, the next attempt may
    this.bootHeap ??= this.contents(this.I.born.filter((o) => this.I.order.get(o) >= this.epoch && (o instanceof Env || o instanceof Map || isPlain(o))));
    this.put(this.bootHeap);
    for (const [o, c] of this.bootHeld) this.put([[o, c]]);
    this.initial = [];
    for (const [o, keys] of this.bootVars) {
      for (const k of keys) {
        const held = o instanceof Map ? o.get(k) : o[k];
        if (held !== undefined) this.initial.push([o, k, held]);
        if (o instanceof Map) o.set(k, VAR); else o[k] = VAR;
      }
    }
    return super.attempt(root);
  }

  lift(fn) {
    this.outlines = new Map(); // state keys without the stacks -> states
    // variables its scopes were given after it was made: by the time it is called they are there
    for (const [o, held] of fn.heap ?? []) {
      for (const k of this.scopeCells.get(o)?.keys() ?? []) {
        if (held instanceof Map) { if (!held.has(k)) held.set(k, VAR); } else if (!Object.hasOwn(held, k)) held[k] = VAR;
      }
      for (const [k, [v, fields]] of this.late.get(o) ?? []) if (!held.has(k)) { held.set(k, v); fn.heap.set(v, { ...fields }); }
    }
    super.lift(fn);
    dropIdleRegions(fn.cfg);
    if (!fn.root || !this.initial.length) return;
    this.current = fn;
    fn.cfg.blocks.get(fn.cfg.entry).stmts.unshift(...this.initial.map(([o, k, held]) => ({ t: "setVar", v: this.scopeVar(o, k), val: this.I.value(held) })));
  }

  /** a function with a `this` of its own that looks at the one around it as well */
  link() {
    const list = (fn) => [...fn.cfg.blocks.values()].flatMap((b) => [...b.stmts, b.term]);
    if (this.declared.size) {
      const swap = (e) => (!(e instanceof Sym) ? e : e.k === "glob" && this.declared.has(e.name) ? sym("var", { v: this.declared.get(e.name) }) : mapChildren(e, swap));
      for (const fn of this.functions) for (const s of list(fn)) {
        for (const k of PARTS) if (s[k] !== undefined) s[k] = swap(s[k]);
        if (s.t === "setGlobal" && this.declared.has(s.name)) { s.t = "setVar"; s.v = this.declared.get(s.name); delete s.name; }
      }
    }
    const saved = new Map();
    for (const fn of this.functions) {
      const own = new Set();
      for (const s of list(fn)) for (const k of PARTS) walk(s[k], (n) => { if (n.k === "this") own.add(n.of); });
      if (!own.has(fn) || own.size < 2) continue;
      const swap = (e) => {
        if (!(e instanceof Sym)) return e;
        if (e.k !== "this" || e.of === fn) return mapChildren(e, swap);
        let v = saved.get(e.of);
        if (!v) {
          v = new opt.Var(e.of);
          v.captured = v.keep = true;
          v.hint = "self";
          saved.set(e.of, v);
        }
        return sym("var", { v });
      };
      for (const s of list(fn)) for (const k of PARTS) if (s[k] !== undefined) s[k] = swap(s[k]);
    }
    for (const v of this.helperVars.values()) { const { blocks, entry } = this.functions[0].cfg; blocks.get(entry).stmts.unshift({ t: "setVar", v, val: v.value }); }
    for (const [fn, v] of saved) fn.cfg.blocks.get(fn.cfg.entry).stmts.unshift({ t: "setVar", v, val: sym("this", { of: fn }) });
    super.link();
  }

  install() {
    super.install();
    Object.assign(this.I.hooks, {
      scopeGet: (o, k) => this.I.hooks.emit("var", { v: this.scopeVar(o, k) }),
      scopeSet: (o, k, v) => this.scopeSet(o, k, v),
      needed: (o, k) => { if (o[k] === UNKNOWN) this.needed(o, k); },
      helper: (f, args, run) => this.helper(f, args, run),
      isScope: (o) => this.isRecord(o),
      isProgram: (f) => !this.isStatic(f),
      mute: (env, i) => { const before = this.muted; this.muted = env ? { env, i } : null; return before; },
      declare: (name) => {
        if (!/^[A-Za-z_$][\w$]*$/.test(name) || name in globalThis) return false;
        if (!this.declared.has(name)) {
          const v = new opt.Var(this.functions[0]);
          v.captured = v.keep = true;
          v.hint = name;
          this.declared.set(name, v);
        }
        return true;
      },
      pending: (o, k) => {
        if (!this.isRecord(o) && !this.isDynamic(o, k)) return false;
        if (this.isVariable(o, k)) { if (o[k] !== VAR) o[k] = VAR; } else this.I.set(o, k, undefined);
        return true;
      },
      starting: () => !!this.current.root && this.phase === "entry",
      flag: (name) => this.flags.has(name),
      marker: (k) => this.markers.has(k),
    });
  }

  /**
   * A function of the runtime that keeps calling itself for a value of the
   * program (it looks through its prototypes, say) cannot be written out.
   */
  helper(f, args, run) {
    const { node } = this.I.meta.get(f);
    if (this.helpers.has(node)) {
      let v = this.helperVars.get(node);
      if (!v) {
        this.helperVars.set(node, (v = new opt.Var(this.functions[0])));
        v.captured = v.keep = true;
        v.value = this.closure(f);
      }
      return this.I.hooks.emit("call", { fn: sym("var", { v }), thisv: null, args: args.map((a) => this.I.argument(a)) });
    }
    const depth = (this.calling.get(node) ?? 0) + 1;
    if (depth > 6) { this.helpers.add(node); this.restart = false; throw new Restart(); }
    this.calling.set(node, depth);
    try { return run(); } finally { this.calling.set(node, depth - 1); }
  }

  // ------------------------------------------------------------------- scopes
  /** made by the runtime for itself: programs start out with empty objects */
  isRecord(v) {
    if (v === null || typeof v !== "object" || v instanceof Sym) return false;
    if (v instanceof Map) return this.nodeOf.has(v);
    const up = Object.getPrototypeOf(v);
    if (up !== null && !Array.isArray(v) && this.I.order.has(up)) return true;
    const node = this.nodeOf.get(v);
    if (node?.type !== "ObjectExpression") return false;
    return node.properties.length > 0 || (up !== null && up !== Object.prototype);
  }

  /** a field with a name the program chose */
  isDynamic(o, k) {
    const node = this.nodeOf.get(o);
    return node?.type === "ObjectExpression" && !ownNames(node).has(k) && this.isRecord(o);
  }

  holdsVariables(node) { return this.scopeNodes.has(node); }

  isBoot(o) { return !(this.I.order.get(o) > this.booted); }

  isVariable(o, k) {
    if (this.isBoot(o)) return !!this.bootVars.get(o)?.has(k);
    const node = this.nodeOf.get(o);
    if (!this.scopeNodes.has(node)) return false;
    return this.scopeFields.get(node)?.has(k) || !ownNames(node).has(k);
  }

  promote(o, k) {
    const node = this.nodeOf.get(o);
    if (!node || node === "create") throw new PeError("a function captures an intermediate value");
    if (this.isBoot(o)) {
      if (!this.bootHeld.has(o)) for (const [x, c] of this.contents([o])) this.bootHeld.set(x, c);
      const keys = this.bootVars.get(o) ?? new Set();
      this.bootVars.set(o, keys.add(k));
    } else {
      this.scopeNodes.add(node);
      if (ownNames(node).has(k)) this.scopeFields.set(node, (this.scopeFields.get(node) ?? new Set()).add(k));
    }
    this.restart = false;
    throw new Restart();
  }

  unsettled(o, k) { this.promote(o, k); }

  scopeVar(o, k) {
    let vars = this.scopeCells.get(o);
    if (!vars) this.scopeCells.set(o, (vars = new Map()));
    let v = vars.get(k);
    if (!v) {
      v = new opt.Var(this.isBoot(o) ? this.functions[0] : this.current);
      v.captured = v.keep = true;
      const own = this.nodeOf.get(o);
      if (typeof k === "string" && /^[A-Za-z_$][\w$]*$/.test(k) && !(own?.type === "ObjectExpression" && ownNames(own).has(k))) v.hint = k;
      vars.set(k, v);
    }
    return v;
  }

  scopeSet(o, k, v) {
    if (!this.I.lifting || !this.isVariable(o, k) || this.isRecord(v)) return false;
    const known = o instanceof Map ? o.get(k) === VAR : Object.hasOwn(o, k) && o[k] === VAR;
    const dst = this.scopeVar(o, k);
    if (o instanceof Map) o.set(k, VAR); else o[k] = VAR;
    if (v === VAR || (v === undefined && !known && this.phase === "entry")) return true;
    if (!this.replaying) this.effects.push({ t: "setVar", v: dst, val: this.I.value(v) });
    return true;
  }

  /** a scope made at one place of the program always is the same object */
  classify(o, node, existing) {
    if (existing || !node || (node.type !== "ObjectExpression" && node.type !== "ArrayExpression" && !(o instanceof Map))) return o;
    this.nodeOf.set(o, node);
    if (!this.scopeNodes.has(node)) return o;
    const site = `${this.current.id}|${this.phase}|${this.ordinal++}`;
    let made = this.made.get(site);
    if (!made) this.made.set(site, (made = o));
    const held = o instanceof Map ? [...o] : Object.entries(o);
    const parent = Object.getPrototypeOf(o);
    if (made instanceof Map) made.clear(); else if (Array.isArray(made)) made.length = 0; else { for (const k of Object.keys(made)) delete made[k]; Object.setPrototypeOf(made, parent); }
    for (const [k, v] of held) if (!this.scopeSet(made, k, v)) { if (made instanceof Map) made.set(k, v); else made[k] = v; }
    return made;
  }

  readSlot(env, i) {
    // what a variable is worth to itself does not matter to anyone else
    if (this.muted?.env === env && this.muted.i === i && !this.written.get(env)?.has(i)) return;
    if (env.v[i] === UNKNOWN) throw new PeError("a function captures an intermediate value");
    if (this.alarms.size && this.alarms.has([...env.scope.names.keys()][i])) { env.v[i] ??= 0; return; }
    if (!this.replaying) super.readSlot(env, i);
  }

  unknown() { return UNKNOWN; }

  /** a list of captured values is a list of variables */
  needed(o, k) {
    if (!Array.isArray(o) || this.nodeOf.get(o)?.type !== "ArrayExpression") throw new PeError("a function captures an intermediate value");
    this.promote(o, k);
  }

  writeSlot(env, i) {
    if (this.replaying) return;
    const known = this.written.get(env)?.has(i);
    super.writeSlot(env, i);
    // it still is what it was, in a way: reading it later on does matter
    if (!known && this.muted?.env === env && this.muted.i === i) this.written.get(env)?.delete(i);
  }

  readField(o, k) { if (!this.replaying && !(o instanceof Map)) super.readField(o, k); }

  writeField(o, k, v) {
    if (this.replaying) return;
    if (this.I.lifting && !Array.isArray(o) && this.nodeOf.has(o) && k !== "__proto__" && !this.isRecord(v)) {
      const program = v instanceof Sym || (typeof v === "function" && this.I.meta.has(v));
      if (this.isBoot(o) ? program || this.bootVars.has(o) : this.kept.has(o)) this.promote(o, k);
    }
    if (this.I.lifting && o instanceof Map && this.kept.has(o) && this.isRecord(v) && !(v instanceof Map) && !o.has(k)) {
      // a variable that is declared after a function that may use it was made
      for (const [x, held] of Object.entries(v)) if (held instanceof Sym || (typeof held === "function" && this.I.meta.has(held))) this.promote(v, x);
      this.kept.add(v);
      if (!this.late.has(o)) this.late.set(o, new Map());
      this.late.get(o).set(k, [v, { ...v }]);
    }
    if (!(o instanceof Map)) super.writeField(o, k);
  }

  /** the functions of the runtime it calls have needs of their own */
  uses(m) {
    const all = new Set(), seen = new Set();
    const visit = ({ node, env }) => {
      if (seen.has(node)) return;
      seen.add(node);
      const names = this.names(node);
      for (const n of names) all.add(n);
      for (let e = env; e; e = e.p) for (const [name, i] of e.scope.names) {
        const f = names.has(name) && typeof e.v[i] === "function" && this.I.meta.get(e.v[i]);
        if (f && !this.isStatic(e.v[i])) visit(f);
      }
    };
    visit(m);
    return all;
  }

  closure(f) {
    const r = super.closure(f);
    for (const o of r.fn.heap.keys()) if (!Array.isArray(o) && !(o instanceof Env)) this.kept.add(o);
    return r;
  }

  // ------------------------------------------------------------------- frames
  explore(prepare, run) {
    return super.explore(() => {
      this.replaying = false;
      this.muted = null;
      this.settled = [];
      this.I.pool = { list: [], at: 0 };
      this.I.reached = (env) => this.inner(env);
      this.frames = [];
      this.segment = { kind: "entry", state: null, phase: this.phase, visits: [] };
      this.from = 0;
      this.script = null;
      prepare();
    }, run);
  }

  restore(state) {
    super.restore(state);
    this.frames = state.frames;
    if (!this.replaying) this.segment = { kind: "step", state, phase: this.phase, visits: [] };
  }

  /**
   * Leftovers of earlier instructions in the runtime's scratch variables make
   * the same place of the program look like many. A variable that has held lots
   * of different constants, and does not say where the program is, is as good
   * as an unknown.
   */
  widen(key, name, v) {
    if (v !== null && typeof v === "object") return this.widened.has(key) && isPlain(v) && !this.isStatic(v) && !this.isRecord(v) && !this.cells.has(v);
    if (typeof v === "function" || typeof v === "symbol") return false;
    if (this.widened.has(key)) return true;
    if (!this.pinned.has(name)) {
      if (this.unknowns.has(key)) this.giveUp(key);
      this.constants.add(key);
      let all = this.held.get(key);
      if (!all) this.held.set(key, (all = new Set()));
      if (all.size < 100) all.add(v);
    }
    return false;
  }

  /** the same slot of a stack is used for one thing here and for another there */
  here(path) { return `${this.current.id}@${path}`; }

  /** a place that holds one number after the other belongs to a loop of the program */
  counts(place, v) {
    const path = this.here(place);
    if (this.widened.has(path)) return true;
    let all = this.numbers.get(path);
    if (!all) this.numbers.set(path, (all = new Set()));
    if (!all.has(v) && all.size < 200) {
      all.add(v);
      // one more each time, eight times: that is the counter of a loop
      for (const x of all) {
        let n = 0;
        while (n < 8 && x !== v && all.has(v + n * (x - v))) n++;
        if (n === 8) this.giveUp(path);
      }
    }
    return false;
  }

  /**
   * A variable that holds a constant the first time round a loop and something
   * worked out later on is a variable from the start: otherwise each loop would
   * be written out once more.
   */
  loose(place, v) {
    const path = this.here(place);
    if (typeof v === "number" && this.counts(place, v)) return true;
    if (typeof v === "function" && this.I.meta.has(v) && !this.isStatic(v)) return true;
    if (this.widened.has(path)) return !(typeof v === "function" || typeof v === "symbol" || (v !== null && typeof v === "object"));
    const now = v instanceof Sym ? 1 : v === undefined || v === null || (typeof v !== "object" && typeof v !== "function" && typeof v !== "symbol") ? 2 : 0;
    const all = (this.mixed.get(path) ?? 0) | now;
    this.mixed.set(path, all);
    if (all === 3) this.giveUp(path);
    return false;
  }

  /** the scratch variable holds something the program worked out */
  varies(key, name) {
    if (this.widened.has(key) || this.pinned.has(name)) return;
    if (this.constants.has(key)) this.giveUp(key);
    this.unknowns.add(key);
  }

  giveUp(key) {
    if (this.essential.has(key)) return;
    this.widened.add(key);
    this.scratch.add(key);
    throw new Restart();
  }

  capture(env, settle, names) {
    if (this.trial && this.states > this.trial.states * 1.5 + 60) this.acquit();
    if (this.states > this.patience && !this.quiet) {
      this.patience *= 2;
      const noisy = [...this.held].filter(([, all]) => all.size >= 8);
      this.held.clear();
      if (noisy.length) {
        for (const [key] of noisy) if (!this.widened.has(key)) { this.widened.add(key); this.scratch.add(key); this.noisy.add(key); }
        throw new Restart();
      }
    }
    const state = super.capture(env, settle, names);
    state.frames = this.frames;
    return state;
  }

  surroundings(visit, put, settle) {
    // parts of the machine that hang on something that never changes
    let n = 0;
    for (const o of this.mutated) { put("B"); visit(o, `B${n++}`, "", false); }
    if (!settle) return;
    for (const f of this.frames) {
      put(`F${f.id}(`);
      const over = new Set(f.visits.flatMap((v) => v.left));
      for (const o of f.pool) if (o instanceof Env && !over.has(o)) visit(o, "", "", false);
      put(")");
    }
  }

  /**
   * Values that statements leave behind on the stack pile up in loops. The
   * same place of the program with a few more of them on top is the same
   * state: a statement does not look at what others have left.
   */
  align(state, byKey) {
    if (byKey.has(state.key)) return state;
    let all = this.outlines.get(state.shape);
    if (!all) this.outlines.set(state.shape, (all = []));
    for (const known of all) {
      const top = this.leftovers(state, known, true), bottom = this.leftovers(state, known, false);
      // either may be meant: that is worth a few more states to be sure of
      if (top && bottom && all.length < 8 && !alike(top, bottom)) continue;
      if (top || bottom) return { ...known, moves: top ?? bottom };
    }
    all.push(state);
    return state;
  }

  /** `top`: whether the operands in use are the newest ones, or the oldest */
  leftovers(state, known, top) {
    if (known.stacks.length !== state.stacks.length) return null;
    const values = new Map(state.moves), wanted = new Set(known.moves.map(([i]) => i));
    const reg = (path, i) => this.registers.get(`${path}[${i}]`);
    const moves = new Map(), used = new Set();
    for (const [n, mine] of state.stacks.entries()) {
      const to = known.stacks[n];
      if (mine.path !== to.path) return null;
      const a = mine.kinds.length, b = to.kinds.length, same = Math.min(a, b);
      const [low, high] = top ? [a - same, b - same] : [0, 0];
      for (let i = 0; i < same; i++) if (mine.kinds[low + i] !== to.kinds[high + i]) return null;
      const longer = a > b ? mine.kinds : to.kinds;
      if (!longer.slice(top ? 0 : same, top ? longer.length - same : undefined).every((k) => JUNK.test(k))) return null;
      for (let i = 0; i < a; i++) if (mine.kinds[i] === "R") used.add(reg(mine.path, i));
      for (let i = 0; i < b; i++) if (to.kinds[i] === "R") moves.set(reg(to.path, i), i >= high && i < high + same ? values.get(reg(mine.path, i - high + low)) : undefined);
    }
    for (const [i, v] of state.moves) if (!used.has(i)) { if (!wanted.has(i)) return null; moves.set(i, v); }
    return [...moves];
  }

  decide(cond) {
    // asked before in this step, perhaps the other way round
    const [plain, turned] = positive(cond);
    for (const [c, yes] of this.settled) if (same(c, plain)) return yes !== turned;
    let yes;
    if (!this.script) yes = super.decide(cond);
    else if (this.script.at >= this.script.choices.length) throw new PeError("a step did not repeat");
    else yes = this.script.choices[this.script.at++];
    this.settled.push([plain, yes !== turned]);
    return yes;
  }

  /** `x == null` was answered with yes, so using it is an error of the runtime's */
  isNothing(x) {
    return this.settled.some(([c, yes]) => yes && c.k === "bin" && c.op.startsWith("==") && (c.b === null || c.b === undefined) && same(c.a, x));
  }

  emit(k, props) {
    if (this.settled.length && this.isNothing(k === "call" || k === "new" ? props.fn : k === "mcall" ? props.thisv : k === "member" ? props.obj : 0)) throw new GuestThrow(new TypeError("not an object"));
    return super.emit(k, props);
  }

  /** adding numbers and joining texts are one operation of the program */
  merge(node) {
    const merged = super.merge(node);
    if (merged !== node) return merged;
    const { yes, no } = node;
    // `f == RegExp ? new RegExp(x) : new f(x)`
    const [is, turned] = positive(node.cond);
    if (is.k === "bin" && is.op.startsWith("==") && is.b?.k === "glob") {
      const [then, other] = turned ? [no, yes] : [yes, no];
      if (this.sameTree(rewrite(then, (e) => (same(e, is.b) ? is.a : e)), other, node.at)) return other;
    }
    if (!asksForType(node.cond)) return node;
    const text = joined(no);
    // numbers may come the other way round
    return this.sameTree(joined(yes), text, node.at) || this.sameTree(joined(yes, true), text, node.at) ? text : node;
  }

  /** the interpreter is called while a step is made */
  inner(env) {
    let e = env;
    while (e && !e.scope.isFunction) e = e.p;
    if (this.segment.kind === "entry" && (e.fn === this.current.call || env === this.current.start)) throw new Halt(env);
    // round the loops of one and the same call
    let mine = this.segment.state?.env;
    while (mine && !mine.scope.isFunction) mine = mine.p;
    if (mine === e) throw new Halt(env);
    if (this.frames.length >= MAX_DEPTH) throw new PeError("the interpreter calls itself without end");
    const entered = [];
    for (let x = env; x !== e.p; x = x.p) entered.push(x);
    const frame = { ...this.segment, entered, choices: this.choices.slice(this.from, this.taken), pool: this.I.pool.list.slice() };
    const visits = frame.visits.map((v) => [v.choices, v.answer]);
    const key = JSON.stringify([this.current.id, frame.kind, frame.state?.key, frame.choices, visits, this.frames.map((f) => f.id)]);
    if (!this.frameIds.has(key)) this.frameIds.set(key, this.frameIds.size);
    frame.id = this.frameIds.get(key);
    this.frames = [...this.frames, frame];
    throw new Halt(env);
  }

  resume(env, thrown = null) {
    let out;
    try {
      out = { value: super.resume(env, thrown) };
    } catch (e) {
      if (!(e instanceof GuestThrow) || !this.frames.length) throw e;
      out = { thrown: e };
    }
    return this.frames.length ? this.carryOn(out) : out.value;
  }

  /** the innermost call is over: go on with the step it was made in */
  carryOn(out) {
    const frame = this.frames.at(-1);
    const outer = this.frames.slice(0, -1);
    const { effects } = this;
    const { reached } = this.I;
    const objects = new Set(this.touched.keys());
    for (const f of this.frames) { for (const o of f.pool) objects.add(o); for (const o of f.state?.saved.keys() ?? []) objects.add(o); }
    for (const o of this.I.pool.list) objects.add(o);
    for (const o of this.segment.state?.saved.keys() ?? []) objects.add(o);
    for (const o of this.current.heap.keys()) objects.add(o);
    for (const o of this.made.values()) objects.add(o);
    const heap = this.contents([...objects].filter((o) => o instanceof Env || o instanceof Map || isPlain(o)));
    const now = {
      choices: frame.choices, heap, out, left: frame.entered,
      answer: out.thrown ? "!" : out.value instanceof Sym ? "?" : typeof out.value === "object" && out.value ? "o" + this.idOf(out.value) : String(out.value),
      slots: [...this.slots.values()].map((s) => [s, s.env.v[s.i]]),
      records: new Map(this.records),
    };
    const visits = [...frame.visits, now];
    const { phase, ordinal } = this;

    this.replaying = true;
    this.effects = [];
    this.frames = outer;
    this.I.pool = { list: frame.pool.slice(), at: 0 };
    this.phase = frame.phase;
    this.ordinal = 0;
    let n = 0;
    this.script = { choices: visits[0].choices, at: 0 };
    this.I.reached = () => {
      const visit = visits[n++];
      this.put(visit.heap);
      for (const [s, v] of visit.slots) s.env.v[s.i] = v;
      this.records = new Map(visit.records);
      if (n < visits.length) {
        this.script = { choices: visits[n].choices, at: 0 };
        this.phase = `${frame.phase}+${n}`;
      } else {
        this.replaying = false;
        this.script = null;
        this.effects = effects;
        this.phase = `${phase}/${frame.id}`;
        this.ordinal = ordinal;
        this.segment = { kind: frame.kind, state: frame.state, phase: frame.phase, visits };
        this.from = this.taken;
        this.I.reached = (env) => this.inner(env);
      }
      if (visit.out.thrown) throw visit.out.thrown;
      return new Ret(visit.out.value);
    };
    try {
      if (frame.kind === "entry") {
        this.put(this.current.heap);
        this.resetSlots();
        this.records.clear();
        return this.current.root ? this.current.call.apply(this.current.thisv, this.current.args) : this.I.meta.get(this.current.call).run(this.current.thisv, this.current.args);
      }
      super.restore(frame.state);
      this.frames = outer;
      return this.resume(frame.state.env);
    } finally {
      this.replaying = false;
      this.script = null;
    }
  }

  finish(out) {
    if (this.current.root && !this.current.callable && out.t === "ret") return undefined;
    return this.I.value(out.val);
  }

  /** an exception leaves the calls one by one, until one of them expects it */
  handlers(state, target, add, emitTree, place) {
    if (this.siteOf(state.env).guard || !state.frames.length) return super.handlers(state, target, add, emitTree, place);
    const exc = sym("exc");
    this.phase = "catch";
    this.scattered = true; // operands that were waiting when it happened are of no use any more
    let tree;
    try {
      tree = this.explore(() => this.restore(state), () => this.resume(state.env, new GuestThrow(exc)));
    } finally {
      this.scattered = false;
    }
    return this.protect(tree, exc, target, add, emitTree, place);
  }
}

/** a handler that only throws what it caught might as well not be there */
function dropIdleRegions({ blocks }) {
  const passesOn = (id) => {
    const known = new Map();
    const valueOf = (v) => (v instanceof Sym && v.k === "reg" ? known.get(v.i) : v);
    for (let n = 0; n < 200; n++) {
      const b = blocks.get(id);
      for (const s of b.stmts) {
        if (s.t !== "set" || (s.val instanceof Sym && !["reg", "exc", "arr", "glob"].includes(s.val.k))) return false;
        known.set(s.dst, valueOf(s.val));
      }
      if (b.term.t === "goto") id = b.term.to;
      else if (b.term.t === "try") id = b.term.body;
      else return b.term.t === "thr" && valueOf(b.term.val)?.k === "exc";
    }
    return false;
  };
  const idle = new Set();
  for (const b of blocks.values()) for (const f of b.stack) if (!idle.has(f.id) && passesOn(f.catch)) idle.add(f.id);
  if (!idle.size) return;
  for (const b of blocks.values()) {
    b.stack = b.stack.filter((f) => !idle.has(f.id));
    if (b.term.t === "try" && idle.has(b.term.handler)) b.term = { t: "goto", to: b.term.body };
  }
}

/** a condition without negations, and whether it was turned round for that */
function positive(c) {
  let turned = false;
  while (c instanceof Sym && c.k === "un" && c.op === "!") { c = c.a; turned = !turned; }
  if (c instanceof Sym && c.k === "bin" && c.op.startsWith("!=")) { c = sym("bin", { op: "=" + c.op.slice(1), a: c.a, b: c.b }); turned = !turned; }
  return [c, turned];
}

function asksForType(c) {
  let found = false;
  walk(c, (n) => { if (n.k === "un" && n.op === "typeof") found = true; });
  return found;
}

/** the outcome of a step with `"" + a + ("" + b)` written as `a + b` */
function joined(tree, turn = false) {
  const quoted = (e) => e instanceof Sym && e.k === "bin" && e.op === "+" && e.a === "";
  const text = (e) => (quoted(e) ? e.b : e);
  // `"" + x + "1"`: the one was a number, too
  const plain = (e, other) => (typeof e === "string" && quoted(other) && e !== "" && String(Number(e)) === e ? Number(e) : text(e));
  return rewrite(tree, (x) => {
    if (x.k !== "bin" || x.op !== "+" || x.a === "") return x;
    return sym("bin", { op: "+", a: plain(turn ? x.b : x.a, turn ? x.a : x.b), b: plain(turn ? x.a : x.b, turn ? x.b : x.a) });
  });
}

/** the outcome of a step with every expression rewritten, innermost first */
function rewrite(tree, f) {
  const go = (e) => (e instanceof Sym ? f(mapChildren(e, go)) : e);
  const out = { ...tree, effects: tree.effects.map((x) => { const y = { ...x }; for (const k of ["obj", "key", "val", "fn"]) if (y[k] !== undefined) y[k] = go(y[k]); return y; }) };
  if ("val" in out) out.val = go(out.val);
  if (tree.t === "next") out.state = { ...tree.state, moves: tree.state.moves.map(([i, v]) => [i, go(v)]) };
  if (tree.t === "fork") { out.cond = go(tree.cond); out.yes = rewrite(tree.yes, f); out.no = rewrite(tree.no, f); }
  return out;
}

/** `x = x * 3 ^ y;`: as far as this goes, only `x` itself needs `x` */
function markSelfFeeding(ast) {
  const harmless = (n) => {
    switch (n.type) {
      case "Identifier": case "NumericLiteral": case "StringLiteral": return true;
      case "UnaryExpression": return n.operator !== "delete" && harmless(n.argument);
      case "BinaryExpression": return harmless(n.left) && harmless(n.right);
      case "ParenthesizedExpression": return harmless(n.expression);
      case "CallExpression": return (n.callee.type === "Identifier" || (n.callee.type === "MemberExpression" && n.callee.object.name === "Math")) && n.arguments.every(harmless);
      default: return false;
    }
  };
  t.traverseFast(ast, (n) => {
    if (n.type !== "ExpressionStatement") return;
    for (const e of n.expression.type === "SequenceExpression" ? n.expression.expressions : [n.expression]) {
      if (e.type !== "AssignmentExpression" || e.left.type !== "Identifier" || /&&|\|\||\?\?/.test(e.operator) || !harmless(e.right)) continue;
      let own = e.operator !== "=";
      t.traverseFast(e.right, (x) => { if (x.type === "Identifier" && x.name === e.left.name) own = true; });
      if (own) e.feedsItself = true;
    }
  });
}

/** variables that walk through a list, `code[at++]` */
function positions(ast) {
  const out = new Set();
  const visit = (n) => {
    if (n.type === "MemberExpression" && n.computed && n.property.type === "UpdateExpression" && n.property.argument.type === "Identifier") out.add(n.property.argument.name);
    for (const k in n) {
      if (k === "loc" || k === "ownNames") continue;
      const v = n[k];
      if (Array.isArray(v)) { for (const c of v) if (c && typeof c.type === "string") visit(c); } else if (v && typeof v.type === "string") visit(v);
    }
  };
  visit(ast.program);
  return out;
}

/**
 * Variables that only make something happen every so many instructions,
 * `if ((++n & 1023) === 0) …`: a look at the clock, which the program has no
 * part in.
 */
function alarms(ast) {
  const tested = new Map(), all = new Map();
  const count = (m, k) => m.set(k, (m.get(k) ?? 0) + 1);
  const visit = (n, test) => {
    if (n.type === "Identifier") count(all, n.name);
    if (n.type === "VariableDeclarator" && n.id.type === "Identifier") count(tested, n.id.name);
    if (test && n.type === "BinaryExpression" && /^[&%]$/.test(n.operator) && n.left.type === "UpdateExpression" && n.left.argument.type === "Identifier") count(tested, n.left.argument.name);
    for (const k in n) {
      if (k === "loc" || k === "ownNames") continue;
      const inside = n.type === "IfStatement" ? k === "test" : test;
      const v = n[k];
      if (Array.isArray(v)) { for (const c of v) if (c && typeof c.type === "string") visit(c, inside); } else if (v && typeof v.type === "string") visit(v, inside);
    }
  };
  visit(ast.program, false);
  return new Set([...tested].filter(([name, n]) => n === 2 && all.get(name) === 2).map(([name]) => name));
}

/** in a state's key: a value of the program or a plain constant */
const JUNK = /^(R|-?[\d.]+|"[^"]*"|null|[tf]\w+|this\d+)$/;

const alike = (a, b) => a.length === b.length && a.every(([i, v], n) => b[n][0] === i && same(b[n][1], v));

const PARTS = ["obj", "key", "val", "fn", "c"];

const UNKNOWN = Symbol("unknown");

/**
 * How a runtime tells its own objects from the program's: fields it gives to
 * its records that no string of the file mentions, so no object of the program
 * has them.
 */
function privateNames(ast) {
  const given = new Set(), asked = new Set(), strings = new Set(), assigned = new Set(), tags = new Set(), kinds = new Map(), made = new Set();
  const names = new WeakSet(); // literals that only name a field
  const field = (n) => (n.type !== "MemberExpression" ? null : n.computed ? (n.property.type === "StringLiteral" ? n.property.value : null) : n.property.name);
  const visit = (n) => {
    if (n.type === "ObjectExpression") {
      for (const k of ownNames(n)) given.add(k);
      for (const p of n.properties) if (p.computed && p.key.type === "StringLiteral") { given.add(p.key.value); names.add(p.key); if (t.isStringLiteral(p.value)) made.add(`${p.key.value}=${p.value.value}`); }
    }
    if (n.type === "MemberExpression" && n.computed && n.property.type === "StringLiteral") { asked.add(n.property.value); names.add(n.property); }
    if (n.type === "CallExpression" && n.callee.type === "MemberExpression" && /^(call|defineProperty)$/.test(field(n.callee)) && n.arguments[1]?.type === "StringLiteral") {
      names.add(n.arguments[1]);
      given.add(n.arguments[1].value);
    }
    if (n.type === "BinaryExpression" && /^[!=]==$/.test(n.operator) && field(n.left) !== null) {
      if (n.right.type === "NumericLiteral") tags.add(field(n.left)); else if (n.left.computed && t.isStringLiteral(n.right)) kinds.set(field(n.left), n.right.value);
    }
    const to = n.type === "AssignmentExpression" && n.left;
    if (to && to.type === "Identifier") assigned.add(to.name);
    if (to && to.type === "MemberExpression" && !to.computed && to.object.type === "Identifier") given.add(to.property.name);
    if (n.type === "MemberExpression" && !n.computed) asked.add(n.property.name);
    if (n.type === "StringLiteral" && !names.has(n)) strings.add(n.value);
    for (const k in n) {
      if (k === "loc" || k === "ownNames" || (k === "property" && n[k].type === "StringLiteral")) continue;
      const v = n[k];
      if (Array.isArray(v)) { for (const c of v) if (c && typeof c.type === "string") visit(c); } else if (v && typeof v.type === "string" && k !== "key") visit(v);
    }
  };
  visit(ast.program);
  // `{ kind: "fn" }` and somewhere else `x.kind === "fn"`
  for (const [k, v] of kinds) if (made.has(`${k}=${v}`)) tags.add(k);
  const builtin = (k) => [Object, Array, String, Function, RegExp, Map, Promise, Error].some((C) => k in C || k in C.prototype) || /^(value|done|get|set|index|input|enumerable|configurable|writable|arguments)$/.test(k);
  const flags = new Set([...assigned].filter((n) => !strings.has(n) && !(n in globalThis) && n !== "window"));
  const fields = new Set([...given].filter((k) => (k.length > 4 || /[$_]/.test(k) || tags.has(k)) && asked.has(k) && !strings.has(k) && !builtin(k)));
  return { fields, flags };
}

function ownNames(node) {
  return (node.ownNames ??= new Set(node.type === "ObjectExpression" ? node.properties.flatMap((p) => (p.type === "ObjectProperty" && !p.computed ? [p.key.name ?? String(p.key.value)] : [])) : []));
}

void Report;
