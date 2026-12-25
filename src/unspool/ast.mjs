/** Small AST helpers shared by the generic unspooling techniques. */
import * as t from "@babel/types";
import { parse, generate, traverse } from "../deobf.mjs";

export { t, parse, generate, traverse };

/** builtins a "pure" snippet may use; nothing here does I/O or reads the clock */
export const SAFE_GLOBALS = new Set([
  "String", "Array", "Object", "Number", "Boolean", "Math", "JSON", "RegExp", "Symbol", "Map", "Set", "Error", "TypeError",
  "parseInt", "parseFloat", "isNaN", "isFinite", "atob", "btoa", "decodeURIComponent", "decodeURI", "encodeURIComponent",
  "encodeURI", "unescape", "escape", "undefined", "NaN", "Infinity", "Uint8Array", "Uint16Array", "Uint32Array", "Int8Array",
  "Int32Array", "TextDecoder", "TextEncoder", "arguments",
]);

const crawled = new WeakMap();
/**
 * Program path with up-to-date scope information. Cached per AST: a technique
 * that found nothing left the tree alone, so the next one reuses the crawl;
 * pass `fresh` after mutating.
 */
export function programPath(ast, fresh = false) {
  if (!fresh && crawled.has(ast)) return crawled.get(ast);
  let out = null;
  traverse(ast, {
    Program(p) {
      p.scope.crawl();
      out = p;
      p.stop();
    },
  });
  crawled.set(ast, out);
  return out;
}

export const isLiteralNode = (n) =>
  !!n &&
  (t.isStringLiteral(n) || t.isNumericLiteral(n) || t.isBooleanLiteral(n) || t.isNullLiteral(n) ||
    (t.isUnaryExpression(n) && (n.operator === "-" || n.operator === "!") && t.isNumericLiteral(n.argument)));

/** node for a primitive / flat array returned by the sandbox ([type, value]) */
export function resultNode([type, value]) {
  switch (type) {
    case "s": return t.stringLiteral(value);
    case "b": return t.booleanLiteral(value);
    case "z": return t.nullLiteral();
    case "u": return t.unaryExpression("void", t.numericLiteral(0));
    case "n": {
      if (value === "-0") return t.unaryExpression("-", t.numericLiteral(0));
      const n = Number(value);
      if (!Number.isFinite(n)) return null;
      return n < 0 ? t.unaryExpression("-", t.numericLiteral(-n)) : t.numericLiteral(n);
    }
    case "a": return t.arrayExpression(value.map((v) => resultNode(typeof v === "string" ? ["s", v] : ["n", String(v)])));
    default: return null;
  }
}

/** JS truthiness of a literal-only test, or null when it is not one */
export function literalTruth(n) {
  if (t.isStringLiteral(n) || t.isNumericLiteral(n) || t.isBooleanLiteral(n)) return !!n.value;
  if (t.isNullLiteral(n)) return false;
  if (t.isArrayExpression(n) && !n.elements.length) return true;
  if (t.isObjectExpression(n) && !n.properties.length) return true;
  if (t.isUnaryExpression(n) && n.operator === "!") {
    const v = literalTruth(n.argument);
    return v === null ? null : !v;
  }
  if (t.isUnaryExpression(n) && n.operator === "-" && t.isNumericLiteral(n.argument)) return !!n.argument.value;
  return null;
}

/** does this subtree use only names it declares itself, plus safe builtins? */
export function isSelfContained(path, extraAllowed = null, extraGlobals = null) {
  let ok = true;
  const root = path.node;
  const inside = (b) => {
    for (let p = b.path; p; p = p.parentPath) if (p.node === root) return true;
    return false;
  };
  const check = (p) => {
    const name = p.node.name;
    const b = p.scope.getBinding(name);
    if (!b && name === "arguments") {
      // whose arguments? only those of a function in here are known
      if (!p.findParent((q) => q.isFunction() && !q.isArrowFunctionExpression() && inSubtree(q, root))) (ok = false), p.stop();
    } else if (b) {
      if (!inside(b) && !extraAllowed?.has(b)) (ok = false), p.stop();
    } else if (!SAFE_GLOBALS.has(name) && !extraGlobals?.has(name)) (ok = false), p.stop();
  };
  const visitor = {
    ReferencedIdentifier: check,
    "AssignmentExpression|UpdateExpression"(p) {
      const target = p.node.left || p.node.argument;
      if (t.isIdentifier(target)) {
        const b = p.scope.getBinding(target.name);
        if (!b || (!inside(b) && !extraAllowed?.has(b))) (ok = false), p.stop();
      }
    },
    MemberExpression(p) {
      const { object, property, computed } = p.node;
      if (t.isIdentifier(object, { name: "Math" }) && !p.scope.getBinding("Math") && (property.name === "random" || (computed && property.value === "random"))) (ok = false), p.stop();
    },
    "ThisExpression|AwaitExpression|YieldExpression|MetaProperty|DebuggerStatement"(p) {
      // `this` inside a nested ordinary function is that function's own
      if (p.isThisExpression() && p.findParent((q) => q.isFunction() && !q.isArrowFunctionExpression() && inSubtree(q, root))) return;
      ok = false;
      p.stop();
    },
  };
  if (path.isReferencedIdentifier()) check(path);
  if (ok) path.traverse(visitor);
  return ok;
}

function inSubtree(path, root) {
  for (let p = path; p; p = p.parentPath) if (p.node === root) return true;
  return false;
}
