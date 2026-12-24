/**
 * Undoes the merging of a whole program into one function:
 *
 *   function run(at) {
 *     var f = arguments;
 *     while (true) switch (at) {
 *       case 71: var s = []; s[0] = bind(run, 12, s, f[1]); at = 90; break;
 *       case 12: return f[1][0] + f[2];
 *       …
 *
 * Every number that `run` is started with is a function of the original. Its
 * statements are found by following the state from there, its scope arrays
 * become variables, and it goes back to where it was created. What the helpers
 * around it do (bind, slice) is found out by calling them.
 */
import { t, generate, programPath, isLiteralNode, resultNode } from "./ast.mjs";
import { evaluateBatch } from "./sandbox.mjs";
import { closureOf } from "./decoders.mjs";
import { runMachine, evaluate, NotAMachine } from "./flow.mjs";
import { StructureError } from "../vm/structure.mjs";

const MAX_FUNCTIONS = 5000;
const isId = (n, name) => n?.type === "Identifier" && n.name === name;
const listOf = (s) => (s?.type === "BlockStatement" ? s.body : s ? [s] : []);

let serial = 0;
const fresh = () => `_0x${(++serial + 0xa000).toString(16)}`;

/** rebuild a tree bottom-up; `f` may return a replacement */
function rewrite(n, f, parent = null, key = null) {
  const early = f(n, parent, key);
  if (early) return early;
  for (const k of t.VISITOR_KEYS[n.type] ?? []) {
    if (Array.isArray(n[k])) n[k] = n[k].map((c) => (c ? rewrite(c, f, n, k) : c));
    else if (n[k]) n[k] = rewrite(n[k], f, n, k);
  }
  return n;
}
const isName = (parent, key) => parent && (((parent.type === "MemberExpression" || parent.type === "ObjectProperty" || parent.type === "ObjectMethod" || parent.type === "ClassMethod") && (key === "property" || key === "key") && !parent.computed) || key === "label");

const BINDS = (f) => `(function () {
  var o = {}, got = null, back = {};
  var t = function () { got = [this].concat(Array.prototype.slice.call(arguments)); return back; };
  var r = ${f}(t, 7, "x").call(o, 8, "y");
  if (r !== back || got.length !== 5 || got[0] !== o || got.slice(1).join() !== "7,x,8,y") return false;
  got = null; ${f}(t, 9).call(o);
  return got.length === 2 && got[1] === 9;
})()`;
const SLICES = (f) => `(function () {
  var g = function () { return ${f}(arguments, 2); }, h = function () { return ${f}(arguments, 1); };
  return Array.isArray(g(1, 2, 3, 4)) && g(1, 2, 3, 4).join() === "3,4" && h(5, 6).join() === "6" && g(1).length === 0;
})()`;

/** `switch` on the first parameter, in a loop, possibly in a `try` that passes everything on */
function machineOf(fn) {
  const [state] = fn.params;
  if (state?.type !== "Identifier" || fn.async || fn.generator) return null;
  const loops = fn.body.body.filter((s) => s.type === "WhileStatement" || s.type === "ForStatement");
  if (loops.length !== 1) return null;
  const [loop] = loops;
  if (loop.init || loop.update || (loop.test && evaluate(loop.test) !== true && evaluate(loop.test) !== 1)) return null;
  const before = fn.body.body.slice(0, fn.body.body.indexOf(loop));
  if (!before.every((s) => s.type === "VariableDeclaration" && s.declarations.every((d) => !d.init))) return null;
  let body = listOf(loop.body);
  if (body.length === 1 && body[0].type === "TryStatement") {
    const [{ block, handler, finalizer }] = body;
    if (finalizer || !passesOn(handler)) return null;
    body = block.body;
  }
  const sw = body.filter((s) => s.type === "SwitchStatement" && isId(s.discriminant, state.name));
  if (sw.length !== 1 || body.length !== 1 || sw[0].cases.length < 2) return null;
  return { state: state.name, body };
}

