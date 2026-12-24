/** Readability rewrites on lifted statements; none changes what runs. */
import * as t from "@babel/types";
import { visit, names, isId } from "./find.mjs";

const isFn = (n) => /Function/.test(n.type);

/** visit every statement list, innermost first */
function lists(node, fn) {
  for (const key of t.VISITOR_KEYS[node.type] ?? []) {
    for (const x of Array.isArray(node[key]) ? node[key] : [node[key]]) if (x) lists(x, fn);
  }
  if (node.type === "BlockStatement" || node.type === "Program") fn(node.body);
}

const assignment = (s) => (s?.type === "ExpressionStatement" && s.expression.type === "AssignmentExpression" && s.expression.operator === "=" ? s.expression : null);

/** `i = i + 1` -> `i++`, `t = t * x` -> `t *= x` (plain variables only) */
function compound(root) {
  visit(root, (n) => {
    const e = assignment(n);
    if (e && isId(e.left) && e.right.type === "BinaryExpression" && isId(e.right.left, e.left.name) && /^(\+|-|\*\*?|\/|%|&|\||\^|<<|>>>?)$/.test(e.right.operator)) {
      e.operator = e.right.operator + "=";
      e.right = e.right.right;
    }
    return true;
  });
}

/** does `continue` in this loop body refer to the loop itself? */
function continues(body) {
  let hit = false;
  visit(body, (n) => {
    if (n.type === "ContinueStatement") hit = true; // labelled ones too, to be safe
    return !hit && !isFn(n) && !/^(For|While|DoWhile)/.test(n.type);
  });
  return hit;
}

/** `var i = 0; while (i < n) { …; i += 1 }` -> `for` */
function forLoops(root) {
  lists(root, (list) => {
    for (let i = 1; i < list.length; i++) {
      const loop = list[i], init = list[i - 1];
      if (loop.type !== "WhileStatement" || loop.body.type !== "BlockStatement" || continues(loop.body)) continue;
      const start = assignment(init);
      const name = init.type === "VariableDeclaration" && init.declarations.length === 1 && init.declarations[0].init ? init.declarations[0].id.name : start && isId(start.left) ? start.left.name : null;
      const last = loop.body.body.at(-1)?.expression;
      if (!name || last?.type !== "AssignmentExpression" || !isId(last.left, name) || !names(loop.test).has(name)) continue;
      loop.body.body.pop();
      // `i + 1` and `i++` only agree on numbers
      const from = start ? start.right : init.declarations[0].init;
      const one = from.type === "NumericLiteral" && last.right.type === "NumericLiteral" && last.right.value === 1 && (last.operator === "+=" || last.operator === "-=");
      const update = one ? t.updateExpression(last.operator === "+=" ? "++" : "--", last.left) : last;
      list.splice(--i, 2, t.forStatement(start ?? init, loop.test, update, loop.body));
    }
  });
}

/** `var e; … catch (e0) { e = e0; … }` -> `catch (e)` when only that clause uses it */
function catchNames(fnBody) {
  const clauses = new Map(), total = new Map();
  const count = (node, name) => {
    let n = 0;
    visit(node, (x) => {
      if (isFn(x) && !names(x).has(name)) return false; // has its own
      if (isId(x, name)) n++;
      return true;
    });
    return n;
  };
  visit(t.blockStatement(fnBody), (n) => {
    if (isFn(n)) return false;
    if (n.type === "CatchClause" && n.param) {
      const e = assignment(n.body.body[0]);
      if (e && isId(e.left) && isId(e.right, n.param.name) && count(n.body, n.param.name) === 1) {
        if (!clauses.has(e.left.name)) clauses.set(e.left.name, []);
        clauses.get(e.left.name).push(n);
      }
    }
    return true;
  });
  for (const [name, list] of clauses) {
    const decl = fnBody.find((s) => s.type === "VariableDeclaration" && s.declarations.some((d) => isId(d.id, name) && !d.init));
    if (!decl) continue;
    total.set(name, fnBody.reduce((n, s) => n + count(s, name), 0));
    // nested clauses would be counted twice and then simply left alone
    if (total.get(name) !== 1 + list.reduce((n, c) => n + count(c.body, name), 0)) continue;
    for (const c of list) { c.param = t.identifier(name); c.body.body.shift(); }
    decl.declarations = decl.declarations.filter((d) => !isId(d.id, name));
    if (!decl.declarations.length) fnBody.splice(fnBody.indexOf(decl), 1);
  }
}

export function tidy(body) {
  const root = t.program(body);
  compound(root);
  forLoops(root);
  visit(root, (n) => {
    if (n.type === "Program") catchNames(n.body);
    else if (isFn(n) && n.body.type === "BlockStatement") catchNames(n.body.body);
    return true;
  });
  return root.body;
}
