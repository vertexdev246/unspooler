/**
 * Undoes wrapping around calls and values: helpers that only call what they
 * are given, builtins kept under other names, strings built on first use,
 * parameters nobody passes or reads, and tests that can never be true.
 * What a helper does is found by running it on stand-ins, not by its shape.
 */
import { t, generate, programPath, isLiteralNode, isSelfContained, literalTruth } from "./ast.mjs";
import { evaluateBatch } from "./sandbox.mjs";
import { closureOf } from "./decoders.mjs";

const keyOf = (m) => (m.computed ? (m.property.type === "StringLiteral" ? m.property.value : null) : m.property.name);
const allBindings = (root) => {
  const out = new Set(Object.values(root.scope.bindings));
  root.traverse({ Scopable(p) { for (const b of Object.values(p.scope.bindings)) out.add(b); } });
  return out;
};

/* ------------------------------------------------- values made on first use */

/** `cache || (cache = "length")`, where nothing else ever sets `cache` */
export function settleCaches(ast, { evidence, isMachineName }) {
  if (!evidence) return null;
  const root = programPath(ast, true);
  let count = 0;
  for (const b of allBindings(root)) {
    if (!b.path.isVariableDeclarator() || b.path.node.init || !isMachineName(b.identifier.name) || !b.constantViolations.length) continue;
    if (b.path.parentPath.parentPath.isForXStatement()) continue;
    const spots = new Map();
    let value = null;
    const ok = b.constantViolations.every((w) => {
      const or = w.parentPath;
      if (!w.isAssignmentExpression({ operator: "=" }) || !isLiteralNode(w.node.right) || !literalTruth(w.node.right)) return false;
      if (!or.isLogicalExpression({ operator: "||" }) || w.key !== "right" || !t.isIdentifier(or.node.left, { name: b.identifier.name })) return false;
      if (value && !t.isNodesEquivalent(value, w.node.right)) return false;
      value = w.node.right;
      spots.set(or.node, or);
      return true;
    });
    if (!ok || !b.referencePaths.every((r) => spots.has(r.parent) && r.key === "left")) continue;
    for (const or of spots.values()) or.replaceWith(t.cloneNode(value));
    b.path.remove();
    count++;
  }
  return count ? { title: "Settle values made on first use", why: `${count} variable(s) could only ever be empty or hold one constant` } : null;
}

/* --------------------------------------------- builtins under other names */

const OWNERS = /^(Object|Math|Array|String|Number|JSON|Reflect|Function|Date|Symbol)$/;
const CONSTRUCTORS = ["RegExp", "Function", "String", "Array", "Object", "Number", "Boolean", "Date", "Error", "Math", "JSON"];

/** `const R = /x/.constructor` is `RegExp`: compare the value with every builtin */
export function inlineBuiltinNames(ast, { QuickJS, evidence, isMachineName }) {
  if (!evidence) return null;
  const root = programPath(ast, true);
  const asked = [];
  let count = 0;
  const put = (b, make) => {
    for (const r of b.referencePaths) r.replaceWith(make());
    b.path.remove();
    count++;
  };
  for (const b of allBindings(root)) {
    const init = b.path.isVariableDeclarator() && b.path.node.id.type === "Identifier" ? b.path.get("init") : null;
    if (!init?.node || !b.referencePaths.length || !isMachineName(b.identifier.name) || b.constantViolations.length || !init.isMemberExpression()) continue;
    const { object } = init.node;
    if (object.type === "Identifier" && OWNERS.test(object.name) && !init.scope.getBinding(object.name) && keyOf(init.node) && /^[a-z]\w*$/i.test(keyOf(init.node))) {
      if (b.referencePaths.some((r) => r.scope.getBinding(object.name))) continue;
      const key = keyOf(init.node), owner = object.name;
      put(b, () => t.memberExpression(t.identifier(owner), t.identifier(key)));
    } else if (isSelfContained(init)) asked.push([b, generate(init.node)]);
  }
  if (asked.length) {
    const results = evaluateBatch(QuickJS, "", asked.map(([, code]) => `${JSON.stringify(CONSTRUCTORS)}.filter(function (k) { return globalThis[k] === (${code}); })[0]`));
    asked.forEach(([b], i) => {
      const r = results?.[i];
      if (r?.[0] !== "s" || b.referencePaths.some((x) => x.scope.getBinding(r[1]))) return;
      put(b, () => t.identifier(r[1]));
    });
  }
  return count ? { title: "Put builtins back in place", why: `${count} variable(s) held a standard function or object under another name` } : null;
}