/** a handler that throws what it caught again, whatever the state */
function passesOn(handler) {
  const list = handler?.body.body ?? [];
  const last = list.at(-1);
  const throws = (s) => s?.type === "ThrowStatement" && isId(s.argument, handler.param?.name);
  if (!list.slice(0, -1).every((s) => s.type === "ExpressionStatement" && s.expression.type === "AssignmentExpression" && s.expression.left.type === "Identifier" && isLiteralNode(s.expression.right))) return false;
  return throws(last) || (last?.type === "SwitchStatement" && last.cases.length === 1 && !last.cases[0].test && throws(last.cases[0].consequent[0]));
}

export function splitDispatchers(ast, { QuickJS }) {
  const root = programPath(ast, true);
  const found = [];
  root.traverse({
    FunctionDeclaration(p) {
      const machine = machineOf(p.node);
      if (machine) found.push({ p, machine });
    },
  });
  const closures = new Map();
  /** what a function does, by trying it */
  const does = (binding, test) => {
    const c = binding?.path.isFunctionDeclaration() && !binding.constantViolations.length ? closureOf(binding, closures) : null;
    if (!c) return false;
    const setup = [...c.statements.values()].map((s) => generate(s.node, { comments: false })).join(";\n");
    const r = evaluateBatch(QuickJS, setup, [test(binding.identifier.name)]);
    return r?.[0]?.[0] === "b" && r[0][1];
  };
  let functions = 0;
  for (const { p, machine } of found) {
    const name = p.node.id.name;
    const self = p.parentPath.scope.getBinding(name);
    if (!self || self.constantViolations.length || !self.referencePaths.length) continue;
    // every use starts it with a known number, now or later
    const binders = new Set();
    const known = self.referencePaths.every((r) => {
      const call = r.parentPath;
      if (!call.isCallExpression()) return false;
      if (r.key === "callee") return call.node.arguments[0]?.type === "NumericLiteral";
      if (r.listKey !== "arguments" || r.key !== 0 || call.node.arguments[1]?.type !== "NumericLiteral" || call.node.callee.type !== "Identifier") return false;
      binders.add(r.scope.getBinding(call.node.callee.name));
      return true;
    });
    if (!known || ![...binders].every((b) => does(b, BINDS))) continue;
    const bind = new Set([...binders].map((b) => b.identifier.name));
    const slicers = new Map();
    const slices = (n) => {
      if (!slicers.has(n)) slicers.set(n, does(p.scope.getBinding(n), SLICES));
      return slicers.get(n);
    };
    try {
      const outside = self.referencePaths.filter((r) => !r.findParent((q) => q === p));
      const made = [];
      for (const r of outside) {
        const call = r.parentPath, direct = r.key === "callee";
        const args = call.node.arguments.slice(direct ? 1 : 2);
        const at = call.node.arguments[direct ? 0 : 1].value;
        const f = restore({ name, bind, slices, machine }, at, direct ? [] : args, 0);
        made.push([call, direct ? t.callExpression(f, args) : f]);
      }
      if (!made.length) continue;
      for (const [call, node] of made) call.replaceWith(node);
      p.remove();
      functions += made.length;
    } catch (e) {
      if (!(e instanceof NotAMachine) && !(e instanceof StructureError)) throw e;
    }
  }
  return functions ? { title: "Split a merged program into functions", why: `one function with a numbered state held the whole program; each number it is started with is a function of its own again` } : null;
}

