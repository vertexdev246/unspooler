/**
 * Compilers that virtualize a whole file still have to declare its variables
 * for other scripts to see. The bytecode then stops at every declaration and
 * hands over the value:
 *
 *   const run = (() => { …runtime… })();
 *   const list = run();
 *   let count = run();
 *   run();
 *
 * To the lifter this is one program that assigns `list` and `count`.
 */
import * as t from "@babel/types";
import { createRequire } from "module";

const parser = createRequire(import.meta.url)("@babel/parser");
const isId = (n, name) => n?.type === "Identifier" && (name === undefined || n.name === name);
const plainCall = (n) => (n?.type === "CallExpression" && !n.arguments.length && isId(n.callee) ? n.callee.name : null);

export const STEP = "pe$step";

/** @returns null, or {ast, list}: the runtime with its first call, and what each call declares */
export function findSteps(ast) {
  const { body } = ast.program;
  const read = (s) => {
    if (s.type === "ExpressionStatement") return { run: plainCall(s.expression), name: null, kind: null };
    if (s.type !== "VariableDeclaration" || s.declarations.length !== 1 || !isId(s.declarations[0].id)) return { run: null };
    return { run: plainCall(s.declarations[0].init), name: s.declarations[0].id.name, kind: s.kind };
  };
  const list = [];
  let i = body.length - 1;
  const { run } = i >= 0 ? read(body[i]) : {};
  if (!run) return null;
  for (; i >= 0; i--) {
    const step = read(body[i]);
    if (step.run !== run) break;
    list.unshift(step);
  }
  if (!list.some((s) => s.name) || i < 0) return null;
  const tail = parser.parse(`${STEP} = ${run}; ${run}();`).program.body;
  return { ast: t.file(t.program([...body.slice(0, i + 1), ...tail])), list };
}

function mentions(n, name) {
  if (isId(n, name)) return true;
  return (t.VISITOR_KEYS[n.type] ?? []).some((k) => (Array.isArray(n[k]) ? n[k] : [n[k]]).some((c) => c && mentions(c, name)));
}

/** give the assignments their declarations back */
export function declareSteps(body, list) {
  const hoisted = [];
  for (const { name, kind } of list) {
    if (!name) continue;
    const at = body.findIndex((s) => s.type === "ExpressionStatement" && s.expression.type === "AssignmentExpression" && s.expression.operator === "=" && isId(s.expression.left, name));
    const early = body.slice(0, Math.max(at, 0)).some((s) => s.type !== "FunctionDeclaration" && !functionValue(s) && mentions(s, name));
    if (at < 0 || early) { hoisted.push(t.variableDeclaration("let", [t.variableDeclarator(t.identifier(name))])); continue; }
    body[at] = t.variableDeclaration(kind, [t.variableDeclarator(t.identifier(name), body[at].expression.right)]);
  }
  return [...hoisted, ...body];
}

const functionValue = (s) => s.type === "VariableDeclaration" && s.declarations.every((d) => t.isFunction(d.init));
