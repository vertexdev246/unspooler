/**
 * Checks a runtime makes every so many steps, `if (--left <= 0) { left = 32; … }`:
 * a countdown nobody else looks at, and a block that can do nothing but stop
 * the program. While the program is lifted there is no clock to be late for,
 * and the countdown would make every place of the program look like 32.
 */
import * as t from "@babel/types";
import { createRequire } from "module";
import { Evaluator } from "./eval.mjs";

const require = createRequire(import.meta.url);
const traverse = require("@babel/traverse").default;

const stops = (n) => t.isThrowStatement(n) || t.isReturnStatement(n) || (t.isBlockStatement(n) && n.body.length === 1 && stops(n.body[0]));

/** the variables the block sets, or null if it does something else as well */
function assigned(block, scope) {
  const out = new Set();
  for (const s of block.body) {
    if (t.isVariableDeclaration(s) || (t.isIfStatement(s) && !s.alternate && stops(s.consequent))) continue;
    if (!t.isExpressionStatement(s) || !t.isAssignmentExpression(s.expression, { operator: "=" }) || !t.isIdentifier(s.expression.left)) return null;
    const { name } = s.expression.left;
    if (!block.body.some((d) => t.isVariableDeclaration(d) && d.declarations.some((x) => t.isIdentifier(x.id, { name })))) out.add(scope.getBinding(name));
  }
  return out;
}

/** @returns {number} how many checks were taken out; the tree is changed in place */
export function dropWatchdogs(ast) {
  const found = [];
  traverse(ast, {
    IfStatement(path) {
      const { test, consequent, alternate } = path.node;
      if (alternate || !t.isBlockStatement(consequent) || !t.isBinaryExpression(test) || !t.isUpdateExpression(test.left) || !t.isIdentifier(test.left.argument) || !t.isNumericLiteral(test.right)) return;
      const own = assigned(consequent, path.scope);
      const left = path.scope.getBinding(test.left.argument.name);
      if (own && !own.has(undefined) && left && own.has(left)) found.push({ path, own });
    },
  });
  // what they remember has to be of no use to anyone else, whoever sets it
  for (let size = -1; size !== found.length;) {
    size = found.length;
    const inside = (p) => found.some((f) => p.findParent((q) => q === f.path));
    for (let i = found.length; i--;) if (![...found[i].own].every((b) => b.referencePaths.every(inside))) found.splice(i, 1);
  }
  for (const { path } of found) path.remove();
  return found.length;
}

const ROUNDS = 100;

/** a function without parameters that works on one number of its own: that number's variable */
function generator(binding) {
  const f = binding?.constant && binding.path.isVariableDeclarator() ? binding.path.get("init") : null;
  if (!f?.isFunction() || f.node.params.length || f.node.async || f.node.generator) return null;
  const outside = new Set();
  f.traverse({
    Identifier(p) {
      if (!p.isReferencedIdentifier() && !(p.parentPath.isAssignmentExpression() && p.key === "left")) return;
      const b = p.scope.getBinding(p.node.name);
      if (b ? !b.scope.path.findParent((q) => q === f.parentPath) : p.node.name !== "Math") outside.add(b);
    },
  });
  const [state, more] = outside;
  if (!state || more || !state.path.isVariableDeclarator() || !t.isNumericLiteral(state.path.node.init)) return null;
  const mine = (p) => p.findParent((q) => q === f);
  return [...state.referencePaths, ...state.constantViolations].every(mine) ? { f: f.node, state } : null;
}

/**
 * Two ways to compute the same row of numbers, compared all over the place as
 * if the outcome were in doubt. Whether it is the same row is found out by
 * running both.
 */
export function dropTwins(ast) {
  let found = 0;
  traverse(ast, {
    BinaryExpression(path) {
      const { left, right, operator } = path.node;
      const called = (n) => t.isCallExpression(n) && !n.arguments.length && t.isIdentifier(n.callee);
      if (operator !== "===" || !called(left) || !called(right)) return;
      const bindings = [left, right].map((n) => path.scope.getBinding(n.callee.name));
      const [a, b] = bindings.map(generator);
      if (!a || !b || a.state === b.state) return;
      // whenever one of them moves on, the other one does as well
      const pairs = bindings.map((x, i) => x.referencePaths.map((p) => {
        const at = p.parentPath.parentPath;
        const other = at?.isBinaryExpression({ operator: "===" }) && at.node[p.parentPath.key === "left" ? "right" : "left"];
        return called(other) && other.callee.name === bindings[1 - i].identifier.name ? at : null;
      }));
      if (pairs.flat().includes(null)) return;
      const decl = (name, init) => t.variableDeclaration("let", [t.variableDeclarator(t.identifier(name), t.cloneNode(init, true))]);
      const program = t.program([
        ...[a, b].map((x) => decl(x.state.identifier.name, x.state.path.node.init)),
        decl("ONE", a.f), decl("OTHER", b.f),
        ...require("@babel/parser").parse(`let n = 0; for (let i = 0; i < ${ROUNDS}; i++) if (ONE() === OTHER()) n++; RESULT = n;`).program.body,
      ]);
      const I = new Evaluator({ deadline: Date.now() + 200, maxSteps: 100_000 });
      try { I.program(t.file(program))(); } catch { return; }
      if (I.host.global.RESULT !== ROUNDS) return;
      for (const at of pairs[0]) at.replaceWith(t.booleanLiteral(true));
      found++;
    },
  });
  return found;
}
