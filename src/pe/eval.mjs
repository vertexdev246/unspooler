/**
 * Evaluator for the JavaScript that VM runtimes are written in. The program is
 * compiled once to nested closures (never through eval / Function) and only
 * reaches the builtins of host.mjs.
 *
 * It runs in two phases. While booting everything is concrete. While lifting,
 * values of the virtualized program are `Sym`s: operations on them are recorded
 * as effects, and a branch on one raises `Fork` so that the driver can replay
 * the step with either outcome.
 */
import { Sym, sym, same } from "../vm/sym.mjs";
import { BINARY, UNARY } from "../vm/interp.mjs";
import { makeHost } from "./host.mjs";

export class PeError extends Error {}
/** the dispatch loop was reached */
export class Halt { constructor(env) { this.env = env; } }
export class Fork { constructor(cond) { this.cond = cond; } }
/** the runtime reports an error of its own from inside a step */
export class Report { constructor(error) { this.error = error; } }
export class GuestThrow { constructor(value) { this.value = value; } }

export class Ret { constructor(v) { this.v = v; } }
const BREAK = { jump: "break" }, CONTINUE = { jump: "continue" };
class Jump { constructor(jump, label) { this.jump = jump; this.label = label; } }

export class Env {
  constructor(scope, p) {
    this.scope = scope;
    this.born = undefined;
    this.v = new Array(scope.names.size);
    this.p = p;
  }
}
/** object -> number; most of them are environments, which know theirs */
class Order {
  others = new WeakMap();
  get(o) { return o instanceof Env ? o.born : this.others.get(o); }
  has(o) { return this.get(o) !== undefined; }
  set(o, n) { if (o instanceof Env) o.born = n; else this.others.set(o, n); }
}
let scopeIds = 0;
class Scope {
  constructor(parent, isFunction) {
    this.id = scopeIds++;
    this.names = new Map();
    this.parent = parent;
    this.isFunction = isFunction;
    this.strict = !!parent?.strict;
  }
  add(n) { if (!this.names.has(n)) this.names.set(n, this.names.size); }
}

/** object literals and arrays filled under keys that are program values */
export const ENTRIES = Symbol("entries");
export const BLOCKED = new Set(["__proto__", "__defineGetter__", "__defineSetter__", "__lookupGetter__", "__lookupSetter__"]);
const MODULE_NAMES = new Set(["require", "module", "exports", "__filename", "__dirname"]);
const isObj = (v) => v !== null && (typeof v === "object" || typeof v === "function");
export const isPlain = (v) => {
  if (v === null || typeof v !== "object" || v instanceof Sym || v instanceof Env) return false;
  if (Array.isArray(v)) return true;
  const p = Object.getPrototypeOf(v);
  return p === Object.prototype || p === null || !NATIVE_PROTOS.has(p);
};
const NATIVE_PROTOS = new Set([Map, Set, WeakMap, WeakSet, RegExp, Date, Promise, DataView, ArrayBuffer, Error, TypeError, RangeError, ReferenceError, SyntaxError,
  Uint8Array, Int8Array, Uint16Array, Int16Array, Uint32Array, Int32Array, Float32Array, Float64Array, Uint8ClampedArray, Function, TextDecoder].map((c) => c.prototype));

export const STRUCTURAL = new Set(["push", "pop", "shift", "unshift", "slice", "splice", "concat", "reverse", "map", "forEach", "filter", "fill", "at", "entries", "keys", "values", "flat"]);
const IDENT = /^[A-Za-z_$][\w$]*$/;
const yesOrNo = (e) => e instanceof Sym && ((e.k === "un" && e.op === "!") || (e.k === "bin" && /^([!=]==?|[<>]=?|in|instanceof)$/.test(e.op)));
const lengthOfArgs = (e) => e instanceof Sym && e.k === "member" && e.obj instanceof Sym && e.obj.k === "args" && e.key === "length";

export class Evaluator {
  constructor({ maxSteps = 4e8, deadline = Infinity, machine = [], deep = false, source = null } = {}) {
    this.source = source;
    this.machine = machine;
    this.deep = deep; // interpreters that call themselves, see nested.mjs
    this.pool = null;
    this.born = []; // everything made while booting
    this.budget = maxSteps;
    this.deadline = deadline;
    this.meta = new WeakMap(); // interpreted function -> {node, env, scope}
    this.order = new Order(); // object -> allocation number
    this.count = 0;
    this.reports = new WeakSet(); // errors the runtime made on purpose
    // finding the words for an error can take longer than everything else, and
    // most are never needed: these were made without
    this.vague = new WeakSet();
    this.exact = false;
    this.lifting = false;
    this.haltLoops = new Set(); // the dispatch loop and its copies
    this.loopParts = new Map(); // scope of a loop -> how to run one iteration of it
    this.ancestors = new Map(); // statement around the loop -> resumption
    this.trip = null; // a `try` that throws as soon as it is entered
    this.tripped = null;
    this.hooks = null;
    this.nodeIds = new WeakMap();
    this.host = makeHost(this);
  }

  tick() {
    if (--this.budget < 0) throw new PeError("step limit reached");
    if ((this.budget & 1023) === 0 && Date.now() > this.deadline) throw new PeError("time limit reached");
  }

  /**
   * Number a new object. Steps that are carried out a second time to get back
   * into the middle of them (see nested.mjs) have to end up with the very same
   * objects, so there the ones of the first time are handed out again.
   */
  keep(o) {
    const { pool } = this;
    if (pool && pool.at < pool.list.length) return refill(pool.list[pool.at++], o);
    this.order.set(o, ++this.count);
    if (this.deep && !this.lifting) this.born.push(o);
    if (pool) { pool.list.push(o); pool.at++; }
    return o;
  }

  alloc(o, node) {
    o = this.keep(o);
    return this.hooks ? this.hooks.alloc(o, node) : o;
  }

  // ------------------------------------------------------------------- values
  truthy(v) {
    if (!(v instanceof Sym)) return !!v;
    switch (v.k) {
      case "arr": case "obj": case "closure": case "regex": case "args": return true;
      case "this": case "exc": if (this.deep) return true; break;
      case "un": if (v.op === "!") return !this.truthy(v.a); break;
      case "bin": {
        // the integer test in front of a rewritten arithmetic operation: both sides compute the same
        if (v.op === "===" && v.a instanceof Sym && v.a.k === "bin" && v.a.op === "|" && v.a.b === 0 && same(v.a.a, v.b)) return false;
        if (v.op === "<" && !(v.a instanceof Sym) && lengthOfArgs(v.b)) return true;
        break;
      }
    }
    return this.hooks.decide(v);
  }

