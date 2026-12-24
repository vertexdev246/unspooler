/**
 * Symbolic values. A `Sym` doubles as the expression IR of the lifter: the
 * partial evaluator produces them when a runtime handler touches a guest value.
 *
 * kinds: reg{i} glob{name} up{i} hdr{i} bin{op,a,b} un{op,a} member{obj,key}
 *        call{fn,thisv,args|spread} new{fn,args|spread} arr{elems} obj{entries}
 *        fn{info} forin{src} delete{obj,key} exc{} regex{source,flags}
 *        spread{a} await{a} assign{v,val}
 */
export class Sym {
  constructor(k, props) {
    this.k = k;
    if (props) Object.assign(this, props);
  }
}
export const sym = (k, props) => new Sym(k, props);
export const isSym = (v) => v instanceof Sym;
export const reg = (i) => new Sym("reg", { i });

/** structural equality of two expressions / constants */
export function same(a, b) {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || !a || !b) return false;
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((x, i) => same(x, b[i]));
  // variables and functions are themselves, however much they look alike
  if (!(a instanceof Sym) || !(b instanceof Sym)) return false;
  const ka = Object.keys(a);
  if (ka.length !== Object.keys(b).length) return false;
  return ka.every((k) => same(a[k], b[k]));
}

/** children of an expression, in JS evaluation order */
export function children(e) {
  switch (e.k) {
    case "bin": case "logic": return [e.a, e.b];
    case "sel": return [e.c, e.a, e.b];
    case "un": case "spread": case "await": return [e.a];
    case "assign": return [e.val];
    case "member": case "delete": return [e.obj, e.key];
    case "call": return e.spread !== undefined ? [e.thisv, e.fn, e.spread] : [e.thisv, e.fn, ...e.args];
    case "mcall": return e.spread !== undefined ? [e.thisv, e.key, e.spread] : [e.thisv, e.key, ...e.args];
    case "new": return e.spread !== undefined ? [e.fn, e.spread] : [e.fn, ...e.args];
    case "arr": return e.elems;
    case "obj": return e.entries.flat();
    case "forin": return [e.src];
    default: return [];
  }
}

/** rebuild an expression, mapping each direct child */
export function mapChildren(e, f) {
  switch (e.k) {
    case "bin": return sym("bin", { op: e.op, a: f(e.a), b: f(e.b) });
    case "logic": return sym("logic", { op: e.op, a: f(e.a), b: f(e.b) });
    case "sel": return sym("sel", { c: f(e.c), a: f(e.a), b: f(e.b) });
    case "un": return sym("un", { op: e.op, a: f(e.a) });
    case "spread": case "await": return sym(e.k, { a: f(e.a) });
    case "assign": return sym("assign", { v: e.v, val: f(e.val) });
    case "member": return sym("member", { obj: f(e.obj), key: f(e.key) });
    case "delete": return sym("delete", { obj: f(e.obj), key: f(e.key) });
    case "call": case "mcall": {
      const thisv = f(e.thisv);
      const head = e.k === "call" ? { fn: f(e.fn) } : { key: f(e.key) };
      return sym(e.k, e.spread !== undefined
        ? { thisv, ...head, spread: f(e.spread) }
        : { thisv, ...head, args: e.args.map(f) });
    }
    case "new": {
      const fn = f(e.fn);
      return sym("new", e.spread !== undefined ? { fn, spread: f(e.spread) } : { fn, args: e.args.map(f) });
    }
    case "arr": return sym("arr", { elems: e.elems.map(f) });
    case "obj": return sym("obj", { entries: e.entries.map(([k, v]) => [f(k), f(v)]) });
    case "forin": return sym("forin", { src: f(e.src), ...(e.list && { list: true }) });
    default: return e;
  }
}

/** visit every node of an expression (pre-order) */
export function walk(e, visit) {
  if (!(e instanceof Sym)) return;
  visit(e);
  for (const c of children(e)) walk(c, visit);
}
