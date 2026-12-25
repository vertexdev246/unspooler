/**
 * Stacks whose height a variable keeps, `stack[top++] = x; x = stack[--top]`:
 * whatever was taken off them lies around above the top, which makes the same
 * place of the program look like many. As nothing but the variable says which
 * elements count, the array may just as well be that long.
 */
import * as t from "@babel/types";
import { createRequire } from "module";

const require = createRequire(import.meta.url);
const traverse = require("@babel/traverse").default;

const height = (stack) => t.memberExpression(t.identifier(stack), t.identifier("length"));
const isEmpty = (n) => t.isArrayExpression(n) && !n.elements.length;
const isStatement = (path) => path.parentPath.isExpressionStatement() || (path.parentPath.isSequenceExpression() && (path.key < path.container.length - 1 || isStatement(path.parentPath))) || (path.parentPath.isForStatement() && path.key === "update");

/** every use of the two, sorted by what it does, or null if something else happens to them */
function uses(top, stack) {
  const { name } = top.identifier;
  const out = { push: [], pop: [], drop: [], grow: [], read: [] };
  const isTop = (n) => t.isIdentifier(n, { name });
  const elements = new Set();
  for (const p of stack.referencePaths) {
    const at = p.parentPath;
    if (!at.isMemberExpression() || p.key !== "object") return null;
    if (!at.node.computed) return null;
    // the top, or so many below it
    const i = at.node.property;
    const pushes = t.isUpdateExpression(i, { operator: "++", prefix: false }) && isTop(i.argument);
    const pops = t.isUpdateExpression(i, { operator: "--", prefix: true }) && isTop(i.argument);
    const below = t.isBinaryExpression(i, { operator: "-" }) && isTop(i.left);
    if (!(pushes || pops || below)) return null;
    if (pops) {
      const to = at.parentPath;
      if ((to.isAssignmentExpression() && at.key === "left") || to.isUpdateExpression() || (to.isCallExpression() && at.key === "callee")) return null;
      out.pop.push(at);
      elements.add(i);
    }
    if (pushes) {
      const to = at.parentPath;
      if (!to.isAssignmentExpression({ operator: "=" }) || at.key !== "left") return null;
      out.push.push(to);
      elements.add(i);
    }
  }
  if (stack.constantViolations.length || !out.push.length) return null;
  for (const p of top.constantViolations) {
    if (elements.has(p.node)) continue;
    if (p.isUpdateExpression({ operator: "--" }) && isStatement(p)) out.drop.push(p);
    else if (p.isAssignmentExpression({ operator: "=" }) && isTop(p.node.left) && isStatement(p)) out.grow.push(p);
    else return null;
  }
  out.read = top.referencePaths.filter((p) => !p.parentPath.isUpdateExpression());
  return out;
}

/** @returns {number} how many stacks were found; the tree is changed in place */
export function measureStacks(ast) {
  let found = 0;
  traverse(ast, {
    Scope({ scope }) {
      const bindings = Object.values(scope.bindings).filter((b) => b.path.isVariableDeclarator() && t.isIdentifier(b.path.node.id));
      const tops = bindings.filter((b) => t.isNumericLiteral(b.path.node.init, { value: 0 }) && b.constantViolations.length);
      const stacks = tops.length ? bindings.filter((b) => isEmpty(b.path.node.init)) : [];
      for (const top of tops) for (const stack of stacks) {
        const hit = uses(top, stack);
        if (!hit) continue;
        const { name } = stack.identifier;
        // a name in between that means something else would get in the way
        if (top.referencePaths.concat(top.constantViolations).some((p) => p.scope.getBinding(name) !== stack)) continue;
        for (const p of hit.push) {
          const { left, right } = p.node;
          if (isStatement(p)) p.replaceWith(t.callExpression(t.memberExpression(t.identifier(name), t.identifier("push")), [right]));
          else left.property = height(name);
        }
        for (const p of hit.pop) p.replaceWith(t.callExpression(t.memberExpression(t.identifier(name), t.identifier("pop")), []));
        for (const p of hit.drop) p.replaceWith(t.updateExpression("--", height(name)));
        for (const p of hit.grow) p.node.left = height(name);
        for (const p of hit.read) p.replaceWith(height(name));
        found++;
        break;
      }
    },
  });
  return found;
}
