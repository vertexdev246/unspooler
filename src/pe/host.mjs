/**
 * The builtins a VM runtime can reach. Constructors, namespaces and prototypes
 * are stand-ins, so that nothing the runtime does can change the real ones, and
 * each of them knows its name so that it can be printed when a runtime hands it
 * to the program.
 */
import { Sym, sym } from "../vm/sym.mjs";
import { atobPure } from "../vm/interp.mjs";
import { BLOCKED, STRUCTURAL, GuestThrow, PeError, isPlain } from "./eval.mjs";

const glob = (name) => sym("glob", { name });
const TYPED = ["Uint8Array", "Int8Array", "Uint16Array", "Int16Array", "Uint32Array", "Int32Array", "Float32Array", "Float64Array", "Uint8ClampedArray"];
const ERRORS = ["Error", "TypeError", "RangeError", "ReferenceError", "SyntaxError", "EvalError", "URIError"];

/** runtimes derive keys from how many parameters a builtin declares */
function arity(e) {
  const find = (n) => (n.k === "glob" ? globalThis[n.name] : find(n.obj)?.[n.key]);
  const f = typeof e.key === "object" ? undefined : find(e);
  return typeof f === "function" ? f.length : undefined;
}

export function makeHost(I) {
  const names = new Map(); // stand-in or real function -> expression
  const special = new Set(); // builtins that work on program values
  const construct = new Map(); // stand-in constructor -> (args) => object
  const real = new Map(); // stand-in constructor -> real one, for instanceof
  const protos = new Map(); // real prototype -> stand-in
  const global = Object.create(null);
  const value = (v) => I.value(v);
  const isObj = (v) => v !== null && (typeof v === "object" || typeof v === "function");
  const alloc = (o) => I.keep(o);

  const name = (v, e) => { if (!names.has(v)) names.set(v, e); };
  const member = (o, k) => sym("member", { obj: o, key: k });
  const own = (o) => isPlain(o) || (typeof o === "function" && I.meta.has(o));
  const lazy = (f) => { special.add(f); return f; };
  const emit = (path, args) => I.hooks.emit("mcall", { thisv: glob(path[0]), key: path[1], args: args.map(value) });

  /** a namespace or constructor `n` with the static functions in `props` */
  const define = (n, target, props = {}) => {
    for (const [k, f] of Object.entries(props)) {
      Object.defineProperty(target, k, { value: f, writable: true, configurable: true, enumerable: false });
      if (typeof f === "function") name(f, member(glob(n), k));
    }
    name(target, glob(n));
    global[n] = target;
    return target;
  };
  const ctor = (n, make, props, call = make, RealClass = null) => {
    const f = function (...args) { return call(...args); };
    construct.set(f, make);
    if (RealClass) {
      real.set(f, RealClass);
      const proto = Object.create(null);
      for (const k of Reflect.ownKeys(RealClass.prototype)) {
        const d = Object.getOwnPropertyDescriptor(RealClass.prototype, k);
        if (typeof d.value !== "function" || BLOCKED.has(k) || k === "constructor") continue;
        proto[k] = d.value;
        name(d.value, member(member(glob(n), "prototype"), typeof k === "string" ? k : member(glob("Symbol"), k.description.replace("Symbol.", ""))));
      }
      proto.constructor = f;
      f.prototype = proto;
      name(proto, member(glob(n), "prototype"));
      protos.set(RealClass.prototype, proto);
    }
    return define(n, f, props);
  };
  const pass = (o, keys) => Object.fromEntries(keys.map((k) => [k, o[k]]));
  const run = (f, thisv, args) => I.call(f, thisv, args);

  // --------------------------------------------------------------- namespaces
  const effectful = (path, value) => lazy(() => (I.lifting ? emit(path, []) : value));
  const math = Object.fromEntries(Object.getOwnPropertyNames(Math).map((k) => [k, Math[k]]));
  math.random = effectful(["Math", "random"], 0.5);
  math.pow = lazy((a, b) => I.binary("**", a, b));
  define("Math", Object.create(null), math);
  define("JSON", Object.create(null), {
    parse: (s, revive) => {
      try {
        return mark(JSON.parse(s, typeof revive === "function" ? function (k, v) { return I.call(revive, this, [k, v]); } : undefined));
      } catch (e) {
        throw e instanceof GuestThrow || !(e instanceof SyntaxError) ? e : new GuestThrow(e);
      }
    },
    stringify: (v, ...how) => JSON.stringify(v, ...how),
  });
  const mark = (v) => { if (isObj(v)) { alloc(v); for (const x of Object.values(v)) mark(x); } return v; };

  const proto = (o) => {
    if (I.hooks?.isCell(o)) return I.hooks.cellParent(o);
    const p = Object.getPrototypeOf(o);
    if (typeof o === "function" && I.meta.has(o)) return global.Function.prototype;
    if (p === null) return null;
    return protos.get(p) ?? (I.order.has(p) || (I.deep && p === global) ? p : null);
  };
  const defineProperty = (o, k, d) => {
    if (o instanceof Sym) {
      if (d instanceof Sym || !isPlain(d)) throw new PeError("unknown property descriptor");
      if (d.get || d.set) { for (const x of ["get", "set"]) if (d[x]) I.hooks.effect({ t: x === "get" ? "defGet" : "defSet", obj: o, key: value(k), fn: value(d[x]) }); return o; }
      if (d.writable && d.enumerable && d.configurable) I.hooks.effect({ t: "setProp", obj: o, key: value(k), val: value(d.value) });
      else emit(["Object", "defineProperty"], [o, k, d]);
      return o;
    }
    // how a runtime declares the variables of a script
    if (o === global && I.deep && I.lifting && typeof k === "string" && isPlain(d) && !d.get && !d.set && I.hooks.declare(k)) {
      if (d.value !== undefined) I.set(o, k, d.value);
      return o;
    }
    if (!own(o)) return o;
    if (I.hooks?.isCell(o) || k instanceof Sym) { I.set(o, k, d.value); return o; }
    if (["constructor", "__proto__"].includes(k)) return o;
    // `let` before its declaration was run: nobody may look at the variable yet
    if ((d.get || d.set) && I.deep && I.lifting && I.hooks.pending(o, k)) return o;
    I.hooks?.write(o, k);
    const plain = {};
    for (const x of ["value", "get", "set", "writable", "enumerable", "configurable"]) if (x in d) plain[x] = d[x];
    if (typeof o === "function" && (k === "name" || k === "length")) plain.writable = true;
    if (I.deep) plain.configurable = true; // steps are made again from the start
    try { Object.defineProperty(o, k, plain); } catch (e) { throw new GuestThrow(e); }
    return o;
  };
  const keys = (n) => lazy((o) => {
    if (o instanceof Sym) return emit(["Object", n], [o]);
    if (o === global) return alloc([]);
    if (!isObj(o)) throw new GuestThrow(new TypeError("not an object"));
    return alloc(Object[n](o));
  });
  const objectStatics = {
    create: lazy((p) => {
      if (p instanceof Sym) return emit(["Object", "create"], [p]);
      const known = p === null || own(p) || I.hooks?.isCell(p) ? p : null;
      return I.alloc(Object.create(known), "create");
    }),
    getPrototypeOf: lazy((o) => (o instanceof Sym ? emit(["Object", "getPrototypeOf"], [o]) : isObj(o) ? proto(o) : null)),
    setPrototypeOf: lazy((o, p) => { if (isPlain(o) && p === null) Object.setPrototypeOf(o, null); else if (I.deep) I.set(o, "__proto__", p); return o; }),
    defineProperty: lazy(defineProperty),
    defineProperties: lazy((o, ds) => { for (const [k, d] of Object.entries(ds)) defineProperty(o, k, d); return o; }),
    getOwnPropertyDescriptor: lazy((o, k) => {
      if (o instanceof Sym || k instanceof Sym) return emit(["Object", "getOwnPropertyDescriptor"], [o, k]);
      if (!own(o) && o !== global) return k === "prototype" || !isObj(o) || !(k in o) ? undefined : alloc({ value: o[k], writable: false, enumerable: false, configurable: false });
      const d = Object.getOwnPropertyDescriptor(o, k);
      return d && alloc({ ...d });
    }),
    freeze: lazy((o) => o), seal: lazy((o) => o), preventExtensions: lazy((o) => o),
    isFrozen: lazy(() => false),
    keys: keys("keys"), values: keys("values"), entries: keys("entries"), getOwnPropertyNames: keys("getOwnPropertyNames"),
    getOwnPropertySymbols: lazy(() => alloc([])),
    assign: lazy((o, ...from) => {
      if (o instanceof Sym || from.some((f) => f instanceof Sym)) return emit(["Object", "assign"], [o, ...from]);
      for (const f of from) if (f) for (const [k, v] of Object.entries(f)) I.set(o, k, v);
      return o;
    }),
    is: Object.is,
    fromEntries: (x) => alloc(Object.fromEntries(x)),
  };
  ctor("Object", (x) => (x === undefined || x === null ? I.alloc({}) : x), objectStatics, undefined, Object);
  special.add(global.Object);
  ctor("Array", (...a) => {
    if (a.length === 1 && a[0] instanceof Sym) return emitNew("Array", a);
    return I.alloc(a.length === 1 && typeof a[0] === "number" ? new Array(a[0]) : a);
  }, {
    isArray: lazy((a) => (a instanceof Sym ? (a.k === "arr" ? true : emit(["Array", "isArray"], [a])) : Array.isArray(a))),
    from: lazy((a, f) => {
      if (a instanceof Sym) return emit(["Array", "from"], f ? [a, f] : [a]);
      if (Array.isArray(a) && I.hooks?.isCell(a)) throw new PeError("a scope is copied");
      const list = Array.from(a);
      return I.alloc(f ? list.map((x, i) => run(f, undefined, [x, i])) : list);
    }),
    of: lazy((...a) => I.alloc(a)),
  }, undefined, Array);
  special.add(global.Array);
  const emitNew = (n, args) => I.hooks.emit("new", { fn: glob(n), args: args.map((a) => I.argument(a)) });
  ctor("Function", () => { throw new PeError("the runtime compiles code"); }, {}, undefined, Function);
  define("Reflect", Object.create(null), {
    apply: lazy((f, t, a) => I.callMethod(f, "apply", [t, a])),
    construct: lazy((f, a) => {
      if (a instanceof Sym) return I.construct(f, [sym("spread", { a })]);
      return I.construct(f, Array.from(a));
    }),
    get: lazy((o, k) => I.get(o, k)),
    set: lazy((o, k, v) => { I.set(o, k, v); return true; }),
    has: lazy((o, k) => I.binary("in", k, o)),
    deleteProperty: lazy((o, k) => { if (o instanceof Sym) return I.hooks.emit("delete", { obj: o, key: value(k) }); if (isPlain(o)) delete o[k]; return true; }),
    getPrototypeOf: objectStatics.getPrototypeOf,
    setPrototypeOf: lazy(() => true),
    defineProperty: lazy((o, k, d) => { defineProperty(o, k, d); return true; }),
    getOwnPropertyDescriptor: objectStatics.getOwnPropertyDescriptor,
    ownKeys: lazy((o) => (o instanceof Sym ? emit(["Reflect", "ownKeys"], [o]) : alloc(Reflect.ownKeys(o)))),
  });

  // ------------------------------------------------------------- constructors
  const convert = (n, f) => lazy((x, ...rest) => (x instanceof Sym && n === "String" && I.deep ? sym("bin", { op: "+", a: "", b: x }) : x instanceof Sym ? I.hooks.emit("call", { fn: glob(n), thisv: null, args: [x, ...rest.map(value)] }) : f(x, ...rest)));
  const text = (x) => (typeof x === "function" ? sourceOf(x) : String(x));
  // some runtimes derive their keys from their own text
  function sourceOf(f) {
    const node = I.source !== null && I.meta.get(f)?.node;
    return node && node.end ? I.source.slice(node.start, node.end) : "function () { [native code] }";
  }
  const wrapper = (n, f, props, C) => { const g = ctor(n, (x) => f(x), props, convert(n, f), C); special.add(g); return g; };
  wrapper("String", (...a) => (a.length && a[0] !== undefined ? text(a[0]) : a.length ? "undefined" : ""), { fromCharCode: String.fromCharCode, fromCodePoint: String.fromCodePoint, raw: String.raw }, String);
  wrapper("Number", Number, pass(Number, ["MAX_SAFE_INTEGER", "MIN_SAFE_INTEGER", "MAX_VALUE", "MIN_VALUE", "EPSILON", "isInteger", "isNaN", "isFinite", "isSafeInteger", "parseInt", "parseFloat"]), Number);
  wrapper("Boolean", Boolean, {}, Boolean);
  wrapper("BigInt", BigInt, {}, BigInt);
  for (const n of ERRORS) {
    const C = globalThis[n];
    // made by the runtime itself, even if a program value is quoted in the text
    ctor(n, lazy((m) => { const e = new C(m instanceof Sym ? "?" : m); I.reports.add(e); return e; }), {}, undefined, C);
    special.add(global[n]);
  }
  for (const n of TYPED) {
    const C = globalThis[n];
    ctor(n, (...a) => { if (a.some((x) => x instanceof Sym)) return emitNew(n, a); return alloc(new C(...a)); }, { from: (a, f) => alloc(C.from(a, f)), BYTES_PER_ELEMENT: C.BYTES_PER_ELEMENT }, undefined, C);
  }
  for (const n of ["Map", "Set", "WeakMap", "WeakSet", "ArrayBuffer", "DataView", "TextDecoder", "TextEncoder"]) {
    const C = globalThis[n];
    ctor(n, (...a) => alloc(new C(...a)), {}, undefined, C);
  }
  ctor("RegExp", (s, f) => (s instanceof Sym || f instanceof Sym ? emitNew("RegExp", f === undefined ? [s] : [s, f]) : new RegExp(s, f)), {}, undefined, RegExp);
  ctor("Date", (...a) => (I.lifting ? emitNew("Date", a) : new Date(0)), { now: effectful(["Date", "now"], 0) }, () => "", Date);
  // storage behind a transparent wrapper: the wrapper only re-codes what is kept in it
  ctor("Proxy", (target) => { if (Array.isArray(target) && target.length === 0) return target; throw new PeError("unknown use of Proxy"); }, {});
  ctor("Promise", () => { throw new PeError("the runtime builds a promise"); }, {}, undefined, Promise);
  const symbols = Object.fromEntries(["iterator", "asyncIterator", "hasInstance", "toPrimitive", "toStringTag", "species"].map((k) => [k, Symbol[k]]));
  define("Symbol", lazy((d) => Symbol(d instanceof Sym ? "" : d)), { ...symbols, for: Symbol.for });
  for (const [k, s] of Object.entries(symbols)) names.set(s, member(glob("Symbol"), k));

  // ---------------------------------------------------------------- functions
  const plainFn = (n, f) => define(n, f);
  plainFn("parseInt", (...a) => parseInt(...a));
  plainFn("parseFloat", (...a) => parseFloat(...a));
  plainFn("isNaN", (a) => isNaN(a));
  plainFn("isFinite", (a) => isFinite(a));
  plainFn("atob", (s) => atobPure(s));
  for (const n of ["encodeURIComponent", "decodeURIComponent", "escape", "unescape", "encodeURI", "decodeURI"]) { const f = globalThis[n]; plainFn(n, (s) => f(s)); }
  for (const n of ["setTimeout", "setInterval", "setImmediate", "clearTimeout", "clearInterval", "queueMicrotask"]) plainFn(n, () => 0);
  define("console", Object.create(null), Object.fromEntries(["log", "warn", "error", "info", "debug", "clear", "table", "trace"].map((k) => [k, () => undefined])));
  define("performance", Object.create(null), { now: effectful(["performance", "now"], 0) });
  define("Buffer", () => { throw new PeError("Buffer"); }, {
    from: (a, enc) => alloc(typeof a === "string" ? Uint8Array.from(enc === "base64" ? atobPure(a) : a, (c) => c.charCodeAt(0)) : Uint8Array.from(a)),
  });
  global.Infinity = Infinity;
  global.NaN = NaN;
  global.undefined = undefined;
  names.set(global, glob("globalThis"));
  global.globalThis = global;
  // what this program expects of the machine it runs on, found out by trying
  for (const n of I.machine) global[n] = /^(window|self|global|frames)$/.test(n) ? global : n.startsWith("__") ? "/" : n === "require" ? plainFn(n, () => { throw new PeError("the runtime loads a module"); }) : n === "process" ? { env: {}, argv: [], versions: { node: "20.0.0" } } : {};

  // the methods every function has
  const F = Function.prototype;
  special.add(F.call); special.add(F.apply); special.add(F.bind);

  const bind = (f, t, args) => {
    const g = (...more) => I.call(f, t, [...args, ...more]);
    special.add(g);
    return g;
  };

  return {
    global, special,
    has: (n) => n in global,
    nameOf: (v) => (isObj(v) || typeof v === "symbol" ? names.get(v) : undefined),
    constructorOf(o) {
      if (o instanceof RegExp) return global.RegExp;
      if (Array.isArray(o)) return global.Array;
      if (typeof o === "string") return global.String;
      if (typeof o === "number") return global.Number;
      if (typeof o === "boolean") return global.Boolean;
      if (typeof o === "function") return global.Function;
      return global.Object;
    },
    functionProperty(f, k) {
      if (k === "length" && names.has(f)) {
        const original = arity(names.get(f));
        if (original !== undefined) return original;
      }
      const d = Object.getOwnPropertyDescriptor(f, k);
      if (d) return d.value;
      return k === "call" || k === "apply" || k === "bind" || k === "toString" ? F[k] : undefined;
    },
    instanceOf(a, b) {
      if (typeof b !== "function") throw new GuestThrow(new TypeError("not callable"));
      const C = real.get(b);
      if (C === Object) return isObj(a);
      if (C) return a instanceof C;
      return I.meta.has(b) && isObj(b.prototype) ? Object.prototype.isPrototypeOf.call(b.prototype, a) : false;
    },
    constructNative(f, args) {
      const make = construct.get(f);
      if (!make) throw new GuestThrow(new TypeError("not a constructor"));
      try { return make(...args); } catch (e) { throw wrap(e); }
    },
    callNative(f, thisv, args) {
      if (f === F.call) return I.call(thisv, args[0], args.slice(1));
      if (f === F.apply) return I.callMethod(thisv, "apply", args);
      if (f === F.bind) return bind(thisv, args[0], args.slice(1));
      if (f === F.toString) return sourceOf(thisv);
      if (f === Object.prototype.hasOwnProperty) {
        if (I.deep && I.lifting && (thisv instanceof Sym || thisv === global) && I.hooks.marker(args[0])) return false;
        if (thisv === global) return I.lifting || args[0] in global;
        if (I.hooks?.isCell(thisv)) return I.hooks.cellHas(thisv, args[0], false);
      }
      if (Array.isArray(thisv) && STRUCTURAL.has(f.name) && Array.prototype[f.name] === f && !I.hooks?.isCell(thisv)) {
        return I.lifting ? I.callMethod(thisv, f.name, args) : result(f.apply(thisv, args));
      }
      // a copy of the arguments, which nothing changes afterwards
      if (thisv instanceof Sym && thisv.k === "args" && f === Array.prototype.slice && !args[0] && args.length < 2) return thisv;
      const collection = thisv instanceof Map || thisv instanceof WeakMap || thisv instanceof Set || thisv instanceof WeakSet;
      const mine = () => I.deep && I.lifting && thisv instanceof WeakMap && typeof args[0] === "function" && I.meta.has(args[0]) && I.hooks.isProgram(args[0]);
      // a runtime that knows its own functions again may take a short cut into
      // them; for the program that is a call like any other
      if (collection && (args[0] instanceof Sym || (/^(get|has)$/.test(f.name) && mine()))) return f.name === "has" ? false : f.name === "get" ? undefined : thisv;
      if (!special.has(f) && !collection && (thisv instanceof Sym || args.some((a) => a instanceof Sym || (Array.isArray(a) && a.some((x) => x instanceof Sym))))) {
        const known = names.get(f);
        if (!known) throw new PeError("an unnamed builtin is given a program value");
        if (thisv instanceof Sym && known.obj?.key === "prototype") return I.hooks.emit("mcall", { thisv, key: known.key, args: args.map((a) => I.argument(a)) });
        if (known.k === "member") return I.hooks.emit("mcall", { thisv: known.obj, key: known.key, args: args.map((a) => I.argument(a)) });
        return I.hooks.emit("call", { fn: known, thisv: null, args: args.map((a) => I.argument(a)) });
      }
      if (typeof thisv === "function" && !I.meta.has(thisv) && names.has(f) && f.name === "toString") return "function () { [native code] }";
      try { return result(f.apply(thisv, args)); } catch (e) { throw wrap(e); }
    },
  };

  function result(v) { if (Array.isArray(v) && !I.order.has(v)) alloc(v); return v; }
  function wrap(e) {
    return e instanceof TypeError || e instanceof RangeError || e instanceof SyntaxError || e instanceof ReferenceError || e?.name === "InvalidCharacterError" ? new GuestThrow(e) : e;
  }
}
