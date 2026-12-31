/**
 * Structured code generation: a dominator-tree walk that expresses any
 * reducible CFG with loops, labelled blocks and break / continue (try regions
 * included), followed by local rewrites into ordinary `if` / `while` / `for`.
 */
import * as t from "@babel/types";
import { successors } from "./opt.mjs";
import { Sym } from "./sym.mjs";

export class StructureError extends Error {}

// ------------------------------------------------------------- graph analysis

/** the order control reaches the blocks in, and the block each one is always reached through */
export function dominators(cfg) {
  const { blocks, entry } = cfg;
  const post = [];
  const state = new Set([entry]);
  const stack = [[entry, successors(blocks.get(entry).term), 0]];
  while (stack.length) {
    const top = stack[stack.length - 1];
    if (top[2] < top[1].length) {
      const s = top[1][top[2]++];
      if (!state.has(s)) { state.add(s); stack.push([s, successors(blocks.get(s).term), 0]); }
    } else { post.push(top[0]); stack.pop(); }
  }
  const order = post.reverse();
  const rpo = new Map(order.map((id, i) => [id, i]));
  const preds = new Map(order.map((id) => [id, []]));
  for (const id of order) for (const s of successors(blocks.get(id).term)) preds.get(s).push(id);

  const idom = new Map([[entry, entry]]);
  const meet = (a, b) => {
    while (a !== b) {
      while (rpo.get(a) > rpo.get(b)) a = idom.get(a);
      while (rpo.get(b) > rpo.get(a)) b = idom.get(b);
    }
    return a;
  };
  for (let changed = true; changed; ) {
    changed = false;
    for (const id of order) {
      if (id === entry) continue;
      let d;
      for (const p of preds.get(id)) if (idom.has(p)) d = d === undefined ? p : meet(d, p);
      if (idom.get(id) !== d) { idom.set(id, d); changed = true; }
    }
  }
  return { order, rpo, preds, idom };
}

function analyse(cfg) {
  const { blocks, entry } = cfg;
  const { order, rpo, preds, idom } = dominators(cfg);
  const dominates = (a, b) => {
    while (rpo.get(b) > rpo.get(a)) b = idom.get(b);
    return a === b;
  };

  // a protected region may only be entered through its `try`: any other edge
  // into it would move code out of (or into) the reach of the handler
  for (const id of order) {
    const b = blocks.get(id);
    for (const s of successors(b.term)) {
      const inside = new Set(b.stack.map((f) => f.id));
      const entering = blocks.get(s).stack.filter((f) => !inside.has(f.id)).length;
      const opens = b.term.t === "try" && s === b.term.body && b.term.body !== b.term.handler;
      if (entering > (opens ? 1 : 0) || (opens && preds.get(s).length > 1 && preds.get(s).some((p) => !blocks.get(p).stack.some((f) => f.id === blocks.get(s).stack.at(-1)?.id) && p !== id))) {
        throw new StructureError("exception region has more than one entry");
      }
    }
  }

  const loops = new Map(); // header -> body set
  for (const u of order) {
    for (const h of successors(blocks.get(u).term)) {
      if (rpo.get(h) > rpo.get(u)) continue;
      if (!dominates(h, u)) throw new StructureError("irreducible control flow");
      let body = loops.get(h);
      if (!body) loops.set(h, (body = new Set([h])));
      const work = [u];
      while (work.length) {
        const n = work.pop();
        if (body.has(n)) continue;
        body.add(n);
        work.push(...preds.get(n));
      }
    }
  }
  const loopsOf = new Map(order.map((id) => [id, []]));
  for (const [h, body] of loops) for (const n of body) loopsOf.get(n).push(h);
  for (const list of loopsOf.values()) list.sort((a, b) => rpo.get(a) - rpo.get(b)); // outermost first

  const isPrefix = (a, b) => a.length <= b.length && a.every((f, i) => f.id === b[i].id);
  const merge = new Set();
  const inside = new Map(), outside = new Map();
  const add = (m, k, v) => { if (!m.has(k)) m.set(k, []); m.get(k).push(v); };
  for (const id of order) {
    if (id === entry) continue;
    const b = blocks.get(id);
    const forward = preds.get(id).filter((p) => rpo.get(p) < rpo.get(id));
    let isMerge = forward.length > 1 || forward.some((p) => blocks.get(p).stack.length > b.stack.length);
    let parent = idom.get(id);
    let out = false;
    for (;;) {
      // code that leaves a loop normally goes after it, unless that would take
      // it out of a `try` that lives inside the loop
      const loop = loopsOf.get(parent).find((h) => !loops.get(h).has(id) && blocks.get(h).stack.length >= b.stack.length);
      if (loop !== undefined) { parent = loop; out = true; isMerge = true; }
      if (!isPrefix(blocks.get(parent).stack, b.stack)) {
        if (parent === entry) throw new StructureError("exception region cannot be nested");
        parent = idom.get(parent);
        isMerge = true;
        out = false;
        continue;
      }
      break;
    }
    // the first block of a `try` body or handler belongs inside that clause,
    // even where it lies outside the surrounding loop (every block ends in an
    // explicit jump, so nothing falls through by accident)
    const only = forward.length === 1 ? blocks.get(forward[0]).term : null;
    if (only?.t === "try" && (only.handler === id || only.body === id) && isPrefix(blocks.get(forward[0]).stack, b.stack)) continue;
    if (!isMerge) continue;
    // anything emitted beside its dominator must be equally protected
    if (blocks.get(parent).stack.length !== b.stack.length) throw new StructureError("exception region cannot be kept together");
    merge.add(id);
    add(out ? outside : inside, parent, id);
  }
  for (const m of [inside, outside]) for (const list of m.values()) list.sort((a, b) => rpo.get(b) - rpo.get(a));
  return { rpo, loops, merge, inside, outside };
}

