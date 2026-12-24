/**
 * Compilers that virtualize a file function by function leave its outline in
 * place: every body becomes one call of the interpreter,
 *
 *   function add(...args) { return run("k3f", args, scope, this); }
 *
 * where `scope` offers the variables of the file through accessors. Each of
 * those calls is a program of its own for the lifter; the bodies go back to
 * where the calls were and the runtime can be left out once none remains.
 */
import * as t from "@babel/types";
import { createRequire } from "module";

const require = createRequire(import.meta.url);
const parser = require("@babel/parser");
const generate = require("@babel/generator").default;

export const MARK = { args: "pe$args", scope: "pe$scope", self: "pe$this" };

const isId = (n, name) => n?.type === "Identifier" && (name === undefined || n.name === name);
const children = (n) => (t.VISITOR_KEYS[n.type] ?? []).flatMap((k) => (Array.isArray(n[k]) ? n[k] : [n[k]])).filter(Boolean);

function walk(n, f) { if (f(n) !== false) for (const c of children(n)) walk(c, f); }

/** nothing in here can run program code */
function inert(n) {
  let ok = true;
  walk(n, (x) => { if (/^(Call|New|OptionalCall|Assignment|Update|Await|Yield|TaggedTemplate)Expression$/.test(x.type)) ok = false; return ok; });
  return ok;
}

/** `return run("id", args, scope, this)`, with `args` everything the function was given */
function entryCall(fn) {
  if (fn.generator || fn.params.length !== 1 || fn.params[0].type !== "RestElement" || !isId(fn.params[0].argument)) return null;
  if (fn.body.type !== "BlockStatement") return null;
  const last = fn.body.body.at(-1);
  if (last?.type !== "ReturnStatement") return null;
  if (!fn.body.body.slice(0, -1).every((s) => s.type === "VariableDeclaration" && inert(s))) return null;
  let call = last.argument;
  if (call?.type === "AwaitExpression") call = call.argument;
  if (call?.type !== "CallExpression" || !isId(call.callee)) return null;
  const rest = fn.params[0].argument.name;
  const roles = call.arguments.map((a) => (isId(a, rest) ? "args" : a.type === "ThisExpression" ? "self" : isId(a) ? "scope" : t.isStringLiteral(a) || t.isNumericLiteral(a) ? "id" : null));
  const once = (r) => roles.filter((x) => x === r).length;
  if (roles.includes(null) || once("args") !== 1 || once("id") < 1 || once("scope") > 1 || once("self") > 1) return null;
  const scope = roles.includes("scope") ? call.arguments[roles.indexOf("scope")].name : null;
  return { fn, call, roles, runtime: call.callee.name, scope };
}

/** `Object.defineProperty(scope, "x", {get: … return x …})` -> ["x", "x"] */
function accessor(s, scope) {
  const c = s.type === "ExpressionStatement" && s.expression;
  if (c?.type !== "CallExpression" || c.callee.type !== "MemberExpression" || !isId(c.callee.object, "Object") || !isId(c.callee.property, "defineProperty")) return null;
  const [o, key, desc] = c.arguments;
  if (!isId(o, scope) || !t.isStringLiteral(key) || desc?.type !== "ObjectExpression") return null;
  const get = desc.properties.find((p) => isId(p.key, "get"));
  const body = (get?.value ?? get)?.body?.body;
  const found = body?.length === 1 && body[0].type === "ReturnStatement" ? body[0].argument : null;
  return isId(found) ? [key.value, found.name] : null;
}

/** @returns null, or how the file is split into its runtime and the program's functions */
export function findEntries(ast) {
  const { body } = ast.program;
  const entries = [];
  for (const s of body) walk(s, (n) => {
    if (!t.isFunction(n)) return true;
    const e = entryCall(n);
    if (e) entries.push(e);
    return false;
  });
  if (!entries.length) return null;
  const { runtime, scope } = entries.find((e) => e.scope) ?? entries[0];
  const own = entries.filter((e) => e.runtime === runtime && (e.scope === scope || e.scope === null));
  const declares = (s, name) => (s.type === "FunctionDeclaration" && isId(s.id, name)) || (s.type === "VariableDeclaration" && s.declarations.some((d) => isId(d.id, name)));
  const machine = body.findIndex((s) => declares(s, runtime));
  if (machine < 0) return null;
  const at = scope === null ? -1 : body.findIndex((s) => declares(s, scope));
  if (scope !== null && at < machine) return null;
  const names = new Map();
  let end = at;
  if (at >= 0) while (end + 1 < body.length) {
    const a = accessor(body[end + 1], scope);
    if (!a) break;
    names.set(...a);
    end++;
  }
  else end = body.findIndex((s) => { let hit = false; walk(s, (n) => { if (own.some((e) => e.fn === n)) hit = true; return !hit; }); return hit; }) - 1;
  if (end < machine) return null;
  return { runtime: body.slice(0, at >= 0 ? at : end + 1), rest: body.slice(end + 1), entries: own, names };
}

