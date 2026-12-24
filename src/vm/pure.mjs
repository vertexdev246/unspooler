/**
 * Concrete evaluation of side-effect-free VM code (jump decoders, string
 * decoders). Anything that would be observable aborts with `Impure`.
 */
import { Sym } from "./sym.mjs";
import { BINARY, UNARY, atobPure } from "./interp.mjs";

export class Impure extends Error {}

export class Closure {
  constructor(info, ups) {
    this.info = info;
    this.ups = ups;
  }
}

const PURE_GLOBALS = {
  __proto__: null,
  Math: Math,
  String: String,
  atob: atobPure,
  parseInt: parseInt,
  NaN,
  Infinity,
  undefined: undefined,
};
const PURE_METHODS = new Set([
  Math.imul, Math.floor, Math.abs, Math.min, Math.max, Math.pow, Math.round, Math.ceil, Math.trunc,
  String.fromCharCode, String.prototype.charCodeAt, String.prototype.charAt, String.prototype.slice,
  String.prototype.substring, String.prototype.split, Array.prototype.join, Array.prototype.concat,
  Array.prototype.slice, Array.prototype.push, Array.prototype.reverse, atobPure, parseInt,
]);
const BLOCKED = new Set(["constructor", "__proto__", "prototype"]);

/**
 * A value this evaluator cannot know (some ambient global). Injected fake
 * instructions compute with such values without ever using the result, so it
 * only matters if it reaches a decision or the returned value.
 */
const POISON = Object.freeze({ unknown: true });
const tainted = (v) => v === POISON || (Array.isArray(v) && v.includes(POISON));

function known(v, depth = 0) {
  if (v === POISON) throw new Impure("result depends on the environment");
  if (depth < 3 && v && typeof v === "object" && !(v instanceof Closure)) for (const x of Object.values(v)) known(x, depth + 1);
  return v;
}

export class Pure {
  constructor(machine, maxSteps = 2e6) {
    this.machine = machine;
    this.budget = maxSteps;
  }

  member(o, k) {
    if (o === null || o === undefined || (typeof k === "string" && BLOCKED.has(k))) throw new Impure("bad member");
    if (typeof o === "function" && o !== String && o !== Math) throw new Impure("member of function");
    return o[k];
  }

  apply(f, thisv, args) {
    if (f instanceof Closure) return this.call(f, args);
    if (!PURE_METHODS.has(f)) throw new Impure("unknown function");
    return f.apply(thisv, args);
  }

  call(closure, args) {
    const { info, ups } = closure;
    const regs = new Map();
    const n = info.hasRest ? info.paramCount - 1 : Math.min(args.length, info.regCount);
    for (let i = 0; i < n; i++) regs.set(i, args[i]);
    if (info.hasRest) regs.set(n, args.slice(n));
    if (info.paramCount < info.regCount) regs.set(info.paramCount, args.slice());
    const box = (i) => ({ get: () => regs.get(i), set: (v) => regs.set(i, v) });
    const ev = (e) => {
      if (!(e instanceof Sym)) return e;
      switch (e.k) {
        case "reg": return regs.get(e.i);
        case "this": return undefined; // every function loads it on entry
        case "bin": {
          const a = ev(e.a), b = ev(e.b);
          return tainted(a) || tainted(b) ? POISON : BINARY[e.op](a, b);
        }
        case "un": {
          const a = ev(e.a);
          return tainted(a) ? POISON : UNARY[e.op](a);
        }
        case "up": if (!ups[e.i]) throw new Impure("unknown upvalue"); return ups[e.i].get();
        case "glob": return e.name in PURE_GLOBALS ? PURE_GLOBALS[e.name] : POISON;
        case "member": {
          const o = ev(e.obj), k = ev(e.key);
          return o === POISON || k === POISON ? POISON : this.member(o, k);
        }
        case "arr": return e.elems.map(ev);
        case "obj": {
          const o = {};
          let lost = false;
          for (const [k, v] of e.entries) {
            const key = ev(k), value = ev(v);
            if (tainted(key)) lost = true;
            else if (!BLOCKED.has(key)) o[key] = value;
          }
          return lost ? POISON : o;
        }
        case "fn":
          return new Closure(e.info, e.info.captures.map((c) => (c.up !== undefined ? ups[c.up] : box(c.local))));
        case "call": {
          const f = ev(e.fn), thisv = ev(e.thisv);
          const a = e.spread !== undefined ? ev(e.spread) : e.args.map(ev);
          return this.apply(f, thisv, a);
        }
        default: throw new Impure("impure expression " + e.k);
      }
    };
    let pc = info.startPc;
    for (;;) {
      if (--this.budget < 0) throw new Impure("step limit");
      let t = this.machine.step(pc);
      const perform = (effects) => {
      for (const x of effects) {
        if (x.t === "set") regs.set(x.dst, ev(x.val));
        else if (x.t === "setProp") {
          const o = ev(x.obj), k = ev(x.key);
          if (o === null || typeof o !== "object" || BLOCKED.has(k)) throw new Impure("property write");
          o[k] = ev(x.val);
        } else if (x.t === "setUp" && ups[x.i]) ups[x.i].set(ev(x.val));
        else throw new Impure("effect " + x.t);
      }
      };
      while (t.cond !== undefined) {
        if (t.pre) perform(t.pre);
        t = known(ev(t.cond)) ? t.then : t.else;
      }
      perform(t.effects);
      if ("ret" in t) return known(ev(t.ret));
      if ("thr" in t) throw new Impure("throws");
      pc = typeof t.next === "number" ? t.next : known(ev(t.next));
    }
  }
}
