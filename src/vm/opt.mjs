/**
 * Data-flow cleanup on recovered CFGs: registers are split into variables,
 * dead code (fake effects, dispatcher leftovers) is dropped, decode-once
 * constants are folded and single-use temporaries are folded back into
 * expressions without ever reordering observable operations.
 */
import { Sym, sym, mapChildren, children, walk, same } from "./sym.mjs";
import { Pure, Closure, Impure } from "./pure.mjs";

export const successors = (t) => {
  switch (t.t) {
    case "goto": return [t.to];
    case "if": return [t.yes, t.no];
    case "forNext": return [t.body, t.exit];
    case "try": return [t.body, t.handler];
    default: return [];
  }
};

const retarget = (t, f) => {
  switch (t.t) {
    case "goto": t.to = f(t.to); break;
    case "if": t.yes = f(t.yes); t.no = f(t.no); break;
    case "forNext": t.body = f(t.body); t.exit = f(t.exit); break;
    case "try": t.body = f(t.body); t.handler = f(t.handler); break;
  }
};

const stackKey = (b) => b.stack.map((f) => f.id).join(",");

export function predecessors(cfg) {
  const preds = new Map();
  for (const id of cfg.blocks.keys()) preds.set(id, []);
  for (const [id, b] of cfg.blocks) for (const s of successors(b.term)) preds.get(s).push(id);
  return preds;
}

/** thread empty blocks, drop unreachable ones, merge straight-line chains */
export function simplifyCfg(cfg) {
  const { blocks } = cfg;
  const resolved = new Map();
  const thread = (id) => {
    let cur = id;
    const seen = new Set();
    for (;;) {
      const hit = resolved.get(cur);
      if (hit !== undefined) { cur = hit; break; }
      const b = blocks.get(cur);
      if (b.stmts.length || b.term.t !== "goto" || seen.has(cur)) break;
      seen.add(cur);
      cur = b.term.to;
    }
    for (const s of seen) resolved.set(s, cur);
    return cur;
  };
  for (const b of blocks.values()) {
    retarget(b.term, thread);
    if (b.term.t === "if" && b.term.yes === b.term.no) b.term = { t: "goto", to: b.term.yes };
  }
  cfg.entry = thread(cfg.entry);
  // regions name their handler by block: keep that pointing at a live one
  for (const b of blocks.values()) for (const f of b.stack) f.catch = thread(f.catch);

  const seen = new Set([cfg.entry]);
  const work = [cfg.entry];
  while (work.length) {
    for (const s of successors(blocks.get(work.pop()).term)) {
      if (!seen.has(s)) { seen.add(s); work.push(s); }
    }
  }
  for (const id of [...blocks.keys()]) if (!seen.has(id)) blocks.delete(id);

  const preds = predecessors(cfg);
  for (const id of [...blocks.keys()]) {
    const b = blocks.get(id);
    if (!b) continue;
    while (b.term.t === "goto") {
      const nid = b.term.to;
      const next = blocks.get(nid);
      if (nid === id || nid === cfg.entry || preds.get(nid).length !== 1 || stackKey(next) !== stackKey(b)) break;
      for (const s of next.stmts) b.stmts.push(s);
      b.term = next.term;
      for (const s of successors(next.term)) {
        const p = preds.get(s);
        p[p.indexOf(nid)] = id;
      }
      blocks.delete(nid);
    }
  }
}

const STMT_FIELDS = ["obj", "key", "val", "fn"];
const TERM_FIELDS = { if: ["c"], ret: ["val"], thr: ["val"], forNext: ["iter"] };

/** apply `f` to every expression slot of a block */
function mapBlock(b, f) {
  for (const s of b.stmts) for (const k of STMT_FIELDS) if (s[k] !== undefined) s[k] = f(s[k]);
  for (const k of TERM_FIELDS[b.term.t] ?? []) b.term[k] = f(b.term[k]);
}

const varsIn = (e, out = []) => {
  if (!(e instanceof Sym)) return out;
  if (e.k === "var") out.push(e.v);
  else if (e.k === "closure") out.push(...e.fn.captured);
  else {
    if (e.k === "assign") out.push(e.v);
    for (const c of children(e)) varsIn(c, out);
  }
  return out;
};

export class Var {
  constructor(fn) {
    this.fn = fn;
    this.captured = false;
    this.param = -1;
    this.name = null;
  }
}

/**
 * Turn register reads/writes of one function into variables: defs and uses that
 * reach each other share a variable, captured registers stay a single one.
 * `made(variable, register)` is told about each of them.
 */
