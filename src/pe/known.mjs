/**
 * Conditions that always come out the same: every function is followed along
 * the paths it can take, with the values its variables are known to have.
 * Opaque predicates disappear this way, and the code behind them with them.
 */
import { Sym, sym, walk, mapChildren } from "../vm/sym.mjs";
import * as opt from "../vm/opt.mjs";

const FIELDS = ["obj", "key", "val", "fn"];
const STEPS = 200_000;

// besides constants, `{ c }`, what is known of a value is that it is ...
const TEXT = { text: true }; // some string that is not empty
const OBJECT = { object: true };
const ANY = null;

const constant = (v) => (v !== null && (typeof v === "object" || typeof v === "function") ? ANY : { c: v });
const equal = (a, b) => a === b || (!!a && !!b && "c" in a && "c" in b && Object.is(a.c, b.c));

const BINARY = {
  "+": (a, b) => a + b, "-": (a, b) => a - b, "*": (a, b) => a * b, "/": (a, b) => a / b, "%": (a, b) => a % b, "**": (a, b) => a ** b,
  "&": (a, b) => a & b, "|": (a, b) => a | b, "^": (a, b) => a ^ b, "<<": (a, b) => a << b, ">>": (a, b) => a >> b, ">>>": (a, b) => a >>> b,
  "<": (a, b) => a < b, ">": (a, b) => a > b, "<=": (a, b) => a <= b, ">=": (a, b) => a >= b,
  "===": (a, b) => a === b, "!==": (a, b) => a !== b, "==": (a, b) => a == b, "!=": (a, b) => a != b,
};
const UNARY = { "!": (a) => !a, "~": (a) => ~a, "-": (a) => -a, "+": (a) => +a, typeof: (a) => typeof a, void: () => undefined };

const truth = (v) => (!v ? null : "c" in v ? !!v.c : true);

/** what is known of `e`, given what is known of the variables */
function look(e, vars) {
  if (!(e instanceof Sym)) return constant(e);
  switch (e.k) {
    case "var": return vars.get(e.v) ?? ANY;
    // outside of strict mode `this` is an object, whatever a function is called on
    case "arr": case "obj": case "closure": case "regex": case "this": return OBJECT;
    case "glob": return e.name === "globalThis" ? OBJECT : ANY;
    case "un": {
      const a = look(e.a, vars);
      if (e.op === "!") { const yes = truth(a); return yes === null ? ANY : { c: !yes }; }
      if (e.op === "typeof" && !(a && "c" in a)) return TEXT;
      if (!a || !("c" in a) || !UNARY[e.op]) return ANY;
      try { return constant(UNARY[e.op](a.c)); } catch { return ANY; }
    }
    case "bin": {
      const a = look(e.a, vars), b = look(e.b, vars);
      if (!a || !b || !BINARY[e.op]) return ANY;
      if ("c" in a && "c" in b) { try { return constant(BINARY[e.op](a.c, b.c)); } catch { return ANY; } }
      // a text or an object never is null or undefined
      const other = "c" in a ? a : "c" in b ? b : null;
      if (other && (other.c === null || other.c === undefined) && /^[!=]==?$/.test(e.op)) return { c: e.op[0] === "!" };
      return ANY;
    }
    case "logic": {
      const a = look(e.a, vars), yes = truth(a);
      if (e.op === "??" || yes === null) return ANY;
      return yes === (e.op === "&&") ? look(e.b, vars) : a;
    }
    case "sel": {
      const yes = truth(look(e.c, vars));
      if (yes !== null) return look(yes ? e.a : e.b, vars);
      const a = look(e.a, vars), b = look(e.b, vars);
      return equal(a, b) ? a : ANY;
    }
    default: return ANY;
  }
}

const QUIET = new Set(["var", "this", "glob", "closure", "arr", "obj", "regex", "bin", "un", "logic", "sel", "exc"]);
const quiet = (e) => { let ok = true; walk(e, (n) => { if (!QUIET.has(n.k)) ok = false; }); return ok; };

function follow(fn) {
  const { blocks, entry } = fn.cfg;
  const own = new Set(), assigned = new Set();
  const note = (e) => walk(e, (n) => { if (n.k === "assign") assigned.add(n.v); });
  for (const b of blocks.values()) {
    for (const s of b.stmts) { if (s.t === "set") own.add(s.dst); for (const k of FIELDS) note(s[k]); }
    for (const k of ["val", "c"]) note(b.term[k]);
    if (b.term.dst) assigned.add(b.term.dst);
  }
  const known = (v) => own.has(v) && v.fn === fn && !v.captured && !v.isArguments && v.param < 0 && !assigned.has(v);
  const at = new Map([[entry, new Map([...own].filter(known).map((v) => [v, { c: undefined }]))]]);
  const work = [entry];
  const handlers = new Map(); // region -> where its errors go
  for (const b of blocks.values()) if (b.term.t === "try") {
    const f = openedBy(b, blocks);
    if (f) handlers.set(f.id, [...(handlers.get(f.id) ?? []), b.term.handler]);
  }
  const reach = (id, vars) => {
    const old = at.get(id);
    if (!old) { at.set(id, new Map(vars)); work.push(id); return; }
    let changed = false;
    for (const [v, k] of old) if (k !== ANY && !equal(k, vars.get(v) ?? ANY)) { old.set(v, ANY); changed = true; }
    if (changed) work.push(id);
  };
  for (let n = 0; work.length; n++) {
    if (n > STEPS) return null;
    const b = blocks.get(work.pop());
    const vars = new Map(at.get(b.id));
    const caught = b.stack.flatMap((f) => handlers.get(f.id) ?? []);
    for (const id of caught) reach(id, vars);
    for (const s of b.stmts) {
      if (s.t !== "set" || !known(s.dst)) continue;
      vars.set(s.dst, look(s.val, vars));
      for (const id of caught) reach(id, vars);
    }
    const { term } = b;
    const yes = term.t === "if" ? truth(look(term.c, vars)) : null;
    if (yes !== null) reach(yes ? term.yes : term.no, vars);
    else for (const id of opt.successors(term)) reach(id, vars);
  }
  return { at, known };
}