/* ------------------------------------------------------- dummy parameters */

/** `function (x, junk = 113)` where nobody reads `junk` */
export function dropDummyParameters(ast, { evidence, isMachineName }) {
  if (!evidence) return null;
  let count = 0;
  programPath(ast, true).traverse({
    Function(p) {
      const { params } = p.node;
      // removing parameters with a default from the end never changes `length`
      while (params.length) {
        const last = params.at(-1);
        if (last.type !== "AssignmentPattern" || last.left.type !== "Identifier" || !isLiteralNode(last.right) || !isMachineName(last.left.name)) break;
        const b = p.scope.getOwnBinding(last.left.name);
        if (!b || b.referencePaths.length || b.constantViolations.length) break;
        params.pop();
        count++;
      }
    },
  });
  return count ? { title: "Remove dummy parameters", why: `${count} parameter(s) had a made-up default and were never read` } : null;
}

/* ------------------------------------------- functions that only make calls */

// each probe answers whether `f` does nothing but the call it stands for
const PROBES = {
  call: (f) => `(function (f) {
    for (var n = 0; n < 4; n++) {
      var seen = null, mark = {}, args = [{}, 2, "s"].slice(0, n);
      var g = function () { "use strict"; if (seen) seen = "again"; else seen = { self: this, args: [].slice.call(arguments) }; return mark; };
      if (f.apply(undefined, [g].concat(args)) !== mark || seen.self !== undefined || seen.args.length !== n) return false;
      for (var i = 0; i < n; i++) if (seen.args[i] !== args[i]) return false;
    }
    try { f(function () { throw mark; }); return false; } catch (e) { return e === mark; }
  })(${f})`,
  method: (f) => `(function (f) {
    for (var n = 0; n < 4; n++) {
      var seen = null, mark = {}, args = [{}, 2, "s"].slice(0, n), o = {}, key = "k" + n;
      o[key] = function () { if (seen) seen = "again"; else seen = { self: this, args: [].slice.call(arguments) }; return mark; };
      var bound = f(o, key);
      if (typeof bound !== "function" || bound === o[key] || seen) return false;
      if (bound.apply(undefined, args) !== mark || seen.self !== o || seen.args.length !== n) return false;
      for (var i = 0; i < n; i++) if (seen.args[i] !== args[i]) return false;
    }
    return true;
  })(${f})`,
  read: (f) => `(function (f) {
    for (var n = 0; n < 3; n++) { var o = {}, v = [{}, 1, "x"][n]; o["k" + n] = v; if (f(o, "k" + n) !== v || f(o, "no") !== undefined) return false; }
    return true;
  })(${f})`,
};

export function inlineCallHelpers(ast, { QuickJS, evidence, isMachineName }) {
  if (!evidence) return null;
  const root = programPath(ast, true);
  const closures = new Map(), setup = new Map(), helpers = [];
  for (const b of allBindings(root)) {
    const f = b.path.isFunctionDeclaration() ? b.path : b.path.isVariableDeclarator() ? b.path.get("init") : null;
    if (!f?.node || !f.isFunction() || f.node.async || f.node.generator || b.constantViolations.length || !isMachineName(b.identifier.name)) continue;
    const sites = b.referencePaths.filter((r) => r.key === "callee" && r.parentPath.isCallExpression() && r.parent.arguments.length && r.parent.arguments.every((a) => a.type !== "SpreadElement"));
    if (!sites.length || helpers.length >= 200) continue;
    let size = 0;
    t.traverseFast(f.node, () => { size++; });
    const closure = size < 400 ? closureOf(b, closures) : null;
    if (!closure || closure.statements.size > 40) continue;
    for (const [node, path] of closure.statements) setup.set(node, path);
    helpers.push({ name: b.identifier.name, sites });
  }
  if (!helpers.length) return null;
  const code = [...setup.values()].sort((a, b) => a.node.start - b.node.start).map((p) => generate(p.node, { comments: false })).join(";\n");
  const kinds = Object.keys(PROBES);
  const results = evaluateBatch(QuickJS, code, helpers.flatMap((h) => kinds.map((k) => PROBES[k](h.name))));
  if (!results) return null;
  let count = 0;
  helpers.forEach((h, i) => {
    const kind = kinds.find((_, k) => results[i * kinds.length + k]?.[0] === "b" && results[i * kinds.length + k][1]);
    if (!kind) return;
    for (const r of h.sites) {
      const site = r.parentPath, { arguments: args } = site.node;
      if (kind === "call") {
        // a member passed as a value is called without its object (which `Math` never looks at)
        site.node.callee = args[0].type === "MemberExpression" && !t.isIdentifier(args[0].object, { name: "Math" }) ? t.sequenceExpression([t.numericLiteral(0), args[0]]) : args[0];
        site.node.arguments = args.slice(1);
      } else if (args.length === 2) {
        const member = t.memberExpression(args[0], args[1], true);
        if (kind === "read") {
          if (site.key === "callee") continue;
          site.replaceWith(member);
        } else if (site.key === "callee" && site.parentPath.isCallExpression()) site.parent.callee = member;
        else continue;
      } else continue;
      count++;
    }
  });
  return count ? { title: "Remove call wrappers", why: `${count} call(s) went through functions that, run on stand-ins, only passed them on` } : null;
}