export function buildVariables(fn, made = null) {
  const { cfg } = fn;
  const captured = new Set();
  const scan = (e) => walk(e, (n) => {
    if (n.k === "fn") for (const c of n.info.captures) if (c.local !== undefined) captured.add(c.local);
  });
  for (const b of cfg.blocks.values()) for (const s of b.stmts) if (s.val !== undefined) scan(s.val);

  const defs = []; // {reg}
  const parent = [];
  const find = (i) => { while (parent[i] !== i) i = parent[i] = parent[parent[i]]; return i; };
  const union = (a, b) => { a = find(a); b = find(b); if (a !== b) parent[b] = a; };
  const newDef = (r) => { parent.push(defs.length); defs.push(r); return defs.length - 1; };
  const byReg = new Map();
  const addByReg = (r, d) => { if (!byReg.has(r)) byReg.set(r, []); byReg.get(r).push(d); };

  // values a register holds on entry: parameters, `arguments`, or undefined
  const entryDefs = new Map();
  const entryDef = (r) => {
    let d = entryDefs.get(r);
    if (d === undefined) { d = newDef(r); entryDefs.set(r, d); }
    return d;
  };

  const defOf = new Map(); // statement / terminator -> def index
  for (const b of cfg.blocks.values()) {
    for (const s of b.stmts) if (s.t === "set") { const d = newDef(s.dst); defOf.set(s, d); addByReg(s.dst, d); }
    if (b.term.t === "forNext") { const d = newDef(b.term.dst); defOf.set(b.term, d); addByReg(b.term.dst, d); }
  }

  // per-register reaching definitions, only for registers that are read
  const used = new Map(); // reg -> Set of blocks with an upward-exposed use
  const note = (r, id) => { if (!used.has(r)) used.set(r, new Set()); used.get(r).add(id); };
  for (const [id, b] of cfg.blocks) {
    const killed = new Set();
    const read = (e) => walk(e, (n) => {
      if (n.k === "reg" && !killed.has(n.i)) note(n.i, id);
      if (n.k === "fn") for (const c of n.info.captures) if (c.local !== undefined && !killed.has(c.local)) note(c.local, id);
    });
    for (const s of b.stmts) {
      for (const k of STMT_FIELDS) if (s[k] !== undefined) read(s[k]);
      if (s.t === "set") killed.add(s.dst);
    }
    for (const k of TERM_FIELDS[b.term.t] ?? []) read(b.term[k]);
  }

  const succ = new Map(), preds = new Map();
  for (const id of cfg.blocks.keys()) preds.set(id, []);
  for (const [id, b] of cfg.blocks) {
    const normal = successors(b.term);
    succ.set(id, normal);
    for (const s of normal) preds.get(s).push([id, false]);
    // any block inside a protected region may jump to its handlers
    for (const f of b.stack) if (cfg.blocks.has(f.catch)) preds.get(f.catch).push([id, true]);
  }
  const lastDef = new Map(), allDefs = new Map();
  for (const [id, b] of cfg.blocks) {
    const last = new Map(), all = new Map();
    const put = (r, d) => { last.set(r, d); if (!all.has(r)) all.set(r, []); all.get(r).push(d); };
    for (const s of b.stmts) if (s.t === "set") put(s.dst, defOf.get(s));
    lastDef.set(id, last);
    allDefs.set(id, all);
  }

  // IN sets are computed on demand per (block, register) and merged by union-find
  const reachIn = new Map();
  const reaching = (id, r) => {
    const key = id + ":" + r;
    let rep = reachIn.get(key);
    if (rep !== undefined) return rep;
    const visited = new Set();
    const found = [];
    const work = [id];
    visited.add(id);
    while (work.length) {
      const cur = work.pop();
      if (cur === cfg.entry) found.push(entryDef(r));
      for (const [p, exceptional] of preds.get(cur)) {
        const pred = cfg.blocks.get(p);
        const term = pred.term.t === "forNext" && pred.term.dst === r && cur === pred.term.body ? defOf.get(pred.term) : undefined;
        if (term !== undefined) { found.push(term); continue; }
        if (exceptional) {
          for (const d of allDefs.get(p).get(r) ?? []) found.push(d);
        } else {
          const d = lastDef.get(p).get(r);
          if (d !== undefined) { found.push(d); continue; }
        }
        if (!visited.has(p)) { visited.add(p); work.push(p); }
      }
    }
    if (!found.length) found.push(entryDef(r));
    for (let i = 1; i < found.length; i++) union(found[0], found[i]);
    reachIn.set(key, found[0]);
    return found[0];
  };

  const uses = []; // [node-holder setter]
  for (const [id, b] of cfg.blocks) {
    const current = new Map();
    const at = (r) => current.get(r) ?? reaching(id, r);
    const rewrite = (e) => {
      if (!(e instanceof Sym)) return e;
      if (e.k === "reg") return sym("reg", { i: e.i, d: at(e.i) });
      if (e.k === "fn") {
        return sym("fn", {
          info: e.info,
          capturedDefs: e.info.captures.map((c) => (c.local !== undefined ? { reg: c.local, d: at(c.local) } : { up: c.up })),
        });
      }
      return mapChildren(e, rewrite);
    };
    for (const s of b.stmts) {
      for (const k of STMT_FIELDS) if (s[k] !== undefined) s[k] = rewrite(s[k]);
      if (s.t === "set") current.set(s.dst, defOf.get(s));
    }
    for (const k of TERM_FIELDS[b.term.t] ?? []) b.term[k] = rewrite(b.term[k]);
  }

  for (const r of captured) {
    const list = byReg.get(r) ?? [];
    const e = entryDef(r);
    for (const d of list) union(e, d);
  }

  const vars = new Map();
  const variable = (d) => {
    const root = find(d);
    let v = vars.get(root);
    if (!v) {
      v = new Var(fn);
      v.captured = captured.has(defs[root]);
      made?.(v, defs[root]);
      vars.set(root, v);
    }
    return v;
  };
  for (const [r, d] of entryDefs) {
    const v = variable(d);
    if (r > fn.info.paramCount) v.entryReached = true;
    if (r < fn.info.paramCount) v.param = r;
    else if (r === fn.info.paramCount) v.isArguments = true;
  }
  fn.params = [];
  for (let i = 0; i < fn.info.paramCount; i++) {
    const v = variable(entryDef(i));
    v.param = i;
    if (captured.has(i)) v.captured = true;
    fn.params.push(v);
  }
  if (captured.has(fn.info.paramCount)) variable(entryDef(fn.info.paramCount)).isArguments = true;

  for (const b of cfg.blocks.values()) {
    for (const s of b.stmts) if (s.t === "set") s.dst = variable(defOf.get(s));
    if (b.term.t === "forNext") b.term.dst = variable(defOf.get(b.term));
    mapBlock(b, function bind(e) {
      if (!(e instanceof Sym)) return e;
      if (e.k === "reg") return sym("var", { v: variable(e.d) });
      if (e.k === "fn") {
        return sym("fn", {
          info: e.info,
          captures: e.capturedDefs.map((c) => (c.up !== undefined ? fn.upvars[c.up] : variable(c.d))),
        });
      }
      return mapChildren(e, bind);
    });
  }
}