// ------------------------------------------------------------------ emission

export function structure(fn, gen) {
  const { cfg } = fn;
  const A = analyse(cfg);
  const label = (id) => t.identifier("L" + id);
  let depth = 0;
  const exitOf = new Map(); // a loop's immediate successor: `break` the loop

  const doTree = (x) => {
    if (++depth > 1500) throw new StructureError("control flow nests too deeply");
    let result;
    if (A.loops.has(x)) {
      const outs = A.outside.get(x) ?? [];
      if (outs.length) exitOf.set(outs[outs.length - 1], x);
      result = wrap(outs, 0, () => [loopStatement(x)]);
    } else result = wrap(A.inside.get(x) ?? [], 0, () => code(x));
    depth--;
    return result;
  };

  const wrap = (ys, i, core) => {
    if (i >= ys.length) return core();
    const y = ys[i];
    const inner = wrap(ys, i + 1, core);
    return [t.labeledStatement(label(y), t.blockStatement(inner)), ...doTree(y)];
  };

  const loopStatement = (x) => {
    const body = wrap(A.inside.get(x) ?? [], 0, () => code(x));
    const loop = t.forStatement(null, null, null, t.blockStatement(body));
    return t.labeledStatement(label(x), loop);
  };

  const branch = (from, to) => {
    if (A.rpo.get(to) <= A.rpo.get(from)) return [t.continueStatement(label(to))];
    if (A.merge.has(to)) return [t.breakStatement(label(exitOf.get(to) ?? to))];
    return doTree(to);
  };

  const code = (x) => {
    const b = cfg.blocks.get(x);
    const out = [];
    for (const s of b.stmts) out.push(gen.statement(s));
    const term = b.term;
    switch (term.t) {
      case "goto": out.push(...branch(x, term.to)); break;
      case "if":
        out.push(t.ifStatement(gen.expr(term.c), t.blockStatement(branch(x, term.yes)), t.blockStatement(branch(x, term.no))));
        break;
      case "ret":
        out.push(t.returnStatement(term.val === undefined ? null : gen.expr(term.val)));
        break;
      case "thr": out.push(t.throwStatement(gen.expr(term.val))); break;
      case "forNext": {
        const iter = gen.expr(term.iter);
        const at = (k) => t.memberExpression(t.cloneNode(iter), t.identifier(k));
        const done = t.binaryExpression(">=", at("i"), t.memberExpression(at("k"), t.identifier("length")));
        const next = t.expressionStatement(t.assignmentExpression("=", gen.target(term.dst),
          t.memberExpression(at("k"), t.updateExpression("++", at("i")), true)));
        const stmt = t.ifStatement(done, t.blockStatement(branch(x, term.exit)), t.blockStatement([next, ...branch(x, term.body)]));
        stmt.forNext = { iter: term.iter, dst: term.dst };
        out.push(stmt);
        break;
      }
      case "try": {
        if (A.merge.has(term.handler) || A.rpo.get(term.handler) <= A.rpo.get(x)) throw new StructureError("exception handler is shared with other paths");
        const body = branch(x, term.body);
        const param = gen.catchParam();
        gen.pushCatch(param);
        const handler = branch(x, term.handler);
        gen.popCatch();
        out.push(t.tryStatement(t.blockStatement(body), t.catchClause(param, t.blockStatement(handler))));
        break;
      }
      default: throw new StructureError("unresolved control transfer");
    }
    return out;
  };

  return doTree(cfg.entry);
}