/** the function that starts in state `at`, with its first arguments known to be `given` */
function restore(d, at, given, depth) {
  if (depth > 200 || serial > MAX_FUNCTIONS * 20) throw new NotAMachine("functions contain each other");
  const r = runMachine({ name: d.machine.state, start: at, body: d.machine.body });
  if (r.functions.length) throw new NotAMachine("a function is declared in a state");
  const body = r.stmts.map((s) => t.cloneNode(s, true));
  const holder = t.blockStatement(body);

  // `f = arguments`, `rest = slice(arguments, n)`; names of this function's own variables
  const lists = new Set(), rests = new Map(), own = new Map();
  t.traverseFast(holder, (n) => {
    if (n.type !== "VariableDeclaration") return;
    for (const v of n.declarations) for (const k of Object.keys(t.getBindingIdentifiers(v.id))) if (!own.has(k)) own.set(k, fresh());
  });
  const strip = (list) => {
    for (let i = 0; i < list.length; i++) {
      const s = list[i];
      if (s.type !== "VariableDeclaration") continue;
      s.declarations = s.declarations.filter((v) => {
        if (isId(v.init, "arguments") && v.id.type === "Identifier") { lists.add(v.id.name); return false; }
        const c = v.init;
        if (c?.type === "CallExpression" && c.callee.type === "Identifier" && isId(c.arguments[0], "arguments") && c.arguments[1]?.type === "NumericLiteral" && d.slices(c.callee.name)) { rests.set(v.id.name, c.arguments[1].value - 1); return false; }
        return true;
      });
      if (!s.declarations.length) list.splice(i--, 1);
    }
  };
  strip(body);
  // all further arguments are kept as a list if the function hands that list on
  let rest = null;
  (function look(n, parent, key) {
    if (n.type === "Identifier" && rests.has(n.name) && !isName(parent, key) && !(parent.type === "MemberExpression" && key === "object" && parent.property.type === "NumericLiteral")) rest = own.get(n.name);
    for (const k of t.VISITOR_KEYS[n.type] ?? []) for (const c of [].concat(n[k])) if (c) look(c, n, k);
  })(holder, null, null);
  const params = [];
  const param = (i) => {
    if (rest) return t.memberExpression(t.identifier(rest), t.numericLiteral(i), true);
    while (params.length <= i) params.push(fresh());
    return t.identifier(params[i]);
  };
  const shadow = [];
  const visit = (n, parent, key) => {
    if (n.type === "MemberExpression" && n.computed && n.object.type === "Identifier" && lists.has(n.object.name)) {
      const i = n.property.type === "NumericLiteral" ? n.property.value : -1;
      if (i < 1) throw new NotAMachine("arguments are used by a computed index");
      return i <= given.length ? t.cloneNode(given[i - 1], true) : param(i - 1 - given.length);
    }
    if (n.type === "MemberExpression" && n.computed && n.object.type === "Identifier" && rests.has(n.object.name) && n.property.type === "NumericLiteral" && rests.get(n.object.name) >= given.length)
      return param(rests.get(n.object.name) - given.length + n.property.value);
    if (n.type === "Identifier" && !isName(parent, key)) {
      if (n.name === "arguments" || lists.has(n.name)) throw new NotAMachine("arguments are passed on");
      if (rests.has(n.name)) {
        if (rests.get(n.name) !== given.length) throw new NotAMachine("arguments are passed on");
        return t.identifier(rest);
      }
      if (n.name === d.machine.state) throw new NotAMachine("the state is used as a value");
      return own.has(n.name) ? t.identifier(own.get(n.name)) : null;
    }
    if (n.type === "CallExpression" && n.callee.type === "Identifier") {
      if (d.bind.has(n.callee.name) && isId(n.arguments[0], d.name)) {
        const args = n.arguments.slice(2).map((a) => rewrite(a, visit, n, "arguments"));
        return restore(d, n.arguments[1].value, args, depth + 1);
      }
      if (n.callee.name === d.name) {
        const args = n.arguments.slice(1).map((a) => rewrite(a, visit, n, "arguments"));
        return t.callExpression(restore(d, n.arguments[0].value, [], depth + 1), args);
      }
    }
    if (t.isFunction(n)) shadow.push(n);
    return null;
  };
  rewrite(holder, visit);
  if (body.at(-1)?.type === "ReturnStatement" && !body.at(-1).argument) body.pop();
  return t.functionExpression(null, rest ? [t.restElement(t.identifier(rest))] : params.map((x) => t.identifier(x)), holder);
}

/* --------------------------------------------------- arrays as scopes */