const SAFE_GLOBALS = new Set(["Object", "Array", "String", "Number", "Boolean", "Math", "JSON", "Date", "RegExp", "Error", "Function", "parseInt", "parseFloat", "isNaN", "isFinite", "Infinity", "NaN", "undefined"]);

/** evaluating it can neither throw nor be observed */
function removable(e) {
  if (!(e instanceof Sym)) return true;
  switch (e.k) {
    case "var": case "closure": case "this": case "exc": return true;
    case "glob": return SAFE_GLOBALS.has(e.name);
    case "un": return e.op === "typeof" && e.a?.k === "glob" ? true : removable(e.a);
    case "bin": return e.op !== "in" && e.op !== "instanceof" && removable(e.a) && removable(e.b);
    case "logic": case "sel": case "arr": case "obj": case "forin": return children(e).every(removable);
    default: return false;
  }
}

/** depends only on constants and plain locals, so it may move past effects */
function movable(e) {
  if (!(e instanceof Sym)) return true;
  if (e.k === "var") return !e.v.captured || !!e.v.stable; // stable: set once, before anything can read it
  if (e.k === "this") return true;
  if (e.k === "bin" && e.op !== "in" && e.op !== "instanceof") return movable(e.a) && movable(e.b) && primitiveish(e.a) && primitiveish(e.b);
  if (e.k === "un") return e.op === "!" || e.op === "typeof" || e.op === "void" ? movable(e.a) : movable(e.a) && primitiveish(e.a);
  return false;
}
const primitiveish = (e) => !(e instanceof Sym);

