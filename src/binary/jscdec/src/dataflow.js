'use strict';
// Clean-up over the block graph: copy propagation, dead stores, and folding a
// register's definition into its only use without reordering anything observable.
const { X, lit, node, print, member, propName } = require('./expr');

// A statement is { d: local name | null, e: node | null, raw?: string }.
// A block is { stmts, term: { type, e, succ: [] }, extra: Set of names a handler reads }.

function uses(n, out) {
  if (!n) return out;
  if (n.reg !== undefined) out.push(n.reg);
  for (const k of n.kids) uses(k, out);
  if (n.reads) out.push(...n.reads);
  return out;
}
const stmtUses = (s) => uses(s.e, []);
const termUses = (t) => uses(t.e, []);
const depth = (n) => n.kids.reduce((m, k) => Math.max(m, depth(k)), n.e);

function liveness(blocks) {
  const liveIn = new Map(blocks.map((b) => [b, new Set()]));
  let changed = true;
  while (changed) {
    changed = false;
    for (let i = blocks.length - 1; i >= 0; i--) {
      const b = blocks[i];
      const live = new Set();
      for (const s of b.term.succ) for (const v of liveIn.get(s)) live.add(v);
      for (const h of b.handlers) for (const v of liveIn.get(h)) live.add(v);
      b.extra = new Set();
      for (const h of b.handlers) for (const v of liveIn.get(h)) b.extra.add(v);
      b.liveOut = new Set(live);
      for (const v of termUses(b.term)) live.add(v);
      for (let j = b.stmts.length - 1; j >= 0; j--) {
        const s = b.stmts[j];
        if (s.d !== null && !b.extra.has(s.d)) live.delete(s.d);
        for (const v of stmtUses(s)) live.add(v);
      }
      if (live.size !== liveIn.get(b).size) { liveIn.set(b, live); changed = true; }
    }
  }
}

const isCopyable = (n) => n && (n.reg !== undefined || ('lit' in n && typeof n.lit !== 'string'));

function rewrite(n, map) {
  if (n.reg !== undefined) return map.get(n.reg) ?? n;
  if (!n.kids.length) return n;
  let changed = false;
  const kids = n.kids.map((k) => { const r = rewrite(k, map); changed ||= r !== k; return r; });
  if (!changed) return n;
  const copy = { ...n, kids };
  return fold(copy);
}

/** Evaluate the few operators whose operands became literals (resume modes, array indices). */
function fold(n) {
  if (n.op === undefined) return n;
  if (!n.kids.every((k) => k.lit !== undefined && typeof k.lit === 'number')) return n;
  const [a, b] = n.kids.map((k) => k.lit);
  if (n.op === '===') return lit(a === b);
  if (n.op === '$inc') return lit(a + 1);
  return n;
}

function copyPropagate(b) {
  const map = new Map();
  const kill = (name) => {
    map.delete(name);
    for (const [k, v] of map) if (v.reg === name) map.delete(k);
  };
  for (const s of b.stmts) {
    if (s.e) s.e = rewrite(s.e, map);
    if (s.d !== null) {
      kill(s.d);
      if (isCopyable(s.e) && s.e.reg !== s.d) map.set(s.d, s.e);
    }
    if (s.clobbers) for (const v of s.clobbers) kill(v);
  }
  if (b.term.e) b.term.e = rewrite(b.term.e, map);
}

/** `acc = X; r = acc` with acc still needed afterwards becomes `r = X; acc = r`. */
function preferRegister(b) {
  const s = b.stmts;
  for (let i = 0; i + 1 < s.length; i++) {
    const a = s[i], c = s[i + 1];
    if (a.d === 'acc' && c.d !== null && c.d !== 'acc' && c.e?.reg === 'acc' && !b.extra.has('acc') && !isCopyable(a.e)) {
      c.e = a.e;
      a.d = c.d;
      a.e = c.e;
      c.d = 'acc';
      c.e = { e: 0, p: 20, parts: [a.d], kids: [], mins: [], reg: a.d };
    }
  }
}

/** Names live after each statement. */
function liveAfter(b) {
  const after = new Array(b.stmts.length + 1);
  const live = new Set(b.liveOut);
  for (const v of termUses(b.term)) live.add(v);
  after[b.stmts.length] = new Set(b.liveOut);
  for (let j = b.stmts.length - 1; j >= 0; j--) {
    after[j] = new Set(live);
    const s = b.stmts[j];
    if (s.d !== null && !b.extra.has(s.d)) live.delete(s.d);
    for (const v of stmtUses(s)) live.add(v);
  }
  return after;
}