// ------------------------------------------------------------------- cleanup

const isLoop = (n) => n.type === "ForStatement" || n.type === "WhileStatement" || n.type === "ForInStatement";

export function negate(e) {
  if (e.type === "UnaryExpression" && e.operator === "!") return e.argument;
  if (e.type === "BinaryExpression") {
    const flip = { "===": "!==", "!==": "===", "==": "!=", "!=": "==" }[e.operator];
    if (flip) return t.binaryExpression(flip, e.left, e.right);
  }
  return t.unaryExpression("!", e);
}

/** an `else if` chain back to a block, so both arms can be edited as lists */
function normalise(s) {
  if (s?.type === "IfStatement" && s.alternate?.type === "IfStatement") s.alternate = t.blockStatement([s.alternate]);
  return s;
}

const isJump = (s, type, name) => s?.type === type && s.label?.name === name;
const abrupt = (s) => s && (s.type === "BreakStatement" || s.type === "ContinueStatement" || s.type === "ReturnStatement" || s.type === "ThrowStatement");

/** true if no path through the list falls off its end */
function ends(list) {
  const s = list[list.length - 1];
  if (!s) return false;
  if (abrupt(s)) return true;
  if (s.type === "IfStatement" && s.alternate) return ends([s.consequent]) && ends([s.alternate]);
  if (s.type === "BlockStatement") return ends(s.body);
  return false;
}

/**
 * Within `list`, a jump of kind `type` to `name` in tail position is a no-op.
 * `if (c) {…; jump} rest` therefore becomes `if (c) {…} else {rest}`.
 */
function removeTailJumps(list, type, name) {
  for (let i = 0; i < list.length - 1; i++) {
    const s = normalise(list[i]);
    if (s.type !== "IfStatement") continue;
    const cons = s.consequent.body, alt = s.alternate?.body ?? [];
    const consJumps = isJump(cons[cons.length - 1], type, name);
    const altJumps = isJump(alt[alt.length - 1], type, name);
    if (!consJumps && !altJumps) continue;
    const rest = list.splice(i + 1);
    if (consJumps) {
      cons.pop();
      s.alternate = t.blockStatement([...alt, ...rest]);
    } else {
      alt.pop();
      s.consequent = t.blockStatement([...cons, ...rest]);
    }
    break;
  }
  const last = normalise(list[list.length - 1]);
  if (!last) return;
  if (isJump(last, type, name)) {
    list.pop();
    removeTailJumps(list, type, name);
  } else if (last.type === "IfStatement") {
    removeTailJumps(last.consequent.body, type, name);
    if (last.alternate) removeTailJumps(last.alternate.body, type, name);
  } else if (last.type === "TryStatement") {
    removeTailJumps(last.block.body, type, name);
    removeTailJumps(last.handler.body.body, type, name);
  } else if (last.type === "LabeledStatement" && last.body.type === "BlockStatement") {
    removeTailJumps(last.body.body, type, name);
  } else if (last.type === "BlockStatement") removeTailJumps(last.body, type, name);
}

/** visit break / continue statements below `node` */
function eachJump(node, fn, inLoop = false) {
  if (!node) return;
  if (Array.isArray(node)) { for (const n of node) eachJump(n, fn, inLoop); return; }
  switch (node.type) {
    case "BreakStatement": case "ContinueStatement": fn(node, inLoop); break;
    case "BlockStatement": eachJump(node.body, fn, inLoop); break;
    case "IfStatement": eachJump(node.consequent, fn, inLoop); eachJump(node.alternate, fn, inLoop); break;
    case "LabeledStatement": eachJump(node.body, fn, inLoop); break;
    case "TryStatement": eachJump(node.block, fn, inLoop); eachJump(node.handler?.body, fn, inLoop); eachJump(node.finalizer, fn, inLoop); break;
    case "ForStatement": case "WhileStatement": case "ForInStatement": eachJump(node.body, fn, true); break;
  }
}

const references = (node, name) => {
  let n = 0;
  eachJump(node, (j) => { if (j.label?.name === name) n++; });
  return n;
};

