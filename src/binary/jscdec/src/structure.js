'use strict';
// Turns a reducible block graph plus V8's handler table into structured JavaScript
// (labelled blocks, loops, break/continue, try/catch), after N. Ramsey's
// "Beyond Relooper". Correct for any reducible graph; no source patterns assumed.
const { print, wrap } = require('./expr');

/** A region is { start, end, handler: block, own: [block], children: [region] } */
function buildRegions(blocks, handlers) {
  const root = { start: 0, end: Infinity, children: [], own: [] };
  const sorted = handlers.slice().sort((a, b) => a.start - b.start || b.end - a.end);
  const stack = [root];
  for (const h of sorted) {
    while (h.start >= stack[stack.length - 1].end) stack.pop();
    const parent = stack[stack.length - 1];
    if (h.end > parent.end) throw new Error('overlapping try regions');
    const r = { ...h, children: [], own: [], parent };
    parent.children.push(r);
    stack.push(r);
  }
  const find = (r, off) => {
    for (const c of r.children) if (off >= c.start && off < c.end) return find(c, off);
    return r;
  };
  for (const b of blocks) { b.region = find(root, b.off); b.region.own.push(b); }
  return root;
}

/** The vertex of `region`'s graph that contains block b, or null if b is outside. */
function vertexIn(region, b) {
  let r = b.region;
  if (r === region) return b;
  while (r && r.parent !== region) r = r.parent;
  return r || null;
}
const firstBlock = (v) => {
  while (v.stmts === undefined) {
    const inner = v.children.find((c) => c.start === v.start);
    if (!inner) return v.own.find((b) => b.off === v.start);
    v = inner;
  }
  return v;
};
function successors(v) {
  if (v.stmts !== undefined) return v.term.succ;
  const out = [];
  const visit = (r) => {
    for (const b of r.own) out.push(...b.term.succ);
    for (const c of r.children) { visit(c); out.push(c.handler); }
  };
  visit(v);
  return out;
}

