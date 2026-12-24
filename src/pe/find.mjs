/** Finds loops that could be the dispatch loop of an interpreter. */
import * as t from "@babel/types";

const isLoop = (n) => /^(For|While)Statement$/.test(n.type);

function eachChild(n, f) {
  for (const key of t.VISITOR_KEYS[n.type] ?? []) {
    const v = n[key];
    for (const c of Array.isArray(v) ? v : [v]) if (c) f(c);
  }
}

/** visit without entering nested functions */
function within(node, f) {
  f(node);
  if (!t.isFunction(node)) eachChild(node, (c) => within(c, f));
}

/** `table[x](…)`, `(0, table[x])(…)` or a large `switch` */
function dispatches(loop) {
  let score = 0;
  eachChild(loop, (c) => within(c, (n) => {
    if (n.type === "SwitchStatement" && n.cases.length >= 8) score = Math.max(score, n.cases.length);
    if (n.type !== "CallExpression") return;
    let callee = n.callee;
    if (callee.type === "SequenceExpression") callee = callee.expressions[callee.expressions.length - 1];
    if (callee.type === "MemberExpression" && callee.computed && callee.property.type !== "StringLiteral") score = Math.max(score, 10);
  }));
  return score;
}

/**
 * @returns {{loop: object, path: object[], guard: object|null}[]} most likely first.
 * `path` lists the statements around the loop up to its function, innermost
 * first; `guard` is the `try` that turns exceptions into jumps.
 */
export function findLoops(ast) {
  const found = [];
  const visit = (node, path) => {
    if (t.isFunction(node)) path = [];
    else if (isLoop(node)) {
      const score = dispatches(node);
      if (score) {
        let inner = null, nested = false;
        eachChild(node, (c) => within(c, (n) => {
          if (n.type === "TryStatement" && n.handler && !inner) inner = n;
          if (isLoop(n) && dispatches(n)) nested = true;
        }));
        const around = path.find((n) => n.type === "TryStatement" && n.handler) ?? null;
        const guard = inner ?? around;
        if (!nested) found.push({ loop: node, path, guard, score: score + (guard ? 100 : 0) });
      }
    }
    // the statements of a function body are known by their list
    const around = t.isFunction(node) || node.type === "Program" ? [] : [node.type === "BlockStatement" && !path.length ? node.body : node, ...path];
    eachChild(node, (c) => visit(c, around));
  };
  visit(ast.program, []);
  return found.sort((a, b) => b.score - a.score);
}
