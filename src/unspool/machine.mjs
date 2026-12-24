/**
 * Conditions turned into a state machine that is written as one expression:
 *
 *   var s = 1;
 *   while (s !== 6) s = s === 1 ? (a(), 3) : s === 2 ? (b(), 6) : c() ? 2 : 6;
 *
 * Every state runs some expressions and says which state is next, so the
 * machine is a control-flow graph, and without cycles that is plain `if`s.
 */
import { t } from "./ast.mjs";

const number = (n) => (n?.type === "NumericLiteral" ? n.value : n?.type === "UnaryExpression" && n.operator === "-" && n.argument.type === "NumericLiteral" ? -n.argument.value : null);
const statement = (e) => t.expressionStatement(e);

/** `s === 1`, or `(s ^ 0) === 1` */
function compares(n, name, op) {
  if (n?.type !== "BinaryExpression" || n.operator !== op) return null;
  let { left, right } = n;
  if (number(left) !== null) [left, right] = [right, left];
  if (left.type === "BinaryExpression" && left.operator === "^" && number(left.right) === 0) left = left.left;
  return left.type === "Identifier" && left.name === name ? number(right) : null;
}

/** the machine that starts with the declaration at `stmts[i]`, as ordinary statements */
export function stateMachine(stmts, i, name, info) {
  const [d] = stmts[i].declarations;
  let start = number(d.init);
  if (start === null) return null;
  // declarations may stand in between
  let at = i + 1;
  while (stmts[at]?.type === "VariableDeclaration" && stmts[at].declarations.every((x) => !x.init)) at++;
  const loop = stmts[at];
  if (loop?.type !== "WhileStatement") return null;
  const end = compares(loop.test, name, "!==");
  if (end === null) return null;
  const body = loop.body.type === "BlockStatement" ? (loop.body.body.length === 1 ? loop.body.body[0] : null) : loop.body;
  const step = body?.type === "ExpressionStatement" ? body.expression : null;
  if (step?.type !== "AssignmentExpression" || step.operator !== "=" || step.left.name !== name) return null;

  const states = new Map();
  let rest = step.right, tests = 0;
  for (;;) {
    if (rest.type !== "ConditionalExpression") break;
    const k = compares(rest.test, name, "===");
    if (k === null) break;
    tests++;
    if (!states.has(k)) states.set(k, rest.consequent);
    rest = rest.alternate;
  }
  // no other use of the state
  if (info.writes !== 1 || info.reads !== tests + 1) return null;

  const blocks = new Map(); // state -> {before, test, next, other}
  const describe = (s) => {
    if (s === end || blocks.has(s)) return true;
    const before = [];
    let e = states.get(s) ?? rest;
    const b = { before, test: null, next: null, other: null };
    blocks.set(s, b);
    for (;;) {
      if (e.type === "SequenceExpression") { before.push(...e.expressions.slice(0, -1)); e = e.expressions[e.expressions.length - 1]; continue; }
      const k = number(e);
      if (k !== null) { b.next = k; return describe(k); }
      if (e.type === "ConditionalExpression") {
        const [x, y] = [number(e.consequent), number(e.alternate)];
        if (x === null || y === null) return false;
        [b.test, b.next, b.other] = [e.test, x, y];
        return describe(x) && describe(y);
      }
      // `(() => { throw … })()` never gets to the next state
      const inner = e.type === "CallExpression" && e.callee.type === "ArrowFunctionExpression" && !e.arguments.length && e.callee.body.type === "BlockStatement" ? e.callee.body.body : null;
      if (inner?.length && inner[inner.length - 1].type === "ThrowStatement") { b.leaves = inner; return true; }
      return false;
    }
  };
  if (!describe(start)) return null;

  // where the branches of a state meet again
  const order = [], mark = new Map();
  const visit = (s) => {
    if (s === end || mark.get(s) === 2) return true;
    if (mark.get(s) === 1) return false; // a cycle
    mark.set(s, 1);
    const b = blocks.get(s);
    for (const n of [b.next, b.other]) if (n !== null && !visit(n)) return false;
    mark.set(s, 2);
    order.push(s);
    return true;
  };
  if (!visit(start)) return null;
  const after = new Map([[end, new Set([end])]]); // states every path from here goes through
  for (const s of order) {
    const b = blocks.get(s), next = [b.next, b.other].filter((n) => n !== null).map((n) => after.get(n)).filter(Boolean);
    // a path that throws meets nothing
    after.set(s, b.leaves ? null : next.length ? new Set([s, ...[...next[0]].filter((x) => next.every((o) => o.has(x)))]) : null);
  }
  const rank = new Map(order.map((s, k) => [s, order.length - k]));
  rank.set(end, Infinity);
  const meet = (b) => {
    const [x, y] = [after.get(b.next), after.get(b.other)];
    if (!x || !y) return null;
    return [...x].filter((s) => y.has(s)).sort((p, q) => rank.get(p) - rank.get(q))[0] ?? null;
  };

  let copies = 0;
  const emit = (s, stop) => {
    const out = [];
    while (s !== stop && s !== end) {
      if (++copies > blocks.size * 3) return null;
      const b = blocks.get(s);
      out.push(...b.before.map(statement));
      if (b.leaves) { out.push(...b.leaves); return out; }
      if (b.test === null) { s = b.next; continue; }
      const join = meet(b);
      const yes = emit(b.next, join ?? stop), no = emit(b.other, join ?? stop);
      if (!yes || !no) return null;
      if (!yes.length && no.length) out.push(t.ifStatement(t.unaryExpression("!", b.test), t.blockStatement(no)));
      else out.push(t.ifStatement(b.test, t.blockStatement(yes), no.length ? t.blockStatement(no) : null));
      if (join === null) return out;
      s = join;
    }
    return out;
  };
  const code = emit(start, null);
  if (!code) return null;
  // a state emitted twice would share its nodes
  const seen = new Set();
  const own = code.map((s) => { const c = seen.has(s) ? t.cloneNode(s, true) : s; seen.add(s); return c; });
  return { from: i, length: at - i + 1, stmts: [...stmts.slice(i + 1, at), ...own] };
}
