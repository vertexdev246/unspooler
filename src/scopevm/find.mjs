/**
 * Recognises a stack VM that keeps variables in a chain of scope objects:
 *
 *   let s=[{__proto__:null,this:globalThis}], k=[], j=[], p=0, z=[];
 *   do { if(!(p<END))break; const r=<fetch p++>; try { switch(<opcode>) {…} } catch(E) {…} } while(1)
 *
 * Everything is found by the job it does. Names, opcode numbers, record keys
 * and the bytecode encoding differ from build to build.
 */
import * as t from "@babel/types";

export class VmError extends Error {}

const isFn = (n) => /^(FunctionDeclaration|FunctionExpression|ArrowFunctionExpression|ObjectMethod|ClassMethod)$/.test(n.type);
const isLoop = (n) => n.type === "ForStatement" || n.type === "WhileStatement" || n.type === "DoWhileStatement";

/** pre-order walk; `fn` returns false to skip a subtree */
export function visit(node, fn) {
  if (!node || typeof node.type !== "string" || fn(node) === false) return;
  for (const key of t.VISITOR_KEYS[node.type] ?? []) {
    const v = node[key];
    if (Array.isArray(v)) for (const x of v) visit(x, fn);
    else visit(v, fn);
  }
}

export function some(node, test) {
  let hit = false;
  visit(node, (n) => {
    if (!hit && test(n)) hit = true;
    return !hit;
  });
  return hit;
}

export const isId = (n, name) => n?.type === "Identifier" && (name === undefined || n.name === name);
export const isMember = (n, object, property) =>
  n?.type === "MemberExpression" && isId(n.object, object) && (n.computed ? n.property.value === property : n.property.name === property);

const bound = (p, out) => {
  if (!p) return;
  if (p.type === "Identifier") out.add(p.name);
  else if (p.type === "AssignmentPattern") bound(p.left, out);
  else if (p.type === "RestElement") bound(p.argument, out);
  else if (p.type === "ArrayPattern") p.elements.forEach((e) => bound(e, out));
  else if (p.type === "ObjectPattern") p.properties.forEach((e) => bound(e.type === "RestElement" ? e : e.value, out));
};

/** free identifiers of `node`: those it does not declare itself */
export function names(node) {
  const out = new Set();
  const go = (n, scope) => {
    if (!n || typeof n.type !== "string") return;
    if (n.type === "Identifier") { if (!scope.some((s) => s.has(n.name))) out.add(n.name); return; }
    const own = new Set();
    const declare = (list) => {
      for (const s of list) {
        if (s?.type === "VariableDeclaration") s.declarations.forEach((d) => bound(d.id, own));
        else if (s?.type === "FunctionDeclaration") own.add(s.id.name);
      }
    };
    if (isFn(n)) {
      n.params.forEach((p) => bound(p, own));
      if (n.type === "FunctionExpression" && n.id) own.add(n.id.name);
    } else if (n.type === "BlockStatement") declare(n.body);
    else if (n.type === "SwitchStatement") n.cases.forEach((c) => declare(c.consequent));
    else if (n.type === "ForStatement") declare([n.init]);
    else if (n.type === "ForInStatement" || n.type === "ForOfStatement") declare([n.left]);
    else if (n.type === "CatchClause") bound(n.param, own);
    const inner = own.size ? [...scope, own] : scope;
    for (const key of t.VISITOR_KEYS[n.type] ?? []) {
      if ((key === "property" || key === "key") && !n.computed) continue;
      for (const x of Array.isArray(n[key]) ? n[key] : [n[key]]) go(x, inner);
    }
  };
  go(node, []);
  return out;
}

/** loop -> {pc, end, fetch, op, cases, param, handler}, or null */
function dispatchLoop(loop) {
  const body = loop.body.type === "BlockStatement" ? loop.body.body : [loop.body];
  const at = body.findIndex((s) => s.type === "TryStatement" && s.handler);
  if (at < 0) return null;
  const guarded = body[at].block.body;
  const sw = guarded.find((s) => s.type === "SwitchStatement");
  if (!sw || guarded.some((s) => s !== sw && s.type !== "EmptyStatement")) return null;
  let pc = null, end = null;
  const fetch = [];
  const limit = (n) => {
    visit(n, (m) => {
      if (m.type === "BinaryExpression" && m.operator === "<" && isId(m.left)) end = { pc: m.left.name, node: m.right };
      return true;
    });
  };
  if (loop.test) limit(loop.test);
  for (const s of body.slice(0, at)) {
    if (s.type === "VariableDeclaration") {
      fetch.push(s);
      visit(s, (n) => {
        if (n.type === "UpdateExpression" && n.operator === "++" && isId(n.argument)) pc = n.argument.name;
        return !isFn(n);
      });
    } else if (s.type === "IfStatement" && s.consequent.type !== "BlockStatement" ? s.consequent.type === "BreakStatement" : s.consequent?.body?.[0]?.type === "BreakStatement") limit(s.test);
    else if (s.type !== "EmptyStatement") return null;
  }
  if (!pc || !end || end.pc !== pc) return null;
  if (body.slice(at + 1).some((s) => s.type !== "EmptyStatement")) return null;
  return { node: loop, pc, end: end.node, fetch, op: sw.discriminant, cases: sw.cases, param: body[at].handler.param, handler: body[at].handler.body.body };
}