/* ---------------------------------------------- calls that carry their code */

/**
 * The same idea with everything the interpreter needs in the call itself:
 *
 *   function add(a, b) { return run(decode([…]), ["x"], {get 0() { return c; }}, [a, b]); }
 *
 * An argument is known if it can be worked out from literals and the runtime.
 */
export function findInlineEntries(ast, sites) {
  // the whole file may sit in a function that runs once
  let { body } = ast.program;
  while (body.length === 1 && body[0].type === "ExpressionStatement" && body[0].expression.type === "CallExpression" && body[0].expression.callee.type === "FunctionExpression" && !body[0].expression.arguments.length) body = body[0].expression.callee.body.body;
  const declared = new Set();
  walk(ast.program, (n) => {
    if (n.type === "VariableDeclarator" || n.type === "CatchClause") Object.keys(t.getBindingIdentifiers(n.id ?? n.param ?? t.identifier("undefined"))).forEach((k) => declared.add(k));
    if (t.isFunction(n)) { n.params.forEach((p) => Object.keys(t.getBindingIdentifiers(p)).forEach((k) => declared.add(k))); if (n.id) declared.add(n.id.name); }
  });
  const top = new Map();
  for (const s of body) for (const n of Object.keys(t.getBindingIdentifiers(s, false, true))) top.set(n, s);
  const machines = new Set();
  for (const s of body) if (s.type === "FunctionDeclaration") walk(s, (n) => { if (sites.some((x) => x.loop === n)) machines.add(s.id.name); });
  if (!machines.size) return null;

  /** the statements a constant expression depends on, or null if it is none */
  const needs = (n) => {
    const out = new Set();
    let ok = true;
    walk(n, (x) => {
      if (/^(Function|Arrow|Assignment|Update|Await|Yield|This|New|TaggedTemplate|Object)/.test(x.type)) ok = false;
      if (x.type === "CallExpression" && !isId(x.callee)) ok = false;
      if (x.type === "Identifier") { if (/^(Function|Variable)Declaration$/.test(top.get(x.name)?.type)) out.add(x.name); else ok = false; }
      return ok;
    });
    return ok ? out : null;
  };
  /** `x`, or `typeof x === "undefined" ? globalThis.x : x` of a variable there is */
  const variable = (n) => {
    if (isId(n)) return declared.has(n.name) ? n.name : null;
    const { test, alternate } = n;
    return n.type === "ConditionalExpression" && isId(alternate) && declared.has(alternate.name) && test.type === "BinaryExpression" && /^===?$/.test(test.operator) &&
      test.left.type === "UnaryExpression" && test.left.operator === "typeof" && isId(test.left.argument, alternate.name) && test.right.value === "undefined" ? alternate.name : null;
  };
  /** `{get 0() { return x; }}` or `[x, y]` as key -> variable */
  const captures = (n) => {
    const names = new Map();
    if (n.type === "ArrayExpression") {
      for (const [i, e] of n.elements.entries()) {
        const v = e && variable(e);
        if (!v || top.has(v)) return null;
        names.set(String(i), v);
      }
      return names;
    }
    if (n.type !== "ObjectExpression") return null;
    for (const p of n.properties) {
      const b = p.type === "ObjectMethod" ? p.body.body : null;
      const key = p.key && !p.computed ? String(p.key.value ?? p.key.name) : null;
      const v = b?.length === 1 && b[0].type === "ReturnStatement" ? b[0].argument : null;
      if (key === null || !v || (p.kind !== "get" && p.kind !== "set")) return null;
      if (p.kind === "get") { if (!isId(v)) return null; names.set(key, v.name); }
    }
    return names;
  };

  const entries = [];
  const used = new Set();
  walk(ast.program, (fn) => {
    if (!t.isFunction(fn) || fn.generator || fn.async || fn.body.type !== "BlockStatement") return true;
    const last = fn.body.body.at(-1);
    const rest = fn.params.length === 1 && fn.params[0].type === "RestElement" && isId(fn.params[0].argument) ? fn.params[0].argument.name : null;
    if (last?.type !== "ReturnStatement" || !(rest || fn.params.every((p) => isId(p))) || !fn.body.body.slice(0, -1).every((s) => s.type === "VariableDeclaration" && inert(s))) return true;
    const call = last.argument;
    if (call?.type !== "CallExpression" || !isId(call.callee) || !machines.has(call.callee.name)) return true;
    const names = fn.params.map((p) => p.name ?? null);
    let outer = new Map();
    const deps = new Set([call.callee.name]);
    let given = 0;
    const roles = call.arguments.map((a) => {
      if (a.type === "ThisExpression") return "self";
      if (rest && isId(a, rest)) { given++; return "args"; }
      if (!rest && a.type === "ArrayExpression" && a.elements.length === names.length && a.elements.every((e, i) => isId(e, names[i])) && (names.length || a === call.arguments.at(-1))) { given++; return "list"; }
      const c = captures(a);
      if (c?.size) { outer = c; return a.type === "ArrayExpression" ? "scopes" : "scope"; }
      const d = a.type === "ObjectExpression" && !a.properties.length ? new Set() : needs(a);
      if (!d) return null;
      for (const n of d) deps.add(n);
      return "fixed";
    });
    if (roles.includes(null) || given !== 1) return true;
    for (const n of deps) used.add(n);
    entries.push({ fn, call, roles, runtime: call.callee.name, names: outer });
    return false;
  });
  if (!entries.length) return null;
  // everything those functions need in turn
  for (const n of used) {
    const own = new Set();
    walk(top.get(n), (x) => {
      if (x.type === "VariableDeclarator") Object.keys(t.getBindingIdentifiers(x.id)).forEach((k) => own.add(k));
      if (t.isFunction(x)) x.params.forEach((p) => Object.keys(t.getBindingIdentifiers(p)).forEach((k) => own.add(k)));
    });
    walk(top.get(n), (x) => { if (isId(x) && top.has(x.name) && !own.has(x.name)) used.add(x.name); });
  }
  const runtime = body.filter((s) => [...used].some((n) => top.get(n) === s));
  return { runtime, rest: body.filter((s) => !runtime.includes(s)), entries, names: new Map(), body, whole: ast.program };
}