/**
 * Drop everything that cannot influence behaviour. Marks from observable
 * statements so that fake registers feeding only each other disappear.
 */
export function removeDead(fns) {
  const live = new Set();
  const defs = new Map();
  const work = [];
  const mark = (e) => {
    for (const v of varsIn(e)) if (!live.has(v)) { live.add(v); work.push(v); }
  };
  for (const fn of fns) {
    for (const b of fn.cfg.blocks.values()) {
      for (const s of b.stmts) {
        if (s.t === "set") {
          if (!defs.has(s.dst)) defs.set(s.dst, []);
          defs.get(s.dst).push(s);
          if (s.dst.keep) mark(sym("var", { v: s.dst }));
          if (!removable(s.val)) mark(s.val);
        } else for (const k of STMT_FIELDS) if (s[k] !== undefined) mark(s[k]);
      }
      for (const k of TERM_FIELDS[b.term.t] ?? []) mark(b.term[k]);
    }
  }
  while (work.length) for (const s of defs.get(work.pop()) ?? []) mark(s.val);
  let changed = false;
  for (const fn of fns) {
    for (const b of fn.cfg.blocks.values()) {
      const out = [];
      for (const s of b.stmts) {
        if (s.t === "set" && !live.has(s.dst)) {
          changed = true;
          if (!removable(s.val)) out.push({ t: "expr", val: s.val });
        } else if (s.t === "expr" && removable(s.val)) changed = true;
        else if (s.t === "set" && s.val?.k === "var" && s.val.v === s.dst) changed = true;
        else out.push(s);
      }
      b.stmts = out;
    }
  }
  return changed;
}

function census(fns) {
  const defs = new Map(), uses = new Map();
  const bump = (m, v) => m.set(v, (m.get(v) ?? 0) + 1);
  for (const fn of fns) {
    for (const v of fn.params) bump(defs, v);
    for (const b of fn.cfg.blocks.values()) {
      for (const s of b.stmts) {
        if (s.t === "set") bump(defs, s.dst);
        for (const k of STMT_FIELDS) if (s[k] !== undefined) for (const v of varsIn(s[k])) bump(uses, v);
      }
      if (b.term.t === "forNext") bump(defs, b.term.dst);
      for (const k of TERM_FIELDS[b.term.t] ?? []) for (const v of varsIn(b.term[k])) bump(uses, v);
    }
  }
  return { defs, uses };
}

/**
 * Fold variables that are assigned once with a constant (directly or through a
 * pure decoder call, as a concealed string table is) into their uses.
 */
export function propagateConstants(fns, machine) {
  const { defs } = census(fns);
  const single = new Map(); // var -> statement
  for (const fn of fns) {
    for (const b of fn.cfg.blocks.values()) {
      for (const s of b.stmts) if (s.t === "set" && defs.get(s.dst) === 1 && !s.dst.isArguments) single.set(s.dst, { s, fn, b });
    }
  }
  const values = new Map();
  const pure = new Pure(machine);
  const valueOf = (e, depth = 0) => {
    if (!(e instanceof Sym)) return { v: e };
    if (depth > 20) return null;
    if (e.k === "var") {
      const d = single.get(e.v);
      if (!d) return null;
      return valueOf(d.s.val, depth + 1);
    }
    if (e.k === "closure") return e.fn.captured.length ? null : { v: new Closure(e.fn.info, []) };
    if (e.k === "call" && e.spread === undefined && e.thisv === null) {
      const f = valueOf(e.fn, depth + 1);
      if (!f || !(f.v instanceof Closure)) return null;
      const args = e.args.map((a) => valueOf(a, depth + 1));
      if (args.some((a) => !a)) return null;
      try {
        return { v: pure.call(f.v, args.map((a) => a.v)) };
      } catch (err) {
        if (err instanceof Impure) return null;
        throw err;
      }
    }
    return null;
  };

  // decoded string tables: only ever indexed with constants
  const tables = new Set();
  const escapes = new Set();
  const look = (e) => {
    if (!(e instanceof Sym)) return;
    if (e.k === "member" && e.obj?.k === "var" && !(e.key instanceof Sym)) { tables.add(e.obj.v); return; }
    if (e.k === "var") escapes.add(e.v);
    if (e.k === "closure") return;
    for (const c of children(e)) look(c);
  };
  for (const fn of fns) {
    for (const b of fn.cfg.blocks.values()) {
      for (const s of b.stmts) {
        if (s.t === "setProp" && s.obj?.k === "var") escapes.add(s.obj.v);
        for (const k of STMT_FIELDS) if (s[k] !== undefined) look(s[k]);
      }
      for (const k of TERM_FIELDS[b.term.t] ?? []) look(b.term[k]);
    }
  }

  for (const [v, d] of single) {
    if (!(d.s.val instanceof Sym)) {
      if (dominatesUses(v, d, fns)) values.set(v, { v: d.s.val });
    } else if (tables.has(v) && !escapes.has(v) && d.s.val.k === "call") {
      const r = valueOf(d.s.val);
      if (r && Array.isArray(r.v) && r.v.every((x) => typeof x !== "object")) values.set(v, { table: r.v });
    }
  }
  if (!values.size) return false;

  let changed = false;
  const fold = (e) => {
    if (!(e instanceof Sym)) return e;
    if (e.k === "var") {
      const c = values.get(e.v);
      if (c && !c.table) { changed = true; return c.v; }
      return e;
    }
    if (e.k === "member" && e.obj?.k === "var") {
      const c = values.get(e.obj.v);
      const key = fold(e.key);
      if (c?.table && !(key instanceof Sym) && Object.prototype.hasOwnProperty.call(c.table, key)) {
        changed = true;
        return c.table[key];
      }
    }
    if (e.k === "closure") return e;
    return mapChildren(e, fold);
  };
  for (const fn of fns) for (const b of fn.cfg.blocks.values()) mapBlock(b, fold);
  return changed;
}