  binary(op, a, b) {
    if (!(a instanceof Sym) && !(b instanceof Sym)) {
      if (op === "in") {
        if (!isObj(b)) throw new GuestThrow(new TypeError("in"));
        if (b === this.host.global) return this.lifting || a in b;
        return this.hooks?.isCell(b) ? this.hooks.cellHas(b, a, true) : a in b;
      }
      if (op === "instanceof") return this.host.instanceOf(a, b);
      try { return BINARY[op](a, b); } catch (e) { throw new GuestThrow(e); }
    }
    // short cuts for builtins it knows do the same as an ordinary call, only faster
    if (this.deep && this.lifting && /^[!=]==$/.test(op) && [a, b].some((f) => typeof f === "function" && !this.meta.has(f) && this.host.nameOf(f))) return op === "!==";
    if (this.deep && NUMERIC.has(op) && (noNumber(a) || noNumber(b))) return this.binary(op, noNumber(a) ? NaN : a, noNumber(b) ? NaN : b);
    // a yes or no that is counted with has two outcomes: look at each of them
    if (this.deep && this.lifting && /^([-*^&|]|<<|>>>?)$/.test(op)) {
      if (yesOrNo(a) && typeof b === "number") return this.binary(op, this.truthy(a), b);
      if (yesOrNo(b) && typeof a === "number") return this.binary(op, a, this.truthy(b));
    }
    if (/^[!=]==?$/.test(op)) {
      const eq = this.equal(a, b, op.length === 2);
      if (eq !== null) return op[0] === "!" ? !eq : eq;
    }
    if (op === "in") {
      if (b === this.host.global) return true;
      return this.hooks.emit("bin", { op, a: this.value(a), b: this.value(b) });
    }
    if (op === "instanceof") return this.hooks.emit("bin", { op, a: this.value(a), b: this.value(b) });
    return sym("bin", { op, a: this.value(a), b: this.value(b) });
  }

  /** true / false when it is known without running the program */
  equal(a, b, loose) {
    if (!(a instanceof Sym)) [a, b] = [b, a];
    if (b instanceof Sym) return a.k !== "bin" && same(a, b) && (a.k === "this" || a.k === "args" || a.k === "closure") ? true : null;
    // objects and symbols of the runtime itself never are program values
    if (typeof b === "symbol" || (isObj(b) && !this.host.nameOf(b))) return false;
    if (b === null || b === undefined) {
      if (["arr", "obj", "closure", "regex", "args"].includes(a.k)) return false;
      if (a.k === "this" && (loose || this.deep)) return false;
    }
    if (a.k === "un" && a.op === "typeof" && a.a instanceof Sym) {
      if (a.a.k === "this") return b === "object";
      if (a.a.k === "closure") return b === "function";
    }
    return null;
  }

  /** runtime value -> program expression */
  value(v) {
    if (v instanceof Sym || v === null || (typeof v !== "object" && typeof v !== "function" && typeof v !== "symbol")) return v;
    const known = this.host.nameOf(v);
    if (known) return known;
    if (typeof v === "symbol") throw new PeError("a private symbol reaches the program");
    if (typeof v === "function") {
      if (!this.meta.has(v)) throw new PeError("an unknown builtin reaches the program");
      return this.hooks.closure(v);
    }
    if (this.hooks.isCell(v) || v instanceof Env) throw new PeError("internal VM value escapes into the program");
    if (Array.isArray(v)) return sym("arr", { elems: Array.from(v, (x) => this.value(x)) });
    if (v instanceof RegExp) return sym("regex", { source: v.source, flags: v.flags });
    if (isPlain(v)) {
      const entries = (v[ENTRIES] ?? Object.entries(v)).map(([k, x]) => [this.value(k), this.value(x)]);
      return sym("obj", { entries });
    }
    throw new PeError("internal VM value escapes into the program");
  }

  get(o, k) {
    if (o instanceof Sym) {
      if (o.k === "args" && ((typeof k === "number" && k >= 0) || k === "length")) return sym("member", { obj: o, key: k });
      if (o.k === "arr" && k === "length" && !o.elems.some((x) => x?.k === "spread")) return o.elems.length;
      if (typeof k === "symbol" && !this.host.nameOf(k)) return undefined;
      if (this.deep && this.hooks.marker(k)) return undefined;
      return this.hooks.emit("member", { obj: o, key: this.value(k) });
    }
    if (o === null || o === undefined) throw new GuestThrow(new TypeError(`Cannot read properties of ${o} (reading '${String(k?.k ?? k)}')`));
    if (o === this.host.global && this.deep) {
      if (k === "__proto__") return null;
      if (k === "hasOwnProperty") return Object.prototype.hasOwnProperty;
    }
    if (o === this.host.global && this.lifting) return typeof k === "string" && IDENT.test(k) ? this.globalName(k) : this.hooks.emit("member", { obj: sym("glob", { name: "globalThis" }), key: this.value(k) });
    if (k instanceof Sym) {
      let obj;
      try { obj = this.value(o); } catch (e) { e.blame ??= k; throw e; }
      return this.hooks.emit("member", { obj, key: k });
    }
    if (this.hooks?.isCell(o)) return this.hooks.cellGet(o, k);
    if (typeof k !== "symbol") k = typeof k === "number" ? k : String(k);
    if (this.deep) {
      if (k === "__proto__") return this.parentOf(o);
      if (o !== this.host.global && isPlain(o) && !Array.isArray(o)) {
        let at = o;
        while (at && at !== this.host.global && !Object.hasOwn(at, k)) at = Object.getPrototypeOf(at);
        if (at === this.host.global) {
          const method = !(k in at) && !BLOCKED.has(k) && Object.hasOwn(Object.prototype, k);
          return k === "constructor" ? this.host.constructorOf(o) : method ? Object.prototype[k] : this.get(at, k);
        }
        if (at && Object.getOwnPropertyDescriptor(at, k).value === VAR) return this.hooks.scopeGet(at, k);
      }
    }
    if (BLOCKED.has(k)) return undefined;
    if (k === "constructor") return this.host.constructorOf(o);
    if (typeof o === "function" && !this.meta.has(o)) return this.host.functionProperty(o, k);
    this.hooks?.read(o, k);
    if (this.deep && Array.isArray(o) && typeof o[k] === "symbol") {
      if (o[k] === VAR) return this.hooks.scopeGet(o, k);
      this.hooks.needed(o, k);
    }
    try {
      return o[k];
    } catch (e) {
      throw e instanceof GuestThrow || e instanceof Fork || e instanceof PeError || e instanceof Halt || e instanceof Report ? e : new GuestThrow(e);
    }
  }

  parentOf(o) {
    if (!isObj(o)) return undefined;
    const p = Object.getPrototypeOf(o);
    return p === this.host.global || (p && this.order.has(p)) ? p : p === Object.prototype ? this.host.global.Object.prototype : null;
  }

  globalName(k) {
    if (k === "undefined") return undefined;
    return sym("glob", { name: k });
  }

  set(o, k, v) {
    if (o instanceof Sym) {
      if (typeof k === "symbol") throw new PeError("a private mark is put on a program value");
      this.hooks.effect({ t: "setProp", obj: o, key: this.value(k), val: this.value(v) });
      return v;
    }
    if (o === null || o === undefined) throw new GuestThrow(new TypeError(`Cannot set properties of ${o}`));
    if (o === this.host.global) {
      if (!this.lifting) { if (typeof k === "string" && !BLOCKED.has(k)) o[k] = v; return v; }
      if (this.deep && this.hooks.flag(k)) return v;
      const val = this.value(v);
      if (typeof k === "string" && IDENT.test(k)) this.hooks.effect({ t: "setGlobal", name: k, val });
      else this.hooks.effect({ t: "setProp", obj: sym("glob", { name: "globalThis" }), key: this.value(k), val });
      return v;
    }
    if (!isObj(o)) return v;
    if (this.hooks?.isCell(o)) { this.hooks.cellSet(o, k, v); return v; }
    if (k instanceof Sym) {
      if (!isPlain(o) || Array.isArray(o)) throw Object.assign(new PeError("the runtime writes to an unknown index"), { blame: k });
      if (!o[ENTRIES]) Object.defineProperty(o, ENTRIES, { value: Object.entries(o), enumerable: false });
      o[ENTRIES].push([k, v]);
      return v;
    }
    if (typeof o === "function" && !this.meta.has(o)) return v; // builtins cannot be changed
    if (typeof k !== "symbol") k = typeof k === "number" ? k : String(k);
    if (this.deep && k === "__proto__" && isPlain(o) && !Array.isArray(o) && (v === null || v === this.host.global || (isPlain(v) && this.order.has(v)))) {
      this.hooks.write(o, k, v);
      Object.setPrototypeOf(o, v);
      return v;
    }
    if (BLOCKED.has(k)) return v;
    if (this.deep && isPlain(o) && this.hooks.scopeSet(o, k, v)) return v;
    this.hooks?.write(o, k, v);
    try { o[k] = v; } catch (e) { throw new GuestThrow(e); }
    if (o[ENTRIES]) o[ENTRIES].push([k, v]);
    return v;
  }