/** a file that starts the runtime and makes one of the calls, with marks for what the caller supplies */
export function entryProgram(split, entry) {
  const args = entry.call.arguments.map((a, i) => {
    const role = entry.roles[i];
    if (role === "fixed") return generate(a).code;
    if (role === "list") return JSON.stringify([MARK.args, ...a.elements.map((_, k) => MARK.args + k)]) + ".slice(1)";
    if (role === "scopes") return JSON.stringify([MARK.scope, ...a.elements.map((_, k) => MARK.scope + k)]) + ".slice(1)";
    return role === "id" ? JSON.stringify(a.value) : MARK[role];
  });
  const tail = parser.parse(`
    var ${MARK.args} = ["${MARK.args}"], ${MARK.scope} = Object.create(null), ${MARK.self} = { ${MARK.self}: 1 };
    ${MARK.scope}.${MARK.scope} = 1;
    ${entry.runtime}(${args.join(", ")});`);
  return t.file(t.program([...split.runtime, ...tail.program.body]));
}

/** the function still has the names of its parameters */
function keepNames(params, made) {
  const names = new Map(), taken = new Set();
  const visit = (n, f, parent = null, key = null) => {
    if (n.type === "Identifier" && !(parent && (key === "property" || key === "key") && !parent.computed)) f(n);
    for (const k of t.VISITOR_KEYS[n.type] ?? []) for (const c of [].concat(n[k])) if (c) visit(c, f, n, k);
  };
  const all = [...made.params, ...made.body];
  for (const n of all) visit(n, (x) => taken.add(x.name));
  made.params.forEach((p, i) => { if (params[i] && !taken.has(params[i].name)) names.set(p.name, params[i].name); });
  for (const n of all) visit(n, (x) => { x.name = names.get(x.name) ?? x.name; });
}

/** put the lifted bodies back; the runtime goes with the last call of it */
export function rebuild(split, lifted) {
  for (const { fn, roles } of split.entries) {
    const made = lifted.get(fn);
    if (!made) continue;
    if (roles.includes("list")) keepNames(fn.params, made);
    fn.params = made.params;
    fn.body = t.blockStatement(made.body);
  }
  const gone = new Set();
  for (const s of split.runtime) {
    if (s.type === "FunctionDeclaration" || s.type === "ClassDeclaration") gone.add(s.id.name);
    if (s.type === "VariableDeclaration") for (const d of s.declarations) for (const n of Object.keys(t.getBindingIdentifiers(d.id))) gone.add(n);
  }
  let needed = lifted.size < split.entries.length;
  for (const s of split.rest) walk(s, (n) => { if (isId(n) && gone.has(n.name)) needed = true; return !needed; });
  if (needed) return null;
  if (!split.body) return t.program(split.rest);
  split.body.splice(0, split.body.length, ...split.rest);
  return split.whole;
}