/** a constant may replace a variable only if no read can happen before it */
function dominatesUses(v, def, fns) {
  // temporaries (never captured) are webs: every use is reached by this def
  // unless the entry value reaches it too, which would have added a def
  if (!v.captured) return !v.entryReached;
  const { fn, b, s } = def;
  return b.id === fn.cfg.entry && !b.stmts.slice(0, b.stmts.indexOf(s)).some((x) => varsIn(x.val).includes(v));
}

/** `f = o.m; f.call(o, …)` -> `o.m(…)` */
export function recoverMethodCalls(fns) {
  const { uses, defs } = census(fns);
  let changed = false;
  for (const fn of fns) {
    for (const b of fn.cfg.blocks.values()) {
      const members = new Map(); // var -> index of `var = obj[key]`
      const remove = new Set();
      for (let i = 0; i < b.stmts.length; i++) {
        const s = b.stmts[i];
        const rewrite = (e) => {
          if (!(e instanceof Sym)) return e;
          if (e.k === "call" && e.thisv !== null && e.fn?.k === "var" && members.has(e.fn.v)) {
            const j = members.get(e.fn.v);
            const m = b.stmts[j].val;
            if (same(m.obj, e.thisv) && uses.get(e.fn.v) === 1 && !redefined(b, j, i, [m.obj, m.key]) && onlyArguments(b, j, i, s, uses)) {
              remove.add(j);
              members.delete(e.fn.v);
              changed = true;
              const shape = { thisv: e.thisv, key: m.key };
              if (e.spread !== undefined) shape.spread = e.spread;
              else shape.args = e.args.map(rewrite);
              return sym("mcall", shape);
            }
          }
          return mapChildren(e, rewrite);
        };
        for (const k of STMT_FIELDS) if (s[k] !== undefined) s[k] = rewrite(s[k]);
        if (s.t === "set") {
          members.delete(s.dst);
          if (s.val?.k === "member" && defs.get(s.dst) === 1 && !s.dst.captured) members.set(s.dst, i);
        }
      }
      if (remove.size) b.stmts = b.stmts.filter((_, i) => !remove.has(i));
    }
  }
  return changed;
}

/**
 * Moving the property read down to the call is only sound if all that happens
 * in between is computing that call's own arguments.
 */
function onlyArguments(b, from, to, call, uses) {
  const wanted = new Set();
  for (const k of STMT_FIELDS) if (call[k] !== undefined) for (const v of varsIn(call[k])) wanted.add(v);
  for (let i = to - 1; i > from; i--) {
    const s = b.stmts[i];
    if (s.t !== "set" || s.dst.captured) return false;
    if (removable(s.val)) continue; // cannot change what the property holds
    if (uses.get(s.dst) !== 1 || !wanted.has(s.dst)) return false;
    for (const v of varsIn(s.val)) wanted.add(v);
  }
  return true;
}