  // -------------------------------------------------------------------- calls
  call(f, thisv, args) {
    this.tick();
    if (f instanceof Sym) {
      const me = thisv === undefined || thisv === null || thisv === this.host.global || (this.deep && this.hooks.isScope(thisv)) ? null : this.value(thisv);
      return this.hooks.emit("call", { fn: f, thisv: me, args: args.map((a) => this.argument(a)) });
    }
    if (typeof f !== "function") throw new GuestThrow(new TypeError("not a function"));
    if (this.meta.has(f)) {
      if (this.deep && this.lifting && args.some((a) => a instanceof Sym)) return this.hooks.helper(f, args, () => f.apply(thisv, args));
      return f.apply(thisv, args);
    }
    return this.host.callNative(f, thisv, args);
  }

  argument(a) { return a instanceof Sym && a.k === "spread" ? a : this.value(a); }

  callMethod(o, k, args) {
    if (typeof o === "function" || o instanceof Sym) {
      // a runtime calls its own helpers by name, and what it was handed like this
      if (this.deep && this.lifting && (k === "call" || k === "apply") && this.meta.has(o) && this.hooks.isProgram(o)) o = this.hooks.closure(o);
      if (k === "call") return this.call(o, args[0], args.slice(1));
      if (k === "apply" && (!(args[1] instanceof Sym) || o instanceof Sym || !this.meta.has(o))) {
        const list = args[1];
        if (list instanceof Sym && o instanceof Sym) {
          const me = args[0] === undefined || args[0] === null || args[0] === this.host.global ? null : this.value(args[0]);
          return this.hooks.emit("call", { fn: o, thisv: me, args: [sym("spread", { a: list })] });
        }
        if (!(list instanceof Sym)) return this.call(o, args[0], list == null ? [] : Array.from(list));
      }
    }
    if (o instanceof Sym) return this.hooks.emit("mcall", { thisv: o, key: this.value(k), args: args.map((a) => this.argument(a)) });
    if (this.lifting) {
      if (this.deep && o instanceof Map && !(args[0] instanceof Sym)) {
        if (k === "get" || k === "has") {
          this.hooks.read(o, args[0]);
          const v = o[k](args[0]);
          return v === VAR && k === "get" ? this.hooks.scopeGet(o, args[0]) : v;
        }
        if (k === "set") {
          if (!this.hooks.scopeSet(o, args[0], args[1])) { this.hooks.write(o, args[0], args[1]); o.set(args[0], args[1]); }
          return o;
        }
      }
      const direct = Array.isArray(o) && STRUCTURAL.has(k) && !this.hooks.isCell(o);
      if (direct && this.deep && k === "push" && args.length && this.hooks.scopeSet(o, o.length, args[0])) {
        for (const a of args.slice(1)) this.hooks.scopeSet(o, o.length, a);
        return o.length;
      }
      if (direct) {
        this.hooks.write(o, k);
        const r = Array.prototype[k].apply(o, args);
        return Array.isArray(r) && r !== o ? this.alloc(r) : r;
      }
      const lazy = o instanceof Map || o instanceof Set || o instanceof WeakMap || o instanceof WeakSet;
      const f = this.get(o, k);
      if (lazy && !this.meta.has(f)) {
        const x = args[0];
        if (x instanceof Sym) return k === "get" ? undefined : k === "has" ? false : o;
        return f.apply(o, args);
      }
      if (typeof f === "function" && !this.meta.has(f) && args.some((a) => a instanceof Sym) && !this.host.special.has(f)) {
        const base = this.host.nameOf(o) ?? this.value(o);
        return this.hooks.emit("mcall", { thisv: base, key: k, args: args.map((a) => this.argument(a)) });
      }
      return this.call(f, o, args);
    }
    return this.call(this.get(o, k), o, args);
  }

  construct(f, args) {
    this.tick();
    if (f instanceof Sym) return this.hooks.emit("new", { fn: f, args: args.map((a) => this.argument(a)) });
    if (typeof f !== "function") throw new GuestThrow(new TypeError("not a constructor"));
    if (this.meta.has(f)) {
      const proto = f.prototype;
      const obj = this.alloc(Object.create(isObj(proto) ? proto : Object.prototype));
      const r = f.apply(obj, args);
      return isObj(r) ? r : obj;
    }
    return this.host.constructNative(f, args);
  }

  // ----------------------------------------------------------------- compiler
  id(node) {
    let i = this.nodeIds.get(node);
    if (i === undefined) this.nodeIds.set(node, (i = ++scopeIds));
    return i;
  }

  program(ast) {
    const scope = new Scope(null, true);
    scope.add("this");
    this.globalScope = scope;
    scope.strict = isStrict(ast.program);
    this.hoist(ast.program.body, scope);
    const body = this.block(ast.program.body, scope);
    return () => {
      const env = new Env(scope, null);
      this.top = env;
      env.v[0] = this.host.global;
      return body(env);
    };
  }

  /** var and function names of a function body, plus its own let / const */
  hoist(stmts, scope) {
    const visit = (s) => {
      if (!s) return;
      switch (s.type) {
        case "VariableDeclaration": if (s.kind === "var") for (const d of s.declarations) bound(d.id).forEach((n) => scope.add(n)); break;
        case "BlockStatement": s.body.forEach(visit); break;
        case "IfStatement": visit(s.consequent); visit(s.alternate); break;
        case "ForStatement": visit(s.init); visit(s.body); break;
        case "ForInStatement": case "ForOfStatement": visit(s.left); visit(s.body); break;
        case "WhileStatement": case "DoWhileStatement": case "LabeledStatement": visit(s.body); break;
        case "SwitchStatement": for (const c of s.cases) c.consequent.forEach(visit); break;
        case "TryStatement": visit(s.block); visit(s.handler?.body); visit(s.finalizer); break;
      }
    };
    stmts.forEach(visit);
    this.lexical(stmts, scope);
  }

  lexical(stmts, scope) {
    for (const s of stmts) {
      if (s.type === "FunctionDeclaration") scope.add(s.id.name);
      else if (s.type === "VariableDeclaration" && s.kind !== "var") for (const d of s.declarations) bound(d.id).forEach((n) => scope.add(n));
      else if (s.type === "ClassDeclaration") scope.add(s.id.name);
    }
  }

  lookup(name, scope) {
    let depth = 0;
    for (let s = scope; s; s = s.parent, depth++) {
      const i = s.names.get(name);
      if (i !== undefined) return { depth, i };
    }
    return null;
  }

