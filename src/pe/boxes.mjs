/**
 * Runtimes that put every object of the program into a table and pass its
 * number around: one function hides a value, another one gets it back. If the
 * second undoes whatever the first does, neither is needed. Whether it does is
 * found out by running the two.
 */
import * as t from "@babel/types";
import { createRequire } from "module";
import { Evaluator } from "./eval.mjs";

const require = createRequire(import.meta.url);
const traverse = require("@babel/traverse").default;

const PROBES = "[{}, { a: 1 }, [], [1, [2]], function () {}, 'text', '', 0, 1.5, -1, true, false, null, undefined]";

/** the function that a reference is part of, if that belongs to a variable */
function owner(path, scope) {
  for (let p = path.parentPath; p; p = p.parentPath) {
    if (!p.isFunction()) continue;
    const name = p.isFunctionDeclaration() ? p.node.id?.name : p.parentPath.isVariableDeclarator() && t.isIdentifier(p.parentPath.node.id) ? p.parentPath.node.id.name : null;
    const binding = name && p.parentPath.scope.getBinding(name);
    if (binding && binding.scope === scope && binding.constant && p.node.params.length === 1 && t.isIdentifier(p.node.params[0]) && !p.node.async && !p.node.generator) return { binding, node: p.node };
  }
  return null;
}

/** 1: `a` hides and `b` reveals, -1: the other way round, 0: neither */
function relation(table, a, b) {
  const fn = (n) => (n.type === "FunctionDeclaration" ? { ...n, type: "FunctionExpression", id: null } : n);
  const list = require("@babel/parser").parse(`(() => { const probes = ${PROBES}; let n = 0; for (const x of probes) { if (OPEN(HIDE(x)) === x && OPEN(HIDE(x)) === x) n++; if (HIDE(x) !== x) n += 100; } RESULT = n; })()`).program;
  for (const [hide, open, sign] of [[a, b, 1], [b, a, -1]]) {
    const program = t.cloneNode(list, true);
    const decl = (name, init) => t.variableDeclaration("const", [t.variableDeclarator(t.identifier(name), init)]);
    program.body.unshift(decl(table, t.arrayExpression([])), decl("HIDE", fn(hide)), decl("OPEN", fn(open)));
    const I = new Evaluator({ deadline: Date.now() + 200, maxSteps: 100_000 });
    try { I.program(t.file(program))(); } catch { continue; }
    // every object was hidden, and everything came back
    const n = I.host.global.RESULT;
    if (n % 100 === 14 && n >= 400) return sign;
  }
  return 0;
}

/** @returns {number} how many pairs were taken out; the tree is changed in place */
export function dropBoxes(ast) {
  let found = 0;
  traverse(ast, {
    VariableDeclarator(path) {
      if (!t.isIdentifier(path.node.id) || !t.isArrayExpression(path.node.init) || path.node.init.elements.length) return;
      const table = path.scope.getBinding(path.node.id.name);
      if (!table || !table.constant || table.referencePaths.length > 6) return;
      const owners = table.referencePaths.map((p) => owner(p, table.scope));
      if (owners.some((o) => !o)) return;
      const [a, b, more] = [...new Map(owners.map((o) => [o.node, o])).values()];
      if (!b || more) return;
      if (!relation(path.node.id.name, a.node, b.node)) return;
      for (const { binding } of [a, b]) for (const p of binding.referencePaths) {
        const call = p.parentPath;
        if (p.key === "callee" && call.isCallExpression() && call.node.arguments.length === 1) call.replaceWith(call.node.arguments[0]);
        else p.replaceWith(t.arrowFunctionExpression([t.identifier("x")], t.identifier("x")));
      }
      found++;
    },
  });
  return found;
}