function redefined(b, from, to, exprs) {
  const vs = new Set(exprs.flatMap((e) => varsIn(e)));
  for (let i = from + 1; i < to; i++) if (b.stmts[i].t === "set" && vs.has(b.stmts[i].dst)) return true;
  return false;
}

/**
 * Fold single-use temporaries into their use. `pending` is a stack of defs not
 * yet placed; impure ones are only consumed in evaluation order, before the
 * consuming statement performs anything observable of its own.
 */
export function inlineExpressions(fns) {
  const { uses, defs } = census(fns);
  let changed = false;
  const candidate = (v) => uses.get(v) === 1 && defs.get(v) === 1 && !v.captured && v.param < 0 && !v.isArguments;

  for (const fn of fns) {
    for (const b of fn.cfg.blocks.values()) {
      const out = [];
      let pending = []; // {s, v, movable, deps}
      const flush = (n = pending.length) => {
        for (let i = 0; i < n; i++) out.push(pending[i].s);
        pending = pending.slice(n);
      };

      const consume = (holder, fields) => {
        // evaluation-order events of this statement
        const events = [];
        const visit = (e) => {
          if (!(e instanceof Sym)) return;
          if (e.k === "var") { events.push({ v: e.v }); return; }
          if (e.k === "closure") return;
          if (e.k === "logic") { visit(e.a); events.push({ effect: true }); visit(e.b); return; }
          if (e.k === "sel") { visit(e.c); events.push({ effect: true }); visit(e.a); visit(e.b); return; }
          for (const c of children(e)) visit(c);
          if (!movable(e) && !["arr", "obj", "fn"].includes(e.k)) events.push({ effect: true });
        };
        for (const f of fields) if (holder[f] !== undefined) visit(holder[f]);
        const substitutions = new Map();
        // movable pendings can be placed wherever they are used
        for (const ev of events) {
          if (ev.v === undefined) continue;
          const i = pending.findIndex((p) => p.v === ev.v && p.movable);
          if (i >= 0) {
            substitutions.set(ev.v, pending[i].s.val);
            pending.splice(i, 1);
          }
        }
        // the rest must be a suffix of the stack consumed in order
        const early = [];
        for (const ev of events) {
          if (ev.effect || (ev.v !== undefined && ev.v.captured && !ev.v.stable)) break;
          if (ev.v !== undefined) early.push(ev.v);
        }
        const order = early.filter((v) => pending.some((p) => p.v === v));
        let take = 0;
        for (let k = Math.min(order.length, pending.length); k > 0; k--) {
          // consumed defs must be read in the order they were made
          let j = 0;
          for (const v of order) if (j < k && pending[pending.length - k + j].v === v) j++;
          if (j === k) { take = k; break; }
        }
        for (const p of pending.slice(pending.length - take)) substitutions.set(p.v, p.s.val);
        pending = pending.slice(0, pending.length - take);
        if (substitutions.size) {
          changed = true;
          const sub = (e) => {
            if (!(e instanceof Sym)) return e;
            if (e.k === "var") return substitutions.has(e.v) ? substitutions.get(e.v) : e;
            if (e.k === "closure") return e;
            return mapChildren(e, sub);
          };
          for (const f of fields) if (holder[f] !== undefined) holder[f] = sub(holder[f]);
        }
        return substitutions.size;
      };

      const invalidate = (s) => {
        // anything that must stay before `s` is emitted now
        let n = 0;
        const read = new Set(STMT_FIELDS.flatMap((f) => (s[f] !== undefined ? varsIn(s[f]) : [])));
        for (let i = 0; i < pending.length; i++) {
          const p = pending[i];
          const clobbered = s.t === "set" && p.deps.has(s.dst);
          if (clobbered || read.has(p.v) || (!p.movable && !(s.t === "set" && !s.dst.captured && movable(s.val)))) n = i + 1;
        }
        flush(n);
      };

      for (const s of b.stmts) {
        consume(s, STMT_FIELDS);
        if (s.t === "set" && candidate(s.dst)) {
          // an impure def keeps earlier impure ones pending beneath it
          pending.push({ s, v: s.dst, movable: movable(s.val), deps: new Set(varsIn(s.val)) });
          continue;
        }
        invalidate(s);
        out.push(s);
      }
      const fields = TERM_FIELDS[b.term.t];
      if (fields && b.term.t !== "forNext") consume(b.term, fields);
      flush();
      b.stmts = out;
    }
  }
  return changed;
}