/* -------------------------------------------------- tests that cannot hold */

const join = (a, b) => (a && b ? [Math.min(a[0], b[0]), Math.max(a[1], b[1])] : null);
const isNumberTest = (n) => n.type === "BinaryExpression" && /^===?$/.test(n.operator) && n.left.type === "UnaryExpression" && n.left.operator === "typeof" && n.right.type === "StringLiteral" && n.right.value === "number" ? n.left.argument : null;

/**
 * The numbers an expression can be, as [low, high]. NaN is not covered, which
 * is fine for `===`. Null when it may be something other than a number.
 */
function rangeOf(n, scope, numbers = [], open = [], work = { left: 2000 }) {
  if (!n || --work.left < 0) return null;
  const go = (x, more = numbers) => rangeOf(x, scope, more, open, work);
  switch (n.type) {
    case "NumericLiteral": return [n.value, n.value];
    case "ParenthesizedExpression": return go(n.expression);
    case "UnaryExpression": {
      if (n.operator === "~") return [-(2 ** 31), 2 ** 31 - 1];
      if (n.operator !== "-") return null;
      const r = go(n.argument);
      return r && [-r[1], -r[0]];
    }
    case "Identifier": {
      const b = scope.getBinding(n.name);
      if (numbers.includes(b ?? n.name)) return [-Infinity, Infinity];
      if (!b?.path.isVariableDeclarator() || b.path.node.id.type !== "Identifier") return null;
      if (open.includes(b)) return null; // it goes on from what it was
      const inside = [...open, b];
      let out = b.path.node.init ? rangeOf(b.path.node.init, b.path.scope, [], inside, work) : undefined;
      for (const w of b.constantViolations) {
        if (!w.isAssignmentExpression({ operator: "=" })) return null;
        const r = rangeOf(w.node.right, w.scope, [], inside, work);
        out = out === undefined ? r : join(out, r);
      }
      return out ?? null;
    }
    case "ConditionalExpression": {
      const tested = isNumberTest(n.test);
      const b = tested?.type === "Identifier" ? scope.getBinding(tested.name) ?? tested.name : null;
      return join(go(n.consequent, b ? [...numbers, b] : numbers), go(n.alternate));
    }
    case "CallExpression":
      return n.callee.type === "MemberExpression" && keyOf(n.callee) === "charCodeAt" ? [0, 65535] : null;
    case "BinaryExpression": {
      const a = go(n.left), b = go(n.right), op = n.operator;
      if (op === "%" && b) {
        // a remainder is smaller than what it was divided by and has the sign of the left side
        const top = Math.max(Math.abs(b[0]), Math.abs(b[1]));
        return [a && a[0] >= 0 ? 0 : -top, a && a[1] <= 0 ? 0 : top];
      }
      if (op === ">>>") return [0, 2 ** 32 - 1];
      if ("&|^".includes(op)) {
        const flat = a && b && a[0] >= 0 && b[0] >= 0 && a[1] < 2 ** 31 && b[1] < 2 ** 31;
        if (flat) return [0, op === "&" ? Math.min(a[1], b[1]) : 2 ** Math.ceil(Math.log2(Math.max(a[1], b[1]) + 1)) - 1];
        // `(anything & 254) | 168` has the bits of 168 and cannot be negative
        if (op === "|") {
          const fixed = [a, b].find((r) => r && r[0] === r[1] && r[0] < 0);
          if (fixed) return [-(2 ** 31), -1];
        }
        const mask = op === "&" && [a, b].find((r) => r && r[0] === r[1] && r[0] >= 0 && r[0] < 2 ** 31);
        return mask ? [0, mask[1]] : [-(2 ** 31), 2 ** 31 - 1];
      }
      if (op === "<<" || op === ">>") return [-(2 ** 31), 2 ** 31 - 1];
      if (!a || !b) return null;
      if (op === "+") return [a[0] + b[0], a[1] + b[1]];
      if (op === "-") return [a[0] - b[1], a[1] - b[0]];
      if (op === "*") {
        const all = [a[0] * b[0], a[0] * b[1], a[1] * b[0], a[1] * b[1]].map((x) => (Number.isNaN(x) ? 0 : x));
        return [Math.min(...all), Math.max(...all)];
      }
      return null;
    }
    default: return null;
  }
}