function structureRegion(region, entryBlock, outer, ctx) {
  const succ = new Map(), preds = new Map();
  const entry = vertexIn(region, entryBlock);
  const vertices = [...region.own, ...region.children];
  for (const v of vertices) preds.set(v, []);
  for (const v of vertices) {
    const out = [];
    const all = v.stmts !== undefined ? v.term.succ : [...successors(v), v.handler];
    for (const t of all) {
      const w = vertexIn(region, t);
      if (!w) continue;
      if (w !== v || v.stmts !== undefined) {
        if (t !== firstBlock(w)) throw new Error('jump into the middle of a try region @' + t.off);
        out.push({ w, forced: v.stmts === undefined && t !== v.handler });
      }
    }
    succ.set(v, out);
  }
  // reverse postorder
  const order = [], seen = new Set([entry]), stack = [[entry, 0]];
  while (stack.length) {
    const top = stack[stack.length - 1];
    const next = succ.get(top[0])[top[1]++];
    if (!next) { order.push(top[0]); stack.pop(); } else if (!seen.has(next.w)) { seen.add(next.w); stack.push([next.w, 0]); }
  }
  order.reverse();
  const rpo = new Map(order.map((v, i) => [v, i]));
  for (const v of order) for (const { w, forced } of succ.get(v)) preds.get(w).push({ v, forced });
  const idom = new Map([[entry, entry]]);
  const meet = (a, b) => {
    while (a !== b) {
      while (rpo.get(a) > rpo.get(b)) a = idom.get(a);
      while (rpo.get(b) > rpo.get(a)) b = idom.get(b);
    }
    return a;
  };
  for (let changed = true; changed;) {
    changed = false;
    for (const v of order.slice(1)) {
      let d = null;
      for (const { v: p } of preds.get(v)) if (idom.has(p)) d = d === null ? p : meet(d, p);
      if (idom.get(v) !== d) { idom.set(v, d); changed = true; }
    }
  }
  const isHeader = new Set(), isMerge = new Set(), children = new Map(order.map((v) => [v, []]));
  for (const v of order) {
    let forward = 0;
    for (const { v: p, forced } of preds.get(v)) {
      if (rpo.get(p) >= rpo.get(v)) {
        isHeader.add(v);
        for (let d = p; d !== v; d = idom.get(d)) if (d === idom.get(d)) throw new Error('irreducible control flow');
      } else { forward++; if (forced) isMerge.add(v); }
    }
    if (forward > 1) isMerge.add(v);
    if (v !== entry) children.get(idom.get(v)).push(v);
  }

  // natural loop of each header; a block reached by leaving a loop is emitted after it
  const loopOf = new Map();
  for (const h of isHeader) {
    const members = new Set([h]);
    const work = preds.get(h).map((p) => p.v).filter((p) => rpo.get(p) >= rpo.get(h));
    while (work.length) {
      const v = work.pop();
      if (members.has(v)) continue;
      members.add(v);
      for (const p of preds.get(v)) work.push(p.v);
    }
    loopOf.set(h, members);
  }
  const headers = [...isHeader].sort((a, b) => rpo.get(a) - rpo.get(b)); // outer loops first
  const after = new Map(order.map((v) => [v, []]));
  for (const v of order.slice(1)) {
    const left = headers.find((h) => loopOf.get(h).has(idom.get(v)) && !loopOf.get(h).has(v));
    if (!left) continue;
    const siblings = children.get(idom.get(v));
    siblings.splice(siblings.indexOf(v), 1);
    after.get(left).push(v);
    isMerge.add(v);
  }
  const byOrder = (a, b) => rpo.get(a) - rpo.get(b);
  const labelOf = (v) => firstBlock(v).off;
  // how control gets from vertex `from` to block `to`
  const branch = (from, to) => {
    const w = vertexIn(region, to);
    if (!w) return outer(to);
    if (rpo.get(w) <= rpo.get(from)) return [{ k: 'continue', label: 'L' + labelOf(w) }];
    if (isMerge.has(w)) return [{ k: 'break', label: 'B' + labelOf(w) }];
    return tree(w);
  };
  // What would come last is produced by looping rather than recursing, so long
  // straight-line code, else-if chains and loop sequences do not nest.
  const tree = (start) => {
    if (++ctx.depth > 1200) throw new Error('control flow too deeply nested');
    const out = [];
    for (let x = start; x;) {
      const wrapIn = (inner, ys) => {
        for (const y of ys) inner = [{ k: 'block', label: 'B' + labelOf(y), body: inner }, ...tree(y)];
        return inner;
      };
      const inside = children.get(x).filter((c) => isMerge.has(c)).sort(byOrder);
      const outside = after.get(x).sort(byOrder);
      const header = isHeader.has(x);
      // the last labelled block's successor continues this loop
      const last = header ? outside.pop() : inside.pop();
      const tail = !header && !last ? {} : null;
      let inner = wrapIn(body(x, tail), inside);
      if (header) inner = wrapIn([{ k: 'loop', label: 'L' + labelOf(x), body: inner }], outside);
      if (last) append(out, [{ k: 'block', label: 'B' + labelOf(last), body: inner }]);
      else append(out, inner);
      x = last || tail?.next;
    }
    ctx.depth--;
    return out;
  };
  const inline = (from, to) => {
    const w = vertexIn(region, to);
    return w && rpo.get(w) > rpo.get(from) && !isMerge.has(w) ? w : null;
  };
  const body = (x, tail) => {
    if (x.stmts === undefined) {
      const jump = (to) => branch(x, to);
      const inner = structureRegion(x, firstBlock(x), jump, ctx);
      return [{ k: 'try', body: inner, handler: jump(x.handler) }];
    }
    const out = x.stmts.map((s) => ({ k: 's', s }));
    const t = x.term;
    switch (t.type) {
      case 'if': {
        // every branch ends in a jump, so `if (c) A else B` is `if (c) A; B`
        const yes = tail && inline(x, t.succ[0]), no = tail && inline(x, t.succ[1]);
        if (no) { out.push({ k: 'if', c: t.e, a: branch(x, t.succ[0]), b: [] }); tail.next = no; }
        else if (yes) { out.push({ k: 'if', c: not(t.e), a: branch(x, t.succ[1]), b: [] }); tail.next = yes; }
        else out.push({ k: 'if', c: t.e, a: branch(x, t.succ[0]), b: branch(x, t.succ[1]) });
        break;
      }
      case 'goto': {
        const w = tail && inline(x, t.succ[0]);
        if (w) tail.next = w; else append(out, branch(x, t.succ[0]));
        break;
      }
      case 'switch': {
        const rest = branch(x, t.succ[t.succ.length - 1]);
        out.push({ k: 'switch', v: t.e, cases: t.keys.map((key, i) => ({ key, body: branch(x, t.succ[i]) })).concat([{ key: null, body: rest }]) });
        break;
      }
      case 'return': out.push({ k: 'return', e: t.e }); break;
      case 'throw': out.push({ k: 'throw', e: t.e }); break;
      default: throw new Error('block without an end @' + x.off);
    }
    return out;
  };
  return tree(entry);
}

