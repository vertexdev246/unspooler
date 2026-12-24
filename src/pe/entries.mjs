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

const parser = createRequire(import.meta.url)("@babel/parser");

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

/** a file that starts the runtime and makes one of the calls, with marks for what the caller supplies */
export function entryProgram(split, entry) {
  const args = entry.call.arguments.map((a, i) => (entry.roles[i] === "id" ? JSON.stringify(a.value) : MARK[entry.roles[i]]));
  const tail = parser.parse(`
    var ${MARK.args} = ["${MARK.args}"], ${MARK.scope} = Object.create(null), ${MARK.self} = { ${MARK.self}: 1 };
    ${MARK.scope}.${MARK.scope} = 1;
    ${entry.runtime}(${args.join(", ")});`);
  return t.file(t.program([...split.runtime, ...tail.program.body]));
}

/** put the lifted bodies back; the runtime goes with the last call of it */
export function rebuild(split, lifted) {
  for (const { fn } of split.entries) {
    const made = lifted.get(fn);
    if (!made) continue;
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
  return needed ? null : t.program(split.rest);
}