  variable(name, scope) {
    const I = this;
    const r = this.lookup(name, scope);
    if (!r) {
      const host = this.host;
      return {
        name,
        get: () => {
          if (name === "undefined") return undefined;
          if (host.has(name)) return host.global[name];
          if (I.lifting) return sym("glob", { name });
          throw new GuestThrow(new ReferenceError(name + " is not defined"));
        },
        has: () => host.has(name) || I.lifting,
        set: (env, v) => I.set(host.global, name, v),
      };
    }
    const { depth, i } = r;
    const up = depth === 0 ? (e) => e : depth === 1 ? (e) => e.p : (e) => { for (let d = 0; d < depth; d++) e = e.p; return e; };
    return {
      name,
      has: () => true,
      get: (e) => { const at = up(e); if (I.lifting) I.hooks.readSlot(at, i); return at.v[i]; },
      set: (e, v) => { const at = up(e); if (I.lifting) I.hooks.writeSlot(at, i); return (at.v[i] = v); },
    };
  }

  /** assignment target: returns (env, value) => void */
  pattern(node, scope) {
    const I = this;
    switch (node.type) {
      case "Identifier": { const v = this.variable(node.name, scope); return (env, x) => { v.set(env, x); }; }
      case "MemberExpression": { const o = this.expr(node.object, scope), k = this.key(node, scope); return (env, x) => { I.set(o(env), k(env), x); }; }
      case "AssignmentPattern": {
        const l = this.pattern(node.left, scope), d = this.expr(node.right, scope);
        return (env, x) => { l(env, x === undefined ? d(env) : x); };
      }
      case "ArrayPattern": {
        const parts = node.elements.map((e) => e && (e.type === "RestElement" ? { rest: this.pattern(e.argument, scope) } : { p: this.pattern(e, scope) }));
        return (env, x) => {
          const list = x instanceof Sym ? null : Array.isArray(x) ? x : [...x];
          parts.forEach((p, i) => {
            if (!p) return;
            if (p.rest) p.rest(env, I.alloc(list.slice(i)));
            else p.p(env, I.get(list ?? x, i));
          });
        };
      }
      case "ObjectPattern": {
        const parts = node.properties.map((p) => {
          if (p.type === "RestElement") throw new PeError("object rest in the runtime is not supported");
          return { k: this.propertyKey(p, scope), p: this.pattern(p.value, scope) };
        });
        return (env, x) => { for (const { k, p } of parts) p(env, I.get(x, k(env))); };
      }
      default: throw new PeError("unsupported pattern " + node.type);
    }
  }

  fn(node, scope) {
    const I = this;
    const inner = new Scope(scope, true);
    const arrow = node.type === "ArrowFunctionExpression";
    if (!arrow) { inner.add("this"); inner.add("arguments"); }
    const self = node.id && node.type === "FunctionExpression" ? node.id.name : null;
    if (self) inner.add(self);
    for (const p of node.params) bound(p).forEach((n) => inner.add(n));
    const isBlock = node.body.type === "BlockStatement";
    if (node.method || (isBlock && isStrict(node.body))) inner.strict = true;
    if (isBlock) this.hoist(node.body.body, inner);
    const params = node.params.map((p) => (p.type === "RestElement" ? { rest: this.pattern(p.argument, inner) } : { p: this.pattern(p, inner) }));
    let body = null; // compiled on first use: most helpers of a runtime never run
    const compile = () => {
      body = isBlock ? this.block(node.body.body, inner) : this.expr(node.body, inner);
    };
    const run = (env, thisv, args, f) => {
      I.tick();
      if (!body) compile();
      const e = I.keep(new Env(inner, env));
      e.fn = f;
      if (!arrow) { e.v[0] = thisv === undefined && !inner.strict ? I.host.global : thisv; e.v[1] = args; }
      if (self) e.v[inner.names.get(self)] = f;
      const list = args instanceof Sym ? null : args;
      for (let i = 0; i < params.length; i++) {
        if (!params[i].rest) params[i].p(e, list ? list[i] : sym("member", { obj: args, key: i }));
        else if (list) params[i].rest(e, I.alloc(list.slice(i)));
        else if (i) throw new PeError("rest parameter after others");
        else params[i].rest(e, args);
      }
      const r = body(e);
      const v = !isBlock ? r : r instanceof Ret ? r.v : undefined;
      I.settled = node.async ? { v } : null;
      return v;
    };
    return (env) => {
      const made = function (...args) { return run(env, this, args, f); };
      const f = I.keep(made);
      if (f !== made) return f;
      I.meta.set(f, { node, env, scope, run: (thisv, args) => run(env, thisv, args, f) });
      return named(f, node);
    };
  }

  /** a class without a parent, as the constructor function it amounts to */
  class(node, outer) {
    const I = this;
    // only errors are extended in practice, and what is left of those is their name
    const parent = node.superClass ? this.expr(node.superClass, outer) : null;
    const scope = new Scope(outer, false);
    scope.strict = true;
    if (node.id) scope.add(node.id.name);
    const self = node.id && this.variable(node.id.name, scope);
    const members = [], fields = [];
    let ctor = null;
    // field values are worked out for each object, with it as `this`
    const thunk = (value) => this.fn({ type: "FunctionExpression", id: null, params: [], method: true, body: { type: "BlockStatement", body: [{ type: "ReturnStatement", argument: value }] } }, scope);
    for (const m of node.body.body) {
      const key = () => (m.computed ? this.expr(m.key, scope) : constant(memberName(m.key)));
      if (m.type === "ClassMethod" || m.type === "ClassPrivateMethod") {
        if (m.kind === "constructor") { ctor = m; continue; }
        members.push({ key: key(), kind: m.kind, isStatic: m.static, value: this.fn({ ...m, type: "FunctionExpression", id: null, method: true }, scope) });
      } else if (m.type === "ClassProperty" || m.type === "ClassPrivateProperty") {
        (m.static ? members : fields).push({ key: key(), kind: "field", isStatic: m.static, value: m.value ? thunk(m.value) : null });
      } else throw new PeError("unsupported class member " + m.type);
    }
    if (parent && ctor) throw new PeError("a class of the runtime extends another");
    const make = this.fn({ type: "FunctionExpression", id: null, givenName: node.id?.name, method: true, params: ctor?.params ?? [], body: ctor?.body ?? { type: "BlockStatement", body: [] } }, scope);
    return (outerEnv) => {
      const env = I.keep(new Env(scope, outerEnv));
      const f = make(env);
      const up = parent?.(env);
      if (up !== undefined && isObj(up.prototype)) Object.setPrototypeOf(f.prototype, up.prototype);
      if (fields.length) {
        const meta = I.meta.get(f), { run } = meta;
        const own = fields.map((x) => [x.key(env), x.value?.(env)]);
        const init = function (...args) {
          for (const [k, v] of own) I.set(this, k, v && I.meta.get(v).run(this, []));
          return run(this, args);
        };
        I.meta.set(init, meta);
        I.order.set(init, ++I.count);
        return finish(env, init, f);
      }
      return finish(env, f, f);
    };
    function finish(env, c, f) {
      Object.defineProperty(c, "name", { value: f.name, configurable: true });
      self?.set(env, c);
      I.order.set(c.prototype, ++I.count);
      for (const x of members) {
        const at = x.isStatic ? c : c.prototype, k = x.key(env), v = x.value?.(env);
        if (x.kind === "field") I.set(at, k, v && I.meta.get(v).run(c, []));
        else Object.defineProperty(at, k, x.kind === "method" ? { value: v, writable: true, configurable: true } : { [x.kind]: v, configurable: true });
      }
      return c;
    }
  }