const append = (to, from) => { for (const x of from) to.push(x); };
const ENDS = new Set(['break', 'continue', 'return', 'throw']);
const ends = (list) => {
  const n = list[list.length - 1];
  if (!n) return false;
  if (ENDS.has(n.k)) return true;
  if (n.k === 'if') return ends(n.a) && ends(n.b);
  if (n.k === 'loop') return !breaks(n.body, n.label);
  return false;
};
const breaks = (list, label) => list.some((n) => (n.k === 'break' && n.label === label) ||
  (n.body && breaks(n.body, label)) || (n.a && (breaks(n.a, label) || breaks(n.b, label))) ||
  (n.handler && breaks(n.handler, label)) || (n.cases && n.cases.some((c) => breaks(c.body, label))));

/** Remove jumps that only say "carry on": break L at the end of L, continue at the end of its loop. */
function trimTail(list, type, label) {
  const n = list[list.length - 1];
  if (!n) return;
  if (n.k === type && n.label === label) { list.pop(); trimTail(list, type, label); return; }
  if (n.k === 'if') { trimTail(n.a, type, label); trimTail(n.b, type, label); } else if (n.k === 'block') trimTail(n.body, type, label);
  else if (n.k === 'try') { trimTail(n.body, type, label); trimTail(n.handler, type, label); }
}

function tidy(list, used) {
  const out = [];
  for (let n of list) {
    if (n.k === 'block') {
      trimTail(n.body, 'break', n.label);
      n.body = tidy(n.body, used);
      trimTail(n.body, 'break', n.label);
      if (!breaks(n.body, n.label)) { append(out, n.body); continue; }
    } else if (n.k === 'loop') {
      trimTail(n.body, 'continue', n.label);
      n.body = tidy(n.body, used);
      trimTail(n.body, 'continue', n.label);
    } else if (n.k === 'if') {
      n.a = tidy(n.a, used);
      n.b = tidy(n.b, used);
    } else if (n.k === 'switch') {
      for (const c of n.cases) c.body = tidy(c.body, used);
    } else if (n.k === 'try') {
      n.body = tidy(n.body, used);
      n.handler = tidy(n.handler, used);
    }
    if (n.k === 'if') {
      if (!n.a.length && n.b.length) n = { k: 'if', c: not(n.c), a: n.b, b: [] };
      if (n.b.length && ends(n.a)) { out.push({ k: 'if', c: n.c, a: n.a, b: [] }); append(out, n.b); continue; }
      if (n.b.length && ends(n.b)) { out.push({ k: 'if', c: not(n.c), a: n.b, b: [] }); append(out, n.a); continue; }
    }
    out.push(n);
  }
  return out;
}
function not(e) {
  if (e.negated) return e.negated;
  return { e: 0, p: 15, parts: ['!', ''], kids: [e], mins: [15], negated: e };
}

/** Recognise `while (c)` and drop labels that the innermost loop or switch implies. */
function loops(list) {
  for (const n of list) {
    if (n.body) loops(n.body);
    if (n.a) { loops(n.a); loops(n.b); }
    if (n.handler) loops(n.handler);
    if (n.cases) for (const c of n.cases) loops(c.body);
  }
  for (let i = 0; i < list.length; i++) {
    let n = list[i];
    // B: { L: while (true) { if (!c) break B; ... } }  ->  B: { while (c) ... }
    if (n.k === 'block' && n.body.length === 1 && n.body[0].k === 'loop') {
      const l = n.body[0];
      relabel(l.body, 'break', n.label, l.label);
      list[i] = n = l;
    }
    if (n.k === 'loop') {
      const f = n.body[0];
      if (f && f.k === 'if' && !f.b.length && f.a.length === 1 && f.a[0].k === 'break' && f.a[0].label === n.label) {
        n.cond = not(f.c);
        n.body.shift();
      }
    }
  }
}
function relabel(list, type, from, to) {
  for (const n of list) {
    if (n.k === type && n.label === from) n.label = to;
    if (n.body) relabel(n.body, type, from, to);
    if (n.a) { relabel(n.a, type, from, to); relabel(n.b, type, from, to); }
    if (n.handler) relabel(n.handler, type, from, to);
    if (n.cases) for (const c of n.cases) relabel(c.body, type, from, to);
  }
}