/** `if (x % 997 === 666251561)`: work out which numbers the left side can be */
export function removeImpossibleTests(ast, { evidence }) {
  if (!evidence) return null;
  let count = 0;
  programPath(ast, true).traverse({
    BinaryExpression(p) {
      if (!/^[!=]==?$/.test(p.node.operator)) return;
      const { left, right } = p.node;
      const number = (n) => n.type === "NumericLiteral" ? n.value : n.type === "UnaryExpression" && n.operator === "-" && n.argument.type === "NumericLiteral" ? -n.argument.value : null;
      const [value, other] = number(right) !== null ? [number(right), left] : [number(left), right];
      if (value === null || isLiteralNode(other)) return;
      const r = rangeOf(other, p.scope);
      if (!r || (value >= r[0] && value <= r[1])) return;
      // `undefined == 5` is false as well, so a variable read too early does no harm
      p.replaceWith(t.booleanLiteral(p.node.operator[0] === "!"));
      count++;
    },
  });
  return count ? { title: "Remove tests that can never be true", why: `${count} comparison(s) with a number outside the range the other side can reach` } : null;
}

/* ------------------------------------------------------------ idle timers */

const isTimer = (n, scope) =>
  n.type === "Identifier" ? /^set(Interval|Timeout)$/.test(n.name) && !scope.getBinding(n.name)
  : n.type === "ConditionalExpression" && n.test.type === "BinaryExpression" && n.test.left.type === "UnaryExpression" && n.test.left.operator === "typeof" && isTimer(n.consequent, scope) && idle(n.alternate);
const idle = (f) => t.isFunction(f) && f.body.type === "BlockStatement" && !f.body.body.length;

/** a timer that runs an empty function, or a call that only `unref`s one */
function harmless(p) {
  if (!p.isCallExpression()) return false;
  const { callee, arguments: args } = p.node;
  if (isTimer(callee, p.scope)) return idle(args[0]) && args.slice(1).every(isLiteralNode);
  if (!t.isFunction(callee) || callee.async || callee.generator || callee.params.length > 1 || args.length !== 1 || !harmless(p.get("arguments.0"))) return false;
  // it may work things out for itself, but nothing may reach the outside
  const f = p.get("callee");
  let ok = true;
  const no = (q) => { ok = false; q.stop(); };
  const own = (q, name) => { const b = q.scope.getBinding(name); return !!b && !!b.path.find((x) => x === f); };
  f.get("body").traverse({
    ReferencedIdentifier(q) { if (!own(q, q.node.name)) no(q); },
    "AssignmentExpression|UpdateExpression"(q) {
      const target = q.node.left ?? q.node.argument;
      if (target.type !== "Identifier" || !own(q, target.name)) no(q);
    },
    CallExpression(q) { if (!/^(unref|charCodeAt)$/.test(keyOf(q.node.callee) ?? "")) no(q); },
    "Function|NewExpression|ThrowStatement|Loop|AwaitExpression|YieldExpression|TaggedTemplateExpression|OptionalCallExpression|Class"(q) { no(q); },
  });
  return ok;
}

export function removeIdleTimers(ast, { evidence }) {
  if (!evidence) return null;
  let count = 0;
  programPath(ast, true).traverse({
    ExpressionStatement(p) {
      if (!Array.isArray(p.container) || !harmless(p.get("expression"))) return;
      p.remove();
      count++;
    },
  });
  return count ? { title: "Remove idle timers", why: `${count} timer(s) were left that only run an empty function` } : null;
}
