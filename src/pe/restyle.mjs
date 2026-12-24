/** Statement-level rewrites towards how people write; none changes what runs. */
import * as t from "@babel/types";
import { foldExits, restoreForOf } from "./forof.mjs";

const isId = (n, name) => n?.type === "Identifier" && (name === undefined || n.name === name);
const children = (n) => (t.VISITOR_KEYS[n.type] ?? []).flatMap((k) => (Array.isArray(n[k]) ? n[k] : [n[k]])).filter(Boolean);

function walk(n, f) { f(n); for (const c of children(n)) walk(c, f); }
function lists(n, f) {
  for (const c of children(n)) lists(c, f);
  if (n.type === "BlockStatement" || n.type === "Program") f(n.body, n);
  if (n.type === "SwitchCase") f(n.consequent, n);
}

const LEAVES = new Set(["ReturnStatement", "ThrowStatement", "BreakStatement", "ContinueStatement"]);
const leaves = (s) => !!s && (LEAVES.has(s.type) || (s.type === "BlockStatement" && leaves(s.body.at(-1))) || (s.type === "IfStatement" && !!s.alternate && leaves(s.consequent) && leaves(s.alternate)));
const bodyOf = (s) => (s.type === "BlockStatement" ? s.body : [s]);

function negate(e) {
  if (e.type === "UnaryExpression" && e.operator === "!") return e.argument;
  const flip = { "===": "!==", "!==": "===", "==": "!=", "!=": "==" };
  if (e.type === "BinaryExpression" && flip[e.operator]) return t.binaryExpression(flip[e.operator], e.left, e.right);
  return t.unaryExpression("!", e);
}

export function restyle(body) {
  const root = t.program(body);
  foldExits(root);
  restoreForOf(root);
  freshVariables(root);
  // `x = +x + 1` -> `x++`
  walk(root, (n) => {
    for (const k of ["expression", "update"]) {
      const e = n[k];
      if (e?.type !== "AssignmentExpression" || !isId(e.left)) continue;
      const r = e.right;
      if (e.operator === "=" && r.type === "BinaryExpression" && /^[+-]$/.test(r.operator) && r.right.type === "NumericLiteral" && r.right.value === 1 &&
        r.left.type === "UnaryExpression" && r.left.operator === "+" && isId(r.left.argument, e.left.name)) n[k] = t.updateExpression(r.operator + r.operator, e.left);
    }
  });
  lists(root, (list) => {
    for (let i = 0; i < list.length; i++) {
      const s = list[i];
      if (s.type === "IfStatement" && s.alternate && leaves(s.consequent)) {
        list.splice(i + 1, 0, ...bodyOf(s.alternate));
        s.alternate = null;
      } else if (s.type === "IfStatement" && s.alternate && leaves(s.alternate) && bodyOf(s.alternate).length === 1 && bodyOf(s.consequent).length > 1) {
        const rest = bodyOf(s.consequent);
        s.test = negate(s.test);
        s.consequent = s.alternate;
        s.alternate = null;
        list.splice(i + 1, 0, ...rest);
      }
    }
  });
  // `if (T) for (;;) { …; if (!T) break; }` -> `while (T) { … }`
  lists(root, (list) => {
    list.forEach((s, i) => {
      if (s.type !== "IfStatement" || s.alternate) return;
      const only = bodyOf(s.consequent);
      const loop = only.length === 1 && only[0];
      if (!loop || loop.type !== "ForStatement" || loop.init || loop.test || loop.update || loop.body.type !== "BlockStatement") return;
      const last = loop.body.body.at(-1);
      if (last?.type !== "IfStatement" || last.alternate) return;
      const out = bodyOf(last.consequent);
      if (out.length !== 1 || out[0].type !== "BreakStatement" || out[0].label || !t.isNodesEquivalent(negate(last.test), s.test) || jumps(loop.body)) return;
      loop.body.body.pop();
      list[i] = t.whileStatement(s.test, loop.body);
    });
  });
  // `var x = undefined` outside loops
  walk(root, (n) => {
    if (n.type !== "Program" && !(t.isFunction(n) && n.body.type === "BlockStatement")) return;
    for (const s of n.type === "Program" ? n.body : n.body.body) if (s.type === "VariableDeclaration") for (const d of s.declarations) if (isId(d.init, "undefined")) d.init = null;
  });
  return root.body;
}

/** does `continue` appear in this loop body? */
function jumps(n) {
  if (n.type === "ContinueStatement") return true;
  if (t.isFunction(n)) return false;
  return children(n).some(jumps);
}

/**
 * A variable that every round of a loop sets anew, and that functions made in
 * the loop refer to, is one variable per round: `let x = …` in the loop.
 */
function freshVariables(root) {
  const isLoop = (n) => /^(For|While|DoWhile|ForIn|ForOf)Statement$/.test(n.type);
  const mentions = (n, name) => { let c = 0; walk(n, (x) => { if (isId(x, name)) c++; }); return c; };
  const inFunction = (n, name) => { let hit = false; walk(n, (x) => { if (t.isFunction(x) && mentions(x, name)) hit = true; }); return hit; };
  lists(root, (list, holder) => {
    for (const s of list) {
      if (s.type !== "VariableDeclaration" || s.kind !== "var") continue;
      s.declarations = s.declarations.filter((d) => {
        if (d.init || !isId(d.id)) return true;
        const { name } = d.id;
        let place = null;
        walk(holder, (n) => { if (isLoop(n) && n.body.type === "BlockStatement" && mentions(n.body, name) === mentions(holder, name) - 1) place = n.body.body; });
        const at = place?.findIndex((x) => mentions(x, name)) ?? -1;
        const e = at >= 0 && place[at].type === "ExpressionStatement" && place[at].expression;
        if (!e || e.type !== "AssignmentExpression" || e.operator !== "=" || !isId(e.left, name) || mentions(e.right, name) || !place.some((x) => inFunction(x, name))) return true;
        place[at] = t.variableDeclaration("let", [t.variableDeclarator(e.left, e.right)]);
        return false;
      });
    }
    for (let i = list.length - 1; i >= 0; i--) if (list[i].type === "VariableDeclaration" && !list[i].declarations.length) list.splice(i, 1);
  });
}