/** `?:`, `&&` and `||` were lowered to branches that assign one variable */
export function recoverConditionals(fns) {
  let changed = false;
  for (const fn of fns) {
    const { blocks } = fn.cfg;
    const preds = predecessors(fn.cfg);
    for (const [id, b] of blocks) {
      if (!blocks.has(id) || b.term.t !== "if") continue;
      const { c, yes, no } = b.term;
      const single = (sid) => {
        const x = blocks.get(sid);
        return x && sid !== id && preds.get(sid).length === 1 && x.stmts.length === 1 && x.stmts[0].t === "set" &&
          x.term.t === "goto" && x.stack.length === b.stack.length ? x : null;
      };
      const Y = single(yes), N = single(no);
      const last = b.stmts[b.stmts.length - 1];
      if (Y && N && Y.stmts[0].dst === N.stmts[0].dst && Y.term.to === N.term.to) {
        b.stmts.push({ t: "set", dst: Y.stmts[0].dst, val: sym("sel", { c, a: Y.stmts[0].val, b: N.stmts[0].val }) });
        b.term = { t: "goto", to: Y.term.to };
        changed = true;
      } else if (last?.t === "set" && c?.k === "var" && c.v === last.dst && Y && Y.stmts[0].dst === last.dst && Y.term.to === no) {
        b.stmts[b.stmts.length - 1] = { t: "set", dst: last.dst, val: sym("logic", { op: "&&", a: last.val, b: Y.stmts[0].val }) };
        b.term = { t: "goto", to: no };
        changed = true;
      } else if (last?.t === "set" && c?.k === "var" && c.v === last.dst && N && N.stmts[0].dst === last.dst && N.term.to === yes) {
        b.stmts[b.stmts.length - 1] = { t: "set", dst: last.dst, val: sym("logic", { op: "||", a: last.val, b: N.stmts[0].val }) };
        b.term = { t: "goto", to: yes };
        changed = true;
      }
    }
  }
  return changed;
}

/** turn `fn` expressions into references to lifted functions */
export function linkClosures(fns, byPc) {
  for (const fn of fns) {
    for (const b of fn.cfg.blocks.values()) {
      mapBlock(b, function link(e) {
        if (!(e instanceof Sym)) return e;
        if (e.k === "fn") return sym("closure", { fn: byPc.get(e.info.startPc) });
        if (e.k === "up") return sym("var", { v: fn.upvars[e.i] });
        return mapChildren(e, link);
      });
      for (const s of b.stmts) {
        if (s.t === "setUp") { s.t = "set"; s.dst = fn.upvars[s.i]; delete s.i; }
      }
    }
  }
}

/**
 * Merge blocks that behave identically. The walk that recovers control flow
 * tells states apart by dispatcher bookkeeping, so it can produce several
 * copies of one block; refining a partition until successors agree folds them.
 */
export function minimizeCfg(cfg) {
  const { blocks } = cfg;
  const text = (v) => JSON.stringify(v, (k, x) => (x instanceof Sym && x.k === "fn" ? { k: "fn", pc: x.info.startPc } : typeof x === "number" && !Number.isFinite(x) ? "#" + x : x === undefined ? "#u" : x));
  const ids = [...blocks.keys()];
  const intern = (map, key) => {
    let c = map.get(key);
    if (c === undefined) map.set(key, (c = map.size));
    return c;
  };
  let cls = new Map();
  const first = new Map();
  for (const id of ids) {
    const b = blocks.get(id), t = b.term;
    const own = { s: b.stmts, t: t.t, c: t.c, v: t.val, i: t.iter, d: t.dst, n: b.stack.length };
    cls.set(id, intern(first, text(own)));
  }
  for (let count = first.size; ; ) {
    const table = new Map(), next = new Map();
    for (const id of ids) {
      const b = blocks.get(id);
      const key = cls.get(id) + "|" + successors(b.term).map((s) => cls.get(s)).join() + "|" + b.stack.map((f) => cls.get(f.catch) ?? "x" + f.id).join();
      next.set(id, intern(table, key));
    }
    cls = next;
    if (table.size === count) break;
    count = table.size;
  }
  const rep = new Map();
  for (const id of ids) if (!rep.has(cls.get(id))) rep.set(cls.get(id), id);
  if (rep.size === ids.length) return;
  const to = (id) => rep.get(cls.get(id));
  const frames = new Map();
  const frame = (f) => {
    if (!blocks.has(f.catch)) return f;
    const c = to(f.catch);
    let out = frames.get(c);
    if (!out) frames.set(c, (out = { id: c, catch: c }));
    return out;
  };
  const keep = new Map();
  for (const id of rep.values()) {
    const b = blocks.get(id);
    retarget(b.term, to);
    b.stack = b.stack.map(frame);
    keep.set(id, b);
  }
  cfg.entry = to(cfg.entry);
  cfg.blocks = keep;
}