/** Decide which jumps need their label written. */
function labels(list, loop, brk, used) {
  for (const n of list) {
    if (n.k === 'break') { n.bare = brk === n.label; if (!n.bare) used.add(n.label); } else if (n.k === 'continue') { n.bare = loop === n.label; if (!n.bare) used.add(n.label); } else if (n.k === 'loop') labels(n.body, n.label, n.label, used);
    else if (n.k === 'switch') for (const c of n.cases) labels(c.body, loop, null, used);
    else {
      if (n.body) labels(n.body, loop, brk, used);
      if (n.a) { labels(n.a, loop, brk, used); labels(n.b, loop, brk, used); }
      if (n.handler) labels(n.handler, loop, brk, used);
    }
  }
}

function render(list, ind, used, out) {
  const inner = ind + '  ';
  for (const n of list) {
    const tag = n.label && used.has(n.label) ? n.label + ': ' : '';
    switch (n.k) {
      case 's': statement(n.s, ind, out); break;
      case 'break': case 'continue': out.push(ind + n.k + (n.bare ? '' : ' ' + n.label) + ';'); break;
      case 'return': out.push(ind + (n.e && n.e.lit !== undefined || n.e && print(n.e) !== 'undefined' ? 'return ' + print(n.e) : 'return') + ';'); break;
      case 'throw': out.push(ind + 'throw ' + print(n.e) + ';'); break;
      case 'block':
        out.push(ind + tag + '{');
        render(n.body, inner, used, out);
        out.push(ind + '}');
        break;
      case 'loop':
        out.push(ind + tag + 'while (' + (n.cond ? print(n.cond) : 'true') + ') {');
        render(n.body, inner, used, out);
        out.push(ind + '}');
        break;
      case 'if': {
        out.push(ind + 'if (' + print(n.c) + ') {');
        render(n.a, inner, used, out);
        let b = n.b;
        while (b.length === 1 && b[0].k === 'if') {
          out.push(ind + '} else if (' + print(b[0].c) + ') {');
          render(b[0].a, inner, used, out);
          b = b[0].b;
        }
        if (b.length) { out.push(ind + '} else {'); render(b, inner, used, out); }
        out.push(ind + '}');
        break;
      }
      case 'switch':
        out.push(ind + 'switch (' + print(n.v) + ') {');
        for (const c of n.cases) {
          out.push(inner + (c.key === null ? 'default:' : 'case ' + c.key + ':') + ' {');
          render(c.body, inner + '  ', used, out);
          if (!ends(c.body)) out.push(inner + '  break;');
          out.push(inner + '}');
        }
        out.push(ind + '}');
        break;
      case 'try':
        out.push(ind + 'try {');
        render(n.body, inner, used, out);
        out.push(ind + '} catch ($e) {');
        render(n.handler, inner, used, out);
        out.push(ind + '}');
        break;
      default: throw new Error('unknown node ' + n.k);
    }
  }
}

function statement(s, ind, out) {
  let text;
  if (s.raw) text = s.raw;
  else if (s.d === null) {
    text = print(s.e);
    if (/^(\{|function\b|class\b|async function\b|let\s*\[)/.test(text)) text = '(' + text + ')';
    text += ';';
  } else text = assignment(s.d, s.e) + ';';
  out.push(ind + text.split('\n').join('\n' + ind));
}
const { value } = require('./expr');
function assignment(d, e) {
  // x = $inc(x) reads better as x++
  if ((e.op === '$inc' || e.op === '$dec') && e.kids[0].reg === d) return d + (e.op === '$inc' ? '++' : '--');
  return d + ' = ' + value(e, d);
}

function structure(blocks, entry, handlers, indent) {
  const root = buildRegions(blocks, handlers);
  const ctx = { depth: 0 };
  let tree = structureRegion(root, entry, () => { throw new Error('jump outside the function'); }, ctx);
  const used = new Set();
  tree = tidy(tree, used);
  loops(tree);
  tree = tidy(tree, used);
  labels(tree, null, null, used);
  const last = tree[tree.length - 1];
  if (last && last.k === 'return' && (!last.e || print(last.e) === 'undefined')) tree.pop();
  const out = [];
  render(tree, indent, used, out);
  return out;
}

module.exports = { structure, wrap };