function tidyIf(s) {
  if (s.alternate && !s.alternate.body.length) s.alternate = null;
  if (!s.consequent.body.length) {
    if (!s.alternate) return t.expressionStatement(s.test);
    s.test = negate(s.test);
    s.consequent = s.alternate;
    s.alternate = null;
  } else if (s.alternate && s.test.type === "UnaryExpression" && s.test.operator === "!") {
    s.test = s.test.argument;
    [s.consequent, s.alternate] = [s.alternate, s.consequent];
  }
  // `if (c) { …; return } else { rest }` reads better without the else
  if (s.alternate && ends(s.consequent.body) && !(s.alternate.body.length === 1 && ends(s.alternate.body))) {
    const rest = s.alternate.body;
    s.alternate = null;
    return [s, ...rest];
  }
  if (s.alternate && ends(s.alternate.body) && !ends(s.consequent.body)) {
    const rest = s.consequent.body;
    const exit = s.alternate;
    return [t.ifStatement(negate(s.test), exit), ...rest];
  }
  const alt = s.alternate?.body;
  if (alt?.length === 1 && alt[0].type === "IfStatement") s.alternate = alt[0];
  return s;
}

/** bottom-up rewrite of a statement list */
export function cleanList(list) {
  const out = [];
  for (const s of list) {
    const r = clean(s);
    if (Array.isArray(r)) out.push(...r);
    else if (r) out.push(r);
  }
  return out;
}

function cleanBlock(b) {
  b.body = cleanList(b.body);
}

function clean(s) {
  switch (s.type) {
    case "IfStatement": {
      cleanBlock(s.consequent);
      if (s.alternate) {
        if (s.alternate.type === "IfStatement") s.alternate = t.blockStatement([s.alternate]);
        cleanBlock(s.alternate);
      }
      if (s.forNext) return s;
      return tidyIf(s);
    }
    case "TryStatement":
      cleanBlock(s.block);
      cleanBlock(s.handler.body);
      return s;
    case "LabeledStatement": {
      const name = s.label.name;
      if (s.body.type === "BlockStatement") {
        removeTailJumps(s.body.body, "BreakStatement", name);
        cleanBlock(s.body);
        removeTailJumps(s.body.body, "BreakStatement", name);
        return references(s.body, name) ? s : s.body.body;
      }
      return cleanLoop(s);
    }
    default: return s;
  }
}

function cleanLoop(labeled) {
  const name = labeled.label.name;
  const loop = labeled.body;
  const body = loop.body.body;
  removeTailJumps(body, "ContinueStatement", name);
  loop.body.body = cleanList(body);
  removeTailJumps(loop.body.body, "ContinueStatement", name);
  let result = loop;
  const after = [];
  const stmts = loop.body.body;
  const first = stmts[0];
  if (first?.type === "IfStatement" && first.forNext) {
    const found = first.consequent.body;
    const viaBreak = isJump(found[found.length - 1], "BreakStatement", name);
    const code = viaBreak ? found.slice(0, -1) : found;
    const others = references(loop.body, name) - (viaBreak ? 1 : 0);
    if ((viaBreak || ends(code)) && (!code.length || (!others && !references(code, name)))) {
      stmts.shift();
      stmts.unshift(...first.alternate.body);
      result.forNext = first.forNext;
      after.push(...code);
    }
  } else if (first?.type === "IfStatement") {
    const cons = first.consequent.body;
    const alt = first.alternate?.type === "BlockStatement" ? first.alternate.body : first.alternate ? [first.alternate] : [];
    const breaks = references(loop.body, name);
    let test = null, rest = null, exit = null;
    if (isJump(cons[cons.length - 1], "BreakStatement", name) || (ends(cons) && !references(cons, name))) {
      test = negate(first.test);
      rest = [...alt, ...stmts.slice(1)];
      exit = cons;
    } else if (alt.length && (isJump(alt[alt.length - 1], "BreakStatement", name) || (ends(alt) && !references(alt, name)))) {
      test = first.test;
      rest = [...cons, ...stmts.slice(1)];
      exit = alt;
    }
    if (test) {
      const viaBreak = isJump(exit[exit.length - 1], "BreakStatement", name);
      const code = viaBreak ? exit.slice(0, -1) : exit;
      // exit code may move below the loop only if nothing else can leave it
      const others = breaks - (viaBreak ? 1 : 0);
      if (!code.length || (!others && !references(code, name))) {
        result = t.whileStatement(test, t.blockStatement(rest));
        removeTailJumps(result.body.body, "ContinueStatement", name);
        after.push(...code);
      }
    }
  }
  labeled.body = result;
  // break / continue that target the innermost loop need no label
  const unlabel = (node) =>
    eachJump(node, (j, nested) => {
      if (!nested && j.label?.name === name) j.label = null;
    });
  unlabel(result.body);
  const still = references(result.body, name);
  return [still ? labeled : result, ...after];
}
