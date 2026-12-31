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

/** an operation code the way it is asked for: `op`, `(step[0] ^ 7)` */
function written(n) {
  switch (n.type) {
    case "Identifier": return n.name;
    case "NumericLiteral": return String(n.value);
    case "MemberExpression": { const o = written(n.object), k = written(n.property); return o && k && `${o}${n.computed ? "[" : "."}${k}`; }
    case "BinaryExpression": { const a = written(n.left), b = written(n.right); return a && b && `(${a}${n.operator}${b})`; }
    default: return null;
  }
}

/** `table[x](…)`, `(0, table[x])(…)` or a large `switch` */
function dispatches(loop, deep = false) {
  let score = 0;
  const fetched = new Set(), tests = new Map();
  if (deep) eachChild(loop, (c) => within(c, (n) => {
    const [to, from] = n.type === "VariableDeclarator" ? [n.id, n.init] : n.type === "AssignmentExpression" ? [n.left, n.right] : [];
    if (to?.type === "Identifier" && from?.type === "MemberExpression" && from.computed) fetched.add(to.name);
    // `if (op == 1) …  if (op == 2) …`
    if (n.type === "BinaryExpression" && /^===?$/.test(n.operator)) for (const [a, b] of [[n.left, n.right], [n.right, n.left]]) {
      if (b.type !== "NumericLiteral") continue;
      const what = written(a);
      if (what) tests.set(what, (tests.get(what) ?? new Set()).add(b.value));
    }
  }));
  for (const values of tests.values()) if (values.size >= 8) score = values.size;
  eachChild(loop, (c) => within(c, (n) => {
    if (n.type === "SwitchStatement" && n.cases.length >= 8) score = Math.max(score, n.cases.length);
    if (n.type !== "CallExpression") return;
    let callee = n.callee;
    if (callee.type === "SequenceExpression") callee = callee.expressions[callee.expressions.length - 1];
    if (callee.type === "Identifier" && fetched.has(callee.name)) score = Math.max(score, 10);
    if (callee.type === "MemberExpression" && /^(call|apply)$/.test(callee.property.name) && callee.object.type === "Identifier" && fetched.has(callee.object.name)) score = Math.max(score, 10);
    if (callee.type === "MemberExpression" && callee.computed && callee.property.type !== "StringLiteral") score = Math.max(score, 10);
  }));
  return score;
}

/**
 * @returns {{loop: object, path: object[], guard: object|null}[]} most likely first.
 * `path` lists the statements around the loop up to its function, innermost
 * first; `guard` is the `try` that turns exceptions into jumps.
 */
export function findLoops(ast, { deep = false } = {}) {
  const found = [];
  const visit = (node, path) => {
    if (t.isFunction(node)) path = [];
    else if (isLoop(node)) {
      const score = dispatches(node, deep);
      if (score) {
        let inner = null, nested = false;
        eachChild(node, (c) => within(c, (n) => {
          if (n.type === "TryStatement" && n.handler && !inner) inner = n;
          if (isLoop(n) && dispatches(n, deep)) nested = true;
        }));
        const around = path.find((n) => n.type === "TryStatement" && n.handler) ?? null;
        const guard = inner ?? around;
        // does the `try` protect the instructions, or is it part of one?
        const covers = !!guard && (guard === around || dispatches(guard.block, deep) >= score / 2);
        if (!nested) found.push({ loop: node, path, guard, covers, score: score + (guard ? 100 : 0) });
      }
    }
    // the statements of a function body are known by their list
    const around = t.isFunction(node) || node.type === "Program" ? [] : [node.type === "BlockStatement" && !path.length ? node.body : node, ...path];
    eachChild(node, (c) => visit(c, around));
  };
  visit(ast.program, []);
  return found.sort((a, b) => b.score - a.score);
}