function deadStores(b) {
  const live = new Set(b.liveOut);
  for (const v of termUses(b.term)) live.add(v);
  const out = [];
  for (let j = b.stmts.length - 1; j >= 0; j--) {
    const s = b.stmts[j];
    if (s.d !== null && !live.has(s.d) && !b.extra.has(s.d)) {
      if (!s.e || depth(s.e) < 2) continue;
      s.d = null;
    } else if (s.d !== null && s.e.reg === s.d) continue;
    else if (s.d === null && !s.raw && (!s.e || depth(s.e) < 2)) continue;
    out.push(s);
    if (s.d !== null && !b.extra.has(s.d)) live.delete(s.d);
    for (const v of stmtUses(s)) live.add(v);
  }
  b.stmts = out.reverse();
}

// Try to replace the single use of `name` in n by def, honouring evaluation order.
// Returns the new node, null to keep looking, or false when blocked.
function subst(n, name, def, defDepth) {
  if (n.reg === name) return def;
  for (let i = 0; i < n.kids.length; i++) {
    const r = subst(n.kids[i], name, def, defDepth);
    if (r === false) return false;
    if (r !== null) {
      const kids = n.kids.slice();
      kids[i] = r;
      return { ...n, kids };
    }
  }
  if (n.reads?.includes(name)) return false;
  if (n.e > 0 && (defDepth === 2 || (defDepth === 1 && n.e === 2))) return false;
  return null;
}

function inlineInto(e, name, def) {
  // a class written inside another expression prints and names itself differently
  if (def.isClass && e.reg !== name) return null;
  // method call: f = obj.key; f.call(obj, args) reads back as obj.key(args)
  if (e.call && e.kids[0].reg === name && def.member && e.call.recv && def.kids[0].reg !== undefined && def.kids[0].reg === e.kids[1]?.reg) {
    return e.call.method(def, e.kids.slice(2));
  }
  return subst(e, name, def, depth(def)) || null;
}

/** Object and array literals absorb the stores that fill them in. */
function absorb(prev, s) {
  const lst = prev.e?.literal;
  const a = s.e?.fill;
  if (!lst || !a || s.d !== null || prev.d === null || s.e.kids[0].reg !== prev.d) return false;
  const rest = s.e.kids.slice(1);
  if (rest.some((k) => uses(k, []).includes(prev.d))) return false;
  const merged = a(prev.e, rest);
  if (!merged) return false;
  prev.e = merged;
  return true;
}

function inline(b) {
  const after = liveAfter(b);
  const out = [];
  const fits = (prev, e, j, dest) => {
    if (!prev || prev.d === null || prev.raw || b.extra.has(prev.d) || !e) return null;
    if (dest !== prev.d && after[j].has(prev.d)) return null;
    if (uses(e, []).filter((v) => v === prev.d).length !== 1) return null;
    return inlineInto(e, prev.d, prev.e);
  };
  for (let j = 0; j < b.stmts.length; j++) {
    const s = b.stmts[j];
    for (;;) {
      const prev = out[out.length - 1];
      if (prev && !prev.raw && !s.raw && absorb(prev, s)) { s.absorbed = true; break; }
      const r = fits(prev, s.e, j, s.d);
      if (!r) break;
      s.e = r;
      out.pop();
    }
    if (!s.absorbed) out.push(s);
  }
  for (;;) {
    const prev = out[out.length - 1];
    const r = fits(prev, b.term.e, b.stmts.length, null);
    if (!r) break;
    b.term.e = r;
    out.pop();
  }
  b.stmts = out;
}

function optimise(blocks) {
  for (const b of blocks) for (const h of b.handlers) if (!h) throw new Error('missing handler block');
  liveness(blocks);
  for (const b of blocks) preferRegister(b);
  for (let round = 0; round < 2; round++) {
    for (const b of blocks) copyPropagate(b);
    liveness(blocks);
    for (const b of blocks) deadStores(b);
    liveness(blocks);
    for (const b of blocks) inline(b);
    liveness(blocks);
    for (const b of blocks) deadStores(b);
  }
}

module.exports = { optimise, uses };