/** `var s = []; s[0] = 1; s[1] = s[0]` as variables of their own */
export function splitScopeArrays(ast, { evidence, isMachineName }) {
  if (!evidence) return null;
  let arrays = 0, variables = 0;
  programPath(ast, true).traverse({
    VariableDeclarator(p) {
      const { id, init } = p.node;
      if (id.type !== "Identifier" || !isMachineName(id.name) || init?.type !== "ArrayExpression" || init.elements.length) return;
      const list = p.parentPath.container;
      if (!Array.isArray(list) || p.parent.declarations.length !== 1) return;
      const b = p.scope.getBinding(id.name);
      if (!b || b.constantViolations.length || !b.referencePaths.length) return;
      const uses = b.referencePaths.map((r) => (r.key === "object" && r.parentPath.isMemberExpression() && r.parent.computed && r.parent.property.type === "NumericLiteral" && Number.isInteger(r.parent.property.value) ? r.parentPath : null));
      if (uses.includes(null) || uses.some((u) => u.parentPath.isUnaryExpression({ operator: "delete" }))) return;
      // called as a method, `this` would have been the array
      const names = new Map();
      for (const u of uses) {
        const i = u.node.property.value;
        if (!names.has(i)) names.set(i, fresh());
      }
      for (const u of uses) u.replaceWith(t.identifier(names.get(u.node.property.value)));
      const order = [...names].sort((x, y) => x[0] - y[0]);
      list.splice(list.indexOf(p.parent), 1, t.variableDeclaration("let", order.map(([, n]) => t.variableDeclarator(t.identifier(n)))));
      arrays++;
      variables += names.size;
      p.skip();
    },
  });
  return arrays ? { title: "Turn scope arrays into variables", why: `${variables} variable(s) were kept in ${arrays} array(s) at fixed positions` } : null;
}

/* ------------------------------------------- objects built by a function */

/**
 * `make("k", [3, 17, …], [a, b])` as `{name: a, size: b}`: the function is run
 * with stand-ins for the values, which shows where each of them ends up.
 */
export function inlineObjectMakers(ast, { QuickJS, evidence }) {
  if (!evidence) return null;
  const root = programPath(ast, true);
  const closures = new Map(), setup = new Map(), sites = [];
  const constant = (n) => isLiteralNode(n) || (n.type === "ArrayExpression" && n.elements.every((e) => e && constant(e)));
  root.traverse({
    CallExpression(p) {
      const { callee, arguments: args } = p.node;
      if (callee.type !== "Identifier" || args.length < 2) return;
      const values = args.at(-1);
      if (values.type !== "ArrayExpression" || !values.elements.every((e) => e && e.type !== "SpreadElement") || !args.slice(0, -1).every(constant) || args.slice(0, -1).every(isLiteralNode)) return;
      const b = p.scope.getBinding(callee.name);
      const c = b?.path.isFunctionDeclaration() && !b.constantViolations.length ? closureOf(b, closures) : null;
      if (!c) return;
      for (const [node, path] of c.statements) setup.set(node, path);
      const shown = args.slice(0, -1).map((a) => generate(a, { compact: true })).join(", ");
      sites.push({ p, values: values.elements, test: `(function () {
        var v = [${values.elements.map((_, i) => `{i:${i}}`).join()}], o = ${callee.name}(${shown}, v);
        if (!o || Object.getPrototypeOf(o) !== Object.prototype || Array.isArray(o)) return null;
        return JSON.stringify(Object.getOwnPropertyNames(o).map(function (k) { return [k, v.indexOf(o[k])]; }));
      })()` });
    },
  });
  if (!sites.length) return null;
  const code = [...setup.values()].sort((a, b) => a.node.start - b.node.start).map((p) => generate(p.node, { comments: false })).join(";\n");
  const results = evaluateBatch(QuickJS, code, sites.map((s) => s.test));
  if (!results) return null;
  let count = 0;
  for (let i = sites.length - 1; i >= 0; i--) {
    if (results[i]?.[0] !== "s") continue;
    const { p, values } = sites[i];
    const keys = JSON.parse(results[i][1]);
    // each value once and in the order they are worked out
    if (keys.length !== values.length || keys.some(([k, v], j) => v !== j || k === "__proto__")) continue;
    const now = p.node.arguments.at(-1).elements;
    p.replaceWith(t.objectExpression(keys.map(([k], j) => t.objectProperty(t.isValidIdentifier(k, false) ? t.identifier(k) : resultNode(["s", k]), now[j]))));
    count++;
  }
  return count ? { title: "Restore object literals", why: `${count} object(s) were put together by a function from encoded names and a list of values` } : null;
}