  /** run statements that already have their scope */
  sequence(stmts, scope) {
    const hoisted = [];
    for (const s of stmts) if (s.type === "FunctionDeclaration") hoisted.push([this.variable(s.id.name, scope), this.fn(s, scope)]);
    const kept = stmts.filter((s) => s.type !== "FunctionDeclaration" && s.type !== "EmptyStatement");
    const list = kept.map((s) => this.stmt(s, scope));
    const from = (env, i) => {
      for (; i < list.length; i++) {
        const r = list[i](env);
        if (r !== undefined) return r;
      }
      return undefined;
    };
    const at = kept.findIndex((s) => this.ancestorNodes?.has(s) || this.haltLoops.has(s));
    return {
      run: (env) => { for (const [v, make] of hoisted) v.set(env, make(env)); return from(env, 0); },
      after: at < 0 ? null : (env) => from(env, at + 1),
    };
  }

  block(stmts, scope, node = null) {
    const own = node && stmts.some((s) => s.type === "FunctionDeclaration" || s.type === "ClassDeclaration" || (s.type === "VariableDeclaration" && s.kind !== "var"));
    if (own) { const s = new Scope(scope, false); this.lexical(stmts, s); scope = s; }
    const seq = this.sequence(stmts, scope);
    if (seq.after) this.ancestors.set(node ?? stmts, { scope, after: (env, c) => (c === undefined ? seq.after(env) : c) });
    if (!own) return seq.run;
    return (env) => { return seq.run(this.keep(new Env(scope, env))); };
  }

  stmt(node, scope, labels = []) {
    const I = this;
    switch (node.type) {
      case "EmptyStatement": case "FunctionDeclaration": return () => undefined;
      case "DebuggerStatement": return () => { if (I.lifting) I.hooks.effect({ t: "debugger" }); };
      case "ExpressionStatement": { const e = this.expr(node.expression, scope); return (env) => { e(env); }; }
      case "VariableDeclaration": {
        const ds = node.declarations.filter((d) => d.init || node.kind !== "var").map((d) => {
          const init = d.init ? this.expr(d.init, scope) : null;
          if (d.init && /Function/.test(d.init.type) && !d.init.id && d.id.type === "Identifier") d.init.givenName = d.id.name;
          return [this.pattern(d.id, scope), init];
        });
        return (env) => { for (const [p, i] of ds) p(env, i ? i(env) : undefined); };
      }
      case "BlockStatement": return this.block(node.body, scope, node);
      case "ClassDeclaration": { const v = this.variable(node.id.name, scope), c = this.class(node, scope); return (env) => { v.set(env, c(env)); }; }
      case "ReturnStatement": { const e = node.argument ? this.expr(node.argument, scope) : null; return (env) => new Ret(e ? e(env) : undefined); }
      case "ThrowStatement": {
        const e = this.expr(node.argument, scope);
        const call = node.argument.type === "CallExpression" && node.argument.callee.type === "Identifier" && this.expr(node.argument.callee, scope);
        return (env) => {
          if (call && I.lifting && !I.exact) {
            const name = errorMaker(I.meta.get(call(env))?.node);
            if (name && I.host.has(name)) {
              const error = I.construct(I.host.global[name], ["?"]);
              I.vague.add(error);
              throw new GuestThrow(error);
            }
          }
          throw new GuestThrow(e(env));
        };
      }
      case "BreakStatement": { const j = node.label ? new Jump("break", node.label.name) : BREAK; return () => j; }
      case "ContinueStatement": { const j = node.label ? new Jump("continue", node.label.name) : CONTINUE; return () => j; }
      case "IfStatement": {
        const t = this.expr(node.test, scope), c = this.stmt(node.consequent, scope), a = node.alternate ? this.stmt(node.alternate, scope) : null;
        return (env) => (I.truthy(t(env)) ? c(env) : a ? a(env) : undefined);
      }
      case "LabeledStatement": {
        const label = node.label.name;
        const body = this.stmt(node.body, scope, [...labels, label]);
        const done = (r) => (r instanceof Jump && r.jump === "break" && r.label === label ? undefined : r);
        if (this.ancestorNodes?.has(node)) this.ancestors.set(node, { scope, after: (env, c) => done(c) });
        return (env) => done(body(env));
      }
      case "WhileStatement": return this.loop(node, scope, null, node.test, null, node.body, labels);
      case "ForStatement": {
        if (node.init?.type === "VariableDeclaration" && node.init.kind !== "var") {
          const s = new Scope(scope, false);
          this.lexical([node.init], s);
          const run = this.loop(node, s, node.init, node.test, node.update, node.body, labels);
          return (env) => { return run(I.keep(new Env(s, env))); };
        }
        return this.loop(node, scope, node.init, node.test, node.update, node.body, labels);
      }
      case "DoWhileStatement": {
        const t = this.expr(node.test, scope), b = this.stmt(node.body, scope);
        return (env) => {
          for (;;) {
            I.tick();
            const r = b(env);
            if (r === BREAK) return;
            if (r !== undefined && r !== CONTINUE && !(r instanceof Jump && r.jump === "continue" && labels.includes(r.label))) return r;
            if (!I.truthy(t(env))) return;
          }
        };
      }
      case "ForInStatement": case "ForOfStatement": {
        const decl = node.left.type === "VariableDeclaration" ? node.left : null;
        const s = decl && decl.kind !== "var" ? new Scope(scope, false) : scope;
        if (s !== scope) this.lexical([decl], s);
        const left = this.pattern(decl ? decl.declarations[0].id : node.left, s);
        const obj = this.expr(node.right, scope), b = this.stmt(node.body, s);
        const isIn = node.type === "ForInStatement";
        return (env) => {
          const o = obj(env);
          if (o instanceof Sym) {
            // `for (k in o) keys.push(k)`: the keys, as one value
            const list = isIn && keyList(node);
            const to = list && this.variable(list, scope);
            if (!to || !Array.isArray(to.get(env)) || to.get(env).length) throw new PeError("the runtime loops over a program value");
            to.set(env, I.hooks.emit("forin", { src: o, list: true }));
            return;
          }
          const list = [];
          if (isIn) { for (const k in o) list.push(k); } else if (o === null || o === undefined || typeof o[Symbol.iterator] !== "function") throw new GuestThrow(new TypeError("not iterable"));
          else list.push(...o);
          for (const x of list) {
            I.tick();
            let e = env;
            if (s !== scope) e = I.keep(new Env(s, env));
            left(e, x);
            const r = b(e);
            if (r === BREAK) return;
            if (r !== undefined && r !== CONTINUE && !(r instanceof Jump && r.jump === "continue" && labels.includes(r.label))) return r;
          }
        };
      }
      case "SwitchStatement": return this.switch(node, scope);
      case "TryStatement": return this.try(node, scope);
      default: throw new PeError("unsupported runtime statement " + node.type);
    }
  }

  switch(node, outer) {
    const I = this;
    const d = this.expr(node.discriminant, outer);
    const all = node.cases.flatMap((c) => c.consequent);
    const own = all.some((s) => s.type === "FunctionDeclaration" || (s.type === "VariableDeclaration" && s.kind !== "var"));
    const scope = own ? new Scope(outer, false) : outer;
    if (own) this.lexical(all, scope);
    const cases = node.cases.map((c) => ({ test: c.test ? this.expr(c.test, scope) : null, body: this.sequence(c.consequent, scope).run }));
    const literal = (c) => !c.test || c.test.type === "NumericLiteral" || c.test.type === "StringLiteral";
    let table = null;
    if (node.cases.every(literal)) {
      table = new Map();
      node.cases.forEach((c, i) => { if (c.test && !table.has(c.test.value)) table.set(c.test.value, i); });
    }
    const def = node.cases.findIndex((c) => !c.test);
    return (parent) => {
      const v = d(parent);
      let env = parent;
      if (own) env = I.keep(new Env(scope, parent));
      let i = -1;
      if (table && !(v instanceof Sym)) i = table.get(v) ?? -1;
      else for (let j = 0; j < cases.length; j++) if (cases[j].test && I.truthy(I.binary("===", v, cases[j].test(env)))) { i = j; break; }
      if (i < 0) i = def;
      if (i < 0) return;
      for (; i < cases.length; i++) {
        const r = cases[i].body(env);
        if (r === BREAK) return;
        if (r !== undefined) return r;
      }
    };
  }