/** duplicate blocks until every cycle has a single way in */
export function makeReducible(cfg) {
  const { blocks } = cfg;
  const limit = blocks.size * 3 + 100;
  let nextId = 0;
  for (const id of blocks.keys()) if (id >= nextId) nextId = id + 1;
  const copy = (b) => {
    const id = nextId++;
    blocks.set(id, { id, stack: b.stack, pc: b.pc, stmts: b.stmts.map((s) => ({ ...s })), term: { ...b.term } });
    return id;
  };

  // one region must be opened by one statement: predecessors that each ended
  // up with their own `try` for the same body share a single empty one instead
  const openers = new Map();
  for (const b of blocks.values()) {
    if (b.term.t !== "try") continue;
    if (!openers.has(b.term.body)) openers.set(b.term.body, []);
    openers.get(b.term.body).push(b);
  }
  for (const list of openers.values()) {
    if (list.length < 2 || list.some((b) => b.term.handler !== list[0].term.handler)) continue;
    const id = nextId++;
    blocks.set(id, { id, stack: list[0].stack, pc: list[0].pc, stmts: [], term: list[0].term });
    for (const b of list) b.term = { t: "goto", to: id };
    if (list.some((b) => b.id === cfg.entry && !b.stmts.length)) cfg.entry = id;
  }

  // a handler reads the caught value, so it has to sit inside its own `catch`:
  // give every try statement a private copy of its first block
  const incoming = predecessors(cfg);
  for (const b of [...blocks.values()]) {
    const h = b.term.t === "try" ? b.term.handler : undefined;
    if (h !== undefined && incoming.get(h).length > 1) {
      b.term = { ...b.term, handler: copy(blocks.get(h)) };
      incoming.get(h).splice(incoming.get(h).indexOf(b.id), 1);
    }
  }

  const sccs = (nodes) => {
    const index = new Map(), low = new Map(), on = new Set(), stack = [], out = [];
    let n = 0;
    for (const root of nodes) {
      if (index.has(root)) continue;
      const work = [[root, successors(blocks.get(root).term), 0]];
      index.set(root, n), low.set(root, n++), stack.push(root), on.add(root);
      while (work.length) {
        const top = work[work.length - 1];
        const [v, succ] = top;
        if (top[2] < succ.length) {
          const w = succ[top[2]++];
          if (!nodes.has(w)) continue;
          if (!index.has(w)) {
            index.set(w, n), low.set(w, n++), stack.push(w), on.add(w);
            work.push([w, successors(blocks.get(w).term), 0]);
          } else if (on.has(w)) low.set(v, Math.min(low.get(v), index.get(w)));
        } else {
          work.pop();
          if (work.length) {
            const p = work[work.length - 1][0];
            low.set(p, Math.min(low.get(p), low.get(v)));
          }
          if (low.get(v) === index.get(v)) {
            const comp = new Set();
            let w;
            do { w = stack.pop(); on.delete(w); comp.add(w); } while (w !== v);
            if (comp.size > 1 || succ.includes(v)) out.push(comp);
          }
        }
      }
    }
    return out;
  };

  for (let round = 0; round < 200; round++) {
    const preds = predecessors(cfg);
    let split = false;
    const work = [new Set(blocks.keys())];
    while (work.length && !split) {
      for (const comp of sccs(work.pop())) {
        const entries = [...comp].filter((id) => id === cfg.entry || preds.get(id).some((p) => !comp.has(p)));
        if (entries.length <= 1) {
          const inner = new Set(comp);
          inner.delete(entries[0]);
          work.push(inner);
          continue;
        }
        // keep the entry most of the cycle flows back to
        const back = (id) => preds.get(id).filter((p) => comp.has(p)).length;
        entries.sort((a, b) => back(b) - back(a) || a - b);
        for (const e of entries.slice(1)) {
          const id = copy(blocks.get(e));
          for (const p of preds.get(e)) if (!comp.has(p)) retarget(blocks.get(p).term, (s) => (s === e ? id : s));
          if (cfg.entry === e) cfg.entry = id;
        }
        split = true;
        break;
      }
    }
    if (!split || blocks.size > limit) return;
  }
}