const isText = (e) => typeof e === "string" || (e instanceof Sym && ((e.k === "bin" && e.op === "+" && (isText(e.a) || isText(e.b))) || (e.k === "un" && e.op === "typeof")));

/** `f(...[a, b])` is `f(a, b)`, and a text stays the same with "" in front of it */
function plainer(e) {
  const made = (x) => ({ changed: x });
  if (e.args?.some((a) => a instanceof Sym && a.k === "spread" && a.a?.k === "arr")) {
    return made(sym(e.k, { ...e, args: e.args.flatMap((a) => (a instanceof Sym && a.k === "spread" && a.a?.k === "arr" ? a.a.elems : [a])) }));
  }
  if (e.k !== "bin" || e.op !== "+") return e;
  if (e.a === "" && isText(e.b)) return made(e.b);
  if (isText(e.a) && e.b instanceof Sym && e.b.k === "bin" && e.b.op === "+" && e.b.a === "") return made(sym("bin", { op: "+", a: e.a, b: e.b.b }));
  if (e.a instanceof Sym && e.a.k === "bin" && e.a.op === "+" && e.a.a === "" && isText(e.b)) return made(sym("bin", { op: "+", a: e.a.b, b: e.b }));
  return e;
}

/** looking at the clock without using the answer is a leftover of a check */
const isClock = (e) => e instanceof Sym && e.k === "mcall" && e.key === "now" && e.args?.length === 0 && e.thisv instanceof Sym && e.thisv.k === "glob" && /^(Date|performance)$/.test(e.thisv.name);

/** @returns whether anything was decided */
export function decideKnown(fns) {
  let changed = false;
  for (const fn of fns) {
    const seen = follow(fn);
    if (!seen) continue;
    for (const [id, start] of seen.at) {
      const b = fn.cfg.blocks.get(id);
      const size = b.stmts.length;
      b.stmts = b.stmts.filter((s) => !(s.t === "expr" && isClock(s.val)));
      if (b.stmts.length < size) changed = true;
      const vars = new Map(start);
      const go = (e) => {
        if (!(e instanceof Sym) || e.k === "var") return e;
        if (e.k === "bin" || e.k === "un" || e.k === "sel" || e.k === "logic") {
          const k = look(e, vars);
          // there is no way to write these but as a calculation
          const plain = k && "c" in k && !(typeof k.c === "number" && (!Number.isFinite(k.c) || k.c < 0 || Object.is(k.c, -0)));
          if (plain && quiet(e)) { changed = true; return k.c; }
        }
        const x = plainer(mapChildren(e, go));
        if (x.changed) { changed = true; return x.changed; }
        return x;
      };
      for (const s of b.stmts) {
        for (const k of FIELDS) if (s[k] !== undefined) s[k] = go(s[k]);
        if (s.t === "set" && seen.known(s.dst)) vars.set(s.dst, look(s.val, vars));
      }
      const { term } = b;
      for (const k of ["val", "c"]) if (term[k] !== undefined) {
        if (k === "c" && term.t === "if") {
          const yes = truth(look(term.c, vars));
          if (yes !== null && quiet(term.c)) { b.term = { t: "goto", to: yes ? term.yes : term.no }; changed = true; break; }
        }
        term[k] = go(term[k]);
      }
    }
    opt.simplifyCfg(fn.cfg);
  }
  return changed;
}

/** the region that is entered by a block that ends in `try` */
const openedBy = (b, blocks) => blocks.get(b.term.body).stack.find((f) => !b.stack.some((g) => g.id === f.id));

const SAFE = new Set(["var", "this", "closure", "arr", "obj", "regex", "exc", "sel", "logic"]);
const cannotThrow = (e) => {
  if (!(e instanceof Sym)) return true;
  if (e.k === "un" ? !/^(!|typeof|void)$/.test(e.op) : e.k === "bin" ? !/^[!=]==$/.test(e.op) : !SAFE.has(e.k)) return false;
  let ok = true;
  if (e.k !== "closure") mapChildren(e, (c) => { ok &&= cannotThrow(c); return c; });
  return ok;
};

/** a `try` around code that never throws, or whose errors are all caught further in, is not needed */
export function dropRegions(fns) {
  let changed = false;
  for (const fn of fns) {
    const { blocks } = fn.cfg;
    const frames = new Set(), needed = new Set();
    for (const b of blocks.values()) {
      for (const f of b.stack) frames.add(f.id);
      const top = b.stack.at(-1);
      if (!top) continue;
      const { term } = b;
      const calm = b.stmts.every((s) => s.t === "set" && cannotThrow(s.val)) && ["goto", "if", "ret", "try"].includes(term.t) && cannotThrow(term.c) && cannotThrow(term.val);
      if (!calm) needed.add(top.id);
    }
    const idle = [...blocks.values()].some((b) => b.term.t === "try" && !openedBy(b, blocks));
    if (needed.size === frames.size && !idle) continue;
    changed = true;
    for (const b of blocks.values()) if (b.term.t === "try") {
      const opened = openedBy(b, blocks);
      if (!opened || !needed.has(opened.id)) b.term = { t: "goto", to: b.term.body };
    }
    for (const b of blocks.values()) b.stack = b.stack.filter((f) => needed.has(f.id));
    opt.simplifyCfg(fn.cfg);
  }
  return changed;
}