  try(node, scope) {
    const I = this;
    const b = this.block(node.block.body, scope, node.block);
    let h = null;
    if (node.handler) {
      const s = new Scope(scope, false);
      if (node.handler.param) bound(node.handler.param).forEach((n) => s.add(n));
      const p = node.handler.param ? this.pattern(node.handler.param, s) : null;
      const body = this.block(node.handler.body.body, s, node.handler.body);
      h = (env, value) => {
        const e = I.keep(new Env(s, env));
        p?.(e, value);
        return body(e);
      };
    }
    const f = node.finalizer ? this.block(node.finalizer.body, scope, node.finalizer) : null;
    const real = (e) => {
      if (e instanceof GuestThrow) return e;
      if (e instanceof RangeError && /call stack/i.test(e.message)) throw new PeError("the runtime recurses too deeply");
      throw e;
    };
    if (this.ancestorNodes?.has(node)) this.ancestors.set(node, {
      scope,
      after: (env, c) => c, // what `finally` puts back does not matter once the frame is left
      caught: h && ((env, value) => h(env, value)),
    });
    return (env) => {
      let r;
      try {
        try {
          if (I.trip === node) { I.trip = null; I.sprung = true; throw new GuestThrow(I.tripped); }
          r = b(env);
        } catch (e) {
          const g = real(e);
          if (I.lifting && I.guards?.has(node) && g.value instanceof Error) throw new Report(g.value);
          if (!h) throw g;
          r = h(env, g.value);
        }
      } catch (e) {
        if (f && e instanceof GuestThrow) { const c = f(env); if (c !== undefined) return c; }
        throw e;
      }
      if (f) { const c = f(env); if (c !== undefined) return c; }
      return r;
    };
  }

  loop(node, scope, init, test, update, body, labels) {
    const I = this;
    const i = init ? (init.type === "VariableDeclaration" ? this.stmt(init, scope) : this.expr(init, scope)) : null;
    const t = test ? this.expr(test, scope) : null;
    const u = update ? this.expr(update, scope) : null;
    const b = this.stmt(body, scope);
    const again = (r) => r === undefined || r === CONTINUE || (r instanceof Jump && r.jump === "continue" && labels.includes(r.label));
    const go = (c) => {
      // copying the arguments one by one: they are read by index later
      if (c instanceof Sym && c.k === "bin" && c.op === "<" && lengthOfArgs(c.b)) return false;
      return I.truthy(c);
    };
    const run = (env, first) => {
      for (;; first = false) {
        I.tick();
        if (!first && u) u(env);
        if (I.haltLoops.has(node)) { const r = I.reached(env); if (r !== undefined) return r; }
        if (t && !go(t(env))) return;
        const r = b(env);
        if (r === BREAK) return;
        if (!again(r)) return r;
      }
    };
    if (this.haltLoops.has(node)) {
      this.loopParts.set(scope, {
        node,
        scope,
        /** one iteration from the loop head; Halt means the head was reached again */
        iterate: (env) => {
          if (t && !go(t(env))) return;
          const r = b(env);
          if (r === BREAK) return;
          if (!again(r)) return r;
          if (u) u(env);
          throw new Halt(env);
        },
      });
    } else if (this.ancestorNodes?.has(node)) {
      this.ancestors.set(node, { scope, after: (env, c) => (c === BREAK ? undefined : again(c) ? run(env, false) : c) });
    }
    return (env) => { if (i) i(env); return run(env, true); };
  }

  /** called at the head of the dispatch loop */
  reached(env) { throw new Halt(env); }

  key(node, scope) {
    if (!node.computed) { const name = memberName(node.property); return () => name; }
    return this.expr(node.property, scope);
  }

  propertyKey(p, scope) {
    if (p.computed) return this.expr(p.key, scope);
    const name = p.key.type === "Identifier" ? p.key.name : String(p.key.value);
    return () => name;
  }

  expr(node, scope) {
    const I = this;
    switch (node.type) {
      case "NumericLiteral": case "StringLiteral": case "BooleanLiteral": { const v = node.value; return () => v; }
      case "BigIntLiteral": { const v = BigInt(node.value); return () => v; }
      case "NullLiteral": return () => null;
      case "RegExpLiteral": return () => new RegExp(node.pattern, node.flags);
      case "TemplateLiteral": {
        const parts = node.expressions.map((e) => this.expr(e, scope));
        return (env) => {
          let s = node.quasis[0].value.cooked;
          parts.forEach((p, i) => {
            const v = p(env);
            const text = !(v instanceof Sym) ? String(v) : typeof s === "string" ? v : sym("mcall", { thisv: "", key: "concat", args: [v] });
            const tail = node.quasis[i + 1].value.cooked;
            s = s === "" && text instanceof Sym ? sym("bin", { op: "+", a: "", b: text }) : I.binary("+", s, text);
            if (tail) s = I.binary("+", s, tail);
          });
          return s;
        };
      }
      case "Identifier": return this.variable(node.name, scope).get;
      case "ThisExpression": return this.variable("this", scope).get;
      case "MetaProperty": return () => undefined;
      case "ParenthesizedExpression": return this.expr(node.expression, scope);
      case "FunctionExpression": case "ArrowFunctionExpression": return this.fn(node, scope);
      case "ClassExpression": return this.class(node, scope);
      case "SequenceExpression": { const es = node.expressions.map((e) => this.expr(e, scope)); return (env) => { let r; for (const e of es) r = e(env); return r; }; }
      case "ArrayExpression": {
        const es = this.list(node.elements, scope);
        return (env) => {
          const a = es(env);
          if (a.length) I.tuples?.add(a);
          return I.alloc(a, node);
        };
      }
      case "ObjectExpression": return this.object(node, scope);
      case "ConditionalExpression": {
        const t = this.expr(node.test, scope), c = this.expr(node.consequent, scope), a = this.expr(node.alternate, scope);
        return (env) => (I.truthy(t(env)) ? c(env) : a(env));
      }
      case "LogicalExpression": {
        const l = this.expr(node.left, scope), r = this.expr(node.right, scope), op = node.operator;
        const pure = isPure(node.right);
        return (env) => {
          const a = l(env);
          if (op === "??") {
            if (a instanceof Sym) return I.truthy(I.binary("==", a, null)) ? r(env) : a;
            return a === null || a === undefined ? r(env) : a;
          }
          if (a instanceof Sym && pure && op === "&&") {
            // a false right-hand side settles it whatever the left one is
            const b = r(env);
            if (!(b instanceof Sym) && !b) return b;
            return I.truthy(a) ? b : a;
          }
          const yes = I.truthy(a);
          return op === "&&" ? (yes ? r(env) : a) : yes ? a : r(env);
        };
      }
      case "BinaryExpression": {
        const l = this.expr(node.left, scope), r = this.expr(node.right, scope), op = node.operator;
        const f = op === "in" || op === "instanceof" ? null : BINARY[op];
        return (env) => {
          const a = l(env), b = r(env);
          if (f && typeof a === "number" && typeof b === "number") return f(a, b);
          return I.binary(op, a, b);
        };
      }
      case "UnaryExpression": return this.unary(node, scope);
      case "UpdateExpression": {
        const ref = this.ref(node.argument, scope), op = node.operator === "++" ? "+" : "-", { prefix } = node;
        return (env) => {
          const r = ref(env);
          let old = r.get();
          if (old instanceof Sym) {
            const from = sym("un", { op: "+", a: old });
            const next = r.set(sym("bin", { op, a: from, b: 1 }));
            return prefix ? next : from;
          }
          if (typeof old !== "bigint") old = Number(old);
          const v = typeof old === "bigint" ? (op === "+" ? old + 1n : old - 1n) : op === "+" ? old + 1 : old - 1;
          r.set(v);
          return prefix ? v : old;
        };
      }
      case "AssignmentExpression": return this.assignment(node, scope);
      case "MemberExpression": { const o = this.expr(node.object, scope), k = this.key(node, scope); return (env) => I.get(o(env), k(env)); }
      case "OptionalMemberExpression": case "OptionalCallExpression": {
        const chain = this.optional(node, scope);
        return (env) => { const r = chain(env); return r === SHORT ? undefined : r.v; };
      }
      case "CallExpression": {
        const args = this.list(node.arguments, scope);
        if (node.callee.type === "MemberExpression") {
          const o = this.expr(node.callee.object, scope), k = this.key(node.callee, scope);
          return (env) => { const obj = o(env), key = k(env); return I.callMethod(obj, key, args(env)); };
        }
        const keys = !node.arguments.length && keyGenerator(node.callee);
        if (keys) {
          const o = this.expr(keys, scope);
          return (env) => {
            const v = o(env), list = [];
            if (v instanceof Sym) return I.hooks.emit("forin", { src: v, list: true });
            for (const k in v) list.push(k);
            return I.alloc(list);
          };
        }
        const c = this.expr(node.callee, scope);
        return (env) => { const f = c(env); return I.call(f, undefined, args(env)); };
      }
      case "NewExpression": {
        const c = this.expr(node.callee, scope), args = this.list(node.arguments, scope);
        return (env) => {
          const f = c(env), o = I.construct(f, args(env));
          return I.deep && o instanceof Map ? I.hooks.alloc(o, node) : o;
        };
      }
      case "AwaitExpression": {
        const a = this.expr(node.argument, scope);
        const calls = node.argument.type === "CallExpression";
        return (env) => {
          I.settled = null;
          const v = a(env);
          // the runtime waiting for a part of itself
          if (calls && I.settled && I.settled.v === v) return v;
          if (!I.lifting) throw new PeError("the runtime waits while it starts");
          return I.hooks.emit("await", { a: I.value(v) });
        };
      }
      default: throw new PeError("unsupported runtime expression " + node.type);
    }
  }