/** record keys of a VM function, read off the helper that calls one */
function callHelper(fn, state) {
  let apply = null, params = null, rest = null, address = null;
  visit(fn.body, (n) => {
    if (n.type === "CallExpression" && isMember(n.callee, "Reflect", "apply")) apply ||= n;
    if (n.type === "CallExpression" && n.callee.type === "MemberExpression" && n.callee.property.name === "forEach" && n.callee.object.type === "MemberExpression") {
      const m = n.callee.object;
      if (m.computed ? m.property.type === "StringLiteral" : true) params ||= m.computed ? m.property.value : m.property.name;
    }
    if (n.type === "AssignmentExpression" && n.left.type === "MemberExpression" && n.left.computed && n.left.property.type === "MemberExpression" &&
      n.right.type === "CallExpression" && n.right.callee.property?.name === "slice") rest = n.left.property.property.name ?? n.left.property.property.value;
    if (n.type === "AssignmentExpression" && isId(n.left, state.pc)) address = n.right;
    return true;
  });
  if (!apply || !params || !address || fn.params.some((p) => p.type !== "Identifier")) return null;
  const order = fn.params.map((p) => p.name);
  const used = names(apply.arguments[2]);
  return {
    fn: order.indexOf(apply.arguments[0].name),
    self: order.indexOf(apply.arguments[1].name),
    args: order.findIndex((n) => used.has(n)),
    record: { params, rest, address, param: order[order.indexOf(apply.arguments[0].name)] },
  };
}

function classifyHelper(fn, state, stateful) {
  const body = fn.body;
  const list = body.type === "BlockStatement" ? body.body : [t.returnStatement(body)];
  const P = fn.params.map((p) => p.name);
  const last = list[list.length - 1];
  const returned = last?.type === "ReturnStatement" ? last.argument : null;
  if (stateful) return "inline";
  // (v) => isVmFunction(v) ? host wrapper : v
  if (P.length === 1 && returned?.type === "ConditionalExpression" && isId(returned.alternate, P[0])) return "identity";
  if (P.length === 2 && returned?.type === "MemberExpression" && returned.computed && isId(returned.object, P[0]) && isId(returned.property, P[1])) return "get";
  const isWrite = (n) => n.type === "AssignmentExpression" && n.operator === "=" && n.left.type === "MemberExpression" && n.left.computed &&
    isId(n.left.object, P[0]) && isId(n.left.property, P[1]) && isId(n.right, P[2]);
  if (P.length === 3 && some(body, isWrite)) return "set";
  return "runtime";
}

/**
 * @returns {null | {statement, main, setup, loop, state, helpers, call}}
 */
export function findScopeVm(ast) {
  let found = null;
  for (const statement of ast.program.body) {
    visit(statement, (n) => {
      if (found) return false;
      if (!isFn(n) || n.body.type !== "BlockStatement") return true;
      const at = n.body.body.findIndex((s) => isLoop(s) && dispatchLoop(s));
      if (at < 0) return true;
      found = describe(statement, n, at);
      return !found;
    });
    if (found) break;
  }
  return found;
}

function describe(statement, main, at) {
  const body = main.body.body;
  const loop = dispatchLoop(body[at]);
  const setup = [...body.slice(0, at), ...body.slice(at + 1).filter((s) => s.type === "FunctionDeclaration")];
  const functions = new Map(), arrays = new Map();
  for (const s of setup) {
    if (s.type === "FunctionDeclaration") functions.set(s.id.name, s);
    if (s.type !== "VariableDeclaration") continue;
    for (const d of s.declarations) {
      if (!isId(d.id)) continue;
      let init = d.init;
      // (function(){'use strict'; return v=>…})()
      if (init?.type === "CallExpression" && isFn(init.callee) && !init.arguments.length) {
        const inner = init.callee.body.body?.find((x) => x.type === "ReturnStatement")?.argument;
        if (inner) init = inner;
      }
      if (init && isFn(init)) functions.set(d.id.name, init);
      if (s.kind !== "const" && init?.type === "ArrayExpression") arrays.set(d.id.name, init);
    }
  }
  const state = { pc: loop.pc };
  // scope chain: starts out holding the global scope object
  state.scopes = [...arrays].find(([, a]) => a.elements.length === 1 && a.elements[0]?.type === "ObjectExpression")?.[0];
  // exception handlers: what the catch clause looks at first
  const first = loop.handler[0]?.declarations?.[0]?.init;
  state.tries = first?.type === "MemberExpression" && isId(first.object) ? first.object.name : undefined;
  const empty = [...arrays].filter(([, a]) => !a.elements.length).map(([n]) => n).filter((n) => n !== state.tries);
  for (const fn of functions.values()) {
    if (fn.params.length === 0 && !state.values) state.values = empty.find((n) => names(fn.body).has(n) && some(fn.body, (x) => x.type === "ReturnStatement"));
  }
  state.frames = empty.find((n) => n !== state.values && [...functions.values()].some((fn) => fn.params.length >= 2 &&
    some(fn.body, (x) => x.type === "CallExpression" && isMember(x.callee, n, "push") && x.arguments[0]?.type === "ArrayExpression" && names(x).has(state.pc))));
  if (!state.scopes || !state.tries || !state.values || !state.frames) return null;

  // helpers that touch the machine state, directly or through each other
  // (a nested interpreter shadows the state with its own and does not count)
  const own = new Set(Object.values(state));
  const uses = new Map();
  for (const [name, fn] of functions) uses.set(name, names(fn));
  const helpers = new Map();
  let call = null;
  for (const [name, fn] of functions) {
    const stateful = [...uses.get(name)].some((u) => own.has(u));
    const c = stateful ? callHelper(fn, state) : null;
    if (c && uses.get(name).has(state.frames)) {
      call ||= { name, ...c };
      helpers.set(name, { role: "call", node: fn, ...c });
    } else helpers.set(name, { role: classifyHelper(fn, state, stateful), node: fn });
  }
  if (!call) return null;
  return { statement, main, setup, loop, state, helpers, call };
}