  optional(node, scope) {
    const I = this;
    // {v, self}: the value and what a call of it gets as `this`
    if (node.type === "OptionalMemberExpression" || node.type === "MemberExpression") {
      const o = this.optional(node.object, scope), k = this.key(node, scope);
      return (env) => {
        const b = o(env);
        if (b === SHORT || (node.optional && (b.v === null || b.v === undefined))) return SHORT;
        return { v: I.get(b.v, k(env)), self: b.v };
      };
    }
    if (node.type === "OptionalCallExpression" || node.type === "CallExpression") {
      const c = this.optional(node.callee, scope), args = this.list(node.arguments, scope);
      return (env) => {
        const f = c(env);
        if (f === SHORT || (node.optional && (f.v === null || f.v === undefined))) return SHORT;
        return { v: I.call(f.v, f.self, args(env)) };
      };
    }
    const e = this.expr(node, scope);
    return (env) => ({ v: e(env) });
  }

  list(nodes, scope) {
    const I = this;
    const es = nodes.map((n) => (n ? { spread: n.type === "SpreadElement", e: this.expr(n.type === "SpreadElement" ? n.argument : n, scope) } : null));
    return (env) => {
      const out = [];
      for (const x of es) {
        if (!x) { out.length++; continue; }
        const v = x.e(env);
        if (!x.spread) out.push(v);
        else if (v instanceof Sym) {
          if (v.k === "arr") out.push(...v.elems);
          else out.push(sym("spread", { a: v }));
        } else {
          if (v === null || v === undefined || typeof v[Symbol.iterator] !== "function") throw new GuestThrow(new TypeError("not iterable"));
          out.push(...v);
        }
      }
      return out;
    };
  }

  object(node, scope) {
    const I = this;
    const props = node.properties.map((p) => {
      if (p.type === "SpreadElement") return { spread: this.expr(p.argument, scope) };
      const key = this.propertyKey(p, scope);
      if (p.type === "ObjectMethod") {
        const f = this.fn({ ...p, type: "FunctionExpression", id: null, method: true }, scope);
        return { key, kind: p.kind, value: f };
      }
      const proto = !p.computed && (p.key.name ?? p.key.value) === "__proto__";
      return { key, proto, value: this.expr(p.value, scope) };
    });
    return (env) => {
      const o = {};
      for (const p of props) {
        if (p.spread) {
          const s = p.spread(env);
          if (s instanceof Sym) throw new PeError("the runtime copies an unknown object");
          if (s) for (const [k, v] of s[ENTRIES] ?? Object.entries(s)) I.define(o, k, v);
          continue;
        }
        const k = p.key(env), v = p.value(env);
        if (p.proto) { if (v === null) Object.setPrototypeOf(o, null); continue; }
        if (p.kind === "get" || p.kind === "set") { Object.defineProperty(o, k, { [p.kind]: v, configurable: true, enumerable: true }); continue; }
        I.define(o, k, v);
      }
      return I.alloc(o, node);
    };
  }

  define(o, k, v) {
    if (k instanceof Sym || o[ENTRIES]) {
      if (!o[ENTRIES]) Object.defineProperty(o, ENTRIES, { value: Object.entries(o), enumerable: false });
      o[ENTRIES].push([k, v]);
      if (k instanceof Sym) return;
    }
    if (!BLOCKED.has(k)) o[k] = v;
  }

  unary(node, scope) {
    const I = this, op = node.operator;
    if (op === "delete") {
      if (node.argument.type !== "MemberExpression") return () => true;
      const o = this.expr(node.argument.object, scope), k = this.key(node.argument, scope);
      return (env) => {
        const obj = o(env), key = k(env);
        if (obj instanceof Sym || key instanceof Sym) return I.hooks.emit("delete", { obj: I.value(obj), key: I.value(key) });
        if (!isPlain(obj)) return true;
        if (I.deep && obj[key] === VAR) return true; // it is declared anew right after that
        I.hooks?.write(obj, key);
        return delete obj[key];
      };
    }
    if (op === "typeof" && node.argument.type === "Identifier") {
      const v = this.variable(node.argument.name, scope);
      // while it starts, a runtime puts what there is of these within reach: whatever it does not list, it looks up itself
      const optional = I.deep && MODULE_NAMES.has(node.argument.name);
      return (env) => { if (!v.has() || (optional && I.lifting && I.hooks.starting() && v.get(env)?.k === "glob")) return "undefined"; const x = v.get(env); return !(x instanceof Sym) ? typeof x : I.deep && x.k === "this" ? "object" : sym("un", { op, a: x }); };
    }
    const a = this.expr(node.argument, scope), f = UNARY[op];
    return (env) => {
      const v = a(env);
      if (v instanceof Sym) {
        if (op === "typeof" && ["arr", "obj", "regex", "args"].includes(v.k)) return "object";
        if (op === "typeof" && v.k === "closure") return "function";
        if (I.deep && op === "typeof" && v.k === "this") return "object";
        if (I.deep && /^[-+~]$/.test(op) && noNumber(v)) return f(NaN);
        return sym("un", { op, a: v });
      }
      try { return f(v); } catch (e) { throw new GuestThrow(e); }
    };
  }

  assignment(node, scope) {
    const I = this;
    if (node.feedsItself) {
      node.feedsItself = false;
      const run = this.assignment(node, scope), r = this.lookup(node.left.name, scope);
      node.feedsItself = true;
      if (!r) return run;
      return (env) => {
        if (!I.lifting) return run(env);
        let at = env;
        for (let d = 0; d < r.depth; d++) at = at.p;
        const before = I.hooks.mute(at, r.i);
        try { return run(env); } finally { I.hooks.mute(before?.env, before?.i); }
      };
    }
    const rhs = this.expr(node.right, scope);
    if (node.operator === "=") {
      if (node.left.type === "Identifier") {
        const v = this.variable(node.left.name, scope);
        if (/Function/.test(node.right.type) && !node.right.id) node.right.givenName = node.left.name;
        return (env) => v.set(env, rhs(env));
      }
      if (node.left.type === "MemberExpression") {
        const o = this.expr(node.left.object, scope), k = this.key(node.left, scope);
        return (env) => { const obj = o(env), key = k(env); return I.set(obj, key, rhs(env)); };
      }
      const p = this.pattern(node.left, scope);
      return (env) => { const v = rhs(env); p(env, v); return v; };
    }
    const op = node.operator.slice(0, -1), ref = this.ref(node.left, scope);
    if (op === "&&" || op === "||" || op === "??") {
      return (env) => {
        const r = ref(env), old = r.get();
        const go = op === "??" ? (old instanceof Sym ? I.truthy(I.binary("==", old, null)) : old === null || old === undefined) : I.truthy(old) === (op === "&&");
        return go ? r.set(rhs(env)) : old;
      };
    }
    return (env) => {
      const r = ref(env), a = r.get(), b = rhs(env);
      return r.set(I.binary(op, a, b));
    };
  }

  ref(node, scope) {
    const I = this;
    if (node.type === "Identifier") {
      const v = this.variable(node.name, scope);
      return (env) => ({ get: () => v.get(env), set: (x) => v.set(env, x) });
    }
    const o = this.expr(node.object, scope), k = this.key(node, scope);
    return (env) => {
      const obj = o(env), key = k(env);
      return { get: () => I.get(obj, key), set: (x) => I.set(obj, key, x) };
    };
  }
}

/** stands in a scope object for a value that is kept in a variable of the program */
export const VAR = Symbol("variable");

/** make `old` hold what `made` does */
function refill(old, made) {
  if (old instanceof Env) { old.v = made.v; old.p = made.p; }
  else if (Array.isArray(old)) { if (!Array.isArray(made)) throw new PeError("a step did not repeat"); old.length = 0; for (let i = 0; i < made.length; i++) old[i] = made[i]; }
  else if (old instanceof Map) { const all = [...made]; old.clear(); for (const [k, v] of all) old.set(k, v); }
  else if (isPlain(old)) {
    for (const k of Object.keys(old)) delete old[k];
    Object.defineProperties(old, Object.getOwnPropertyDescriptors(made));
    Object.setPrototypeOf(old, Object.getPrototypeOf(made));
  }
  return old;
}

const constant = (v) => () => v;
const memberName = (n) => (n.type === "PrivateName" ? "#" + n.id.name : n.type === "Identifier" ? n.name : String(n.value));
const isStrict = (body) => !!body.directives?.some((d) => d.value.value === "use strict");

const NUMERIC = new Set(["&", "|", "^", "<<", ">>", ">>>", "*", "/", "-", "%", "**"]);
/** `this` of a function is an object, which is no number whatever is added to it */
const noNumber = (v) => v instanceof Sym && (v.k === "this" || (v.k === "bin" && v.op === "+" && (noNumber(v.a) || noNumber(v.b))));

const SHORT = Symbol("short circuit");

function named(f, node) {
  const name = node.id?.name ?? node.givenName ?? "";
  Object.defineProperty(f, "name", { value: name, configurable: true, writable: true });
  Object.defineProperty(f, "length", { value: node.params.filter((p) => p.type !== "RestElement").length, configurable: true, writable: true });
  return f;
}

/** names bound by a pattern */
export function bound(p) {
  switch (p?.type) {
    case "Identifier": return [p.name];
    case "AssignmentPattern": return bound(p.left);
    case "RestElement": return bound(p.argument);
    case "ArrayPattern": return p.elements.flatMap((e) => (e ? bound(e) : []));
    case "ObjectPattern": return p.properties.flatMap((q) => bound(q.type === "RestElement" ? q : q.value));
    default: return [];
  }
}

/** cannot change anything or call the program, so it may run early */
function isPure(n) {
  switch (n.type) {
    case "Identifier": case "NumericLiteral": case "StringLiteral": case "BooleanLiteral": case "NullLiteral": case "ThisExpression": return true;
    case "BinaryExpression": case "LogicalExpression": return isPure(n.left) && isPure(n.right);
    case "UnaryExpression": return n.operator !== "delete" && isPure(n.argument);
    default: return false;
  }
}

const single = (n) => (n.type === "BlockStatement" ? (n.body.length === 1 ? n.body[0] : null) : n);
const loopName = (n) => (n.left.type === "VariableDeclaration" ? n.left.declarations[0].id : n.left).name;

/** `for (k in o) list.push(k)` -> "list" */
function keyList(loop) {
  const e = single(loop.body)?.expression;
  if (e?.type !== "CallExpression" || e.callee.type !== "MemberExpression" || e.arguments.length !== 1) return null;
  const { object, property, computed } = e.callee;
  const push = computed ? property.value === "push" : property.name === "push";
  return push && object.type === "Identifier" && e.arguments[0].type === "Identifier" && e.arguments[0].name === loopName(loop) ? object.name : null;
}

/** `(function* () { for (k in o) yield k; })()` -> `o` */
function keyGenerator(fn) {
  if (fn.type !== "FunctionExpression" || !fn.generator || fn.params.length || fn.body.body.length !== 1) return null;
  const loop = fn.body.body[0];
  const e = loop.type === "ForInStatement" && single(loop.body)?.expression;
  return e && e.type === "YieldExpression" && !e.delegate && e.argument?.type === "Identifier" && e.argument.name === loopName(loop) && loop.right.type === "Identifier" && loop.right.name !== e.argument.name ? loop.right : null;
}

/** a function that only words an error, `(…) => { …; return new TypeError(…); }` -> "TypeError" */
function errorMaker(node) {
  if (!node || node.async || node.generator) return null;
  if (node.errorName !== undefined) return node.errorName;
  let made = node.body;
  if (made.type === "BlockStatement") {
    let returns = 0;
    const count = (n) => {
      if (n.type === "ReturnStatement") returns++;
      if (/Function|ThrowStatement|ObjectMethod|Class/.test(n.type)) { if (n.type === "ThrowStatement") returns = 9; return; }
      for (const k in n) for (const c of Array.isArray(n[k]) ? n[k] : [n[k]]) if (c && typeof c.type === "string") count(c);
    };
    count(made);
    const last = made.body.at(-1);
    made = returns === 1 && last?.type === "ReturnStatement" ? last.argument : null;
  }
  const ok = made?.type === "NewExpression" && made.callee.type === "Identifier" && /^(Type|Range|Reference|Syntax)?Error$/.test(made.callee.name);
  return (node.errorName = ok ? made.callee.name : null);
}
