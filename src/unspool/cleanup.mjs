/**
 * Removes what is left of an obfuscator once its encodings are gone: code
 * handed to `eval` as a literal, arithmetic spelled with bit operations,
 * calculations nobody reads, tables of functions, split declarations.
 */
import { t, parse, generate, programPath, isLiteralNode } from "./ast.mjs";
import { evaluateBatch } from "./sandbox.mjs";
import { closureOf } from "./decoders.mjs";

const keyOf = (m) => (m.computed ? (m.property.type === "StringLiteral" ? m.property.value : null) : m.property.name);

/* ------------------------------------------------ eval of a known string */

/** `eval("a + b")` in place of `a + b`; the string sees the same variables */
export function inlineEval(ast) {
  let count = 0;
  programPath(ast).traverse({
    CallExpression(p) {
      const { callee, arguments: args } = p.node;
      if (callee.type !== "Identifier" || callee.name !== "eval" || args.length !== 1 || p.scope.getBinding("eval")) return;
      const text = args[0].type === "StringLiteral" ? args[0].value : args[0].type === "TemplateLiteral" && !args[0].expressions.length ? args[0].quasis[0].value.cooked : null;
      if (text === null) return;
      let body;
      try {
        body = parse(text).program;
      } catch {
        return;
      }
      if (body.directives.length === 0 && body.body.length === 1 && p.parentPath.isExpressionStatement() && /^(Debugger|If|Try|Throw|Expression)/.test(body.body[0].type)) {
        let declares = false;
        t.traverseFast(body, (n) => { if (/Declaration$/.test(n.type)) declares = true; });
        if (!declares) {
          p.parentPath.replaceWith(body.body[0]);
          count++;
          return;
        }
      }
      if (body.directives.length || body.body.length !== 1 || body.body[0].type !== "ExpressionStatement") return;
      p.replaceWith(body.body[0].expression);
      count++;
    },
  });
  return count ? { title: "Inline eval of constant strings", why: `${count} expression(s) were stored as text and evaluated in place` } : null;
}

/** does the program look up variables by name at run time? */
export function usesDirectEval(ast) {
  let hit = false;
  programPath(ast, true).traverse({
    CallExpression(p) {
      if (p.node.callee.type === "Identifier" && p.node.callee.name === "eval" && p.node.arguments.length && !p.scope.getBinding("eval")) { hit = true; p.stop(); }
    },
    WithStatement(p) { hit = true; p.stop(); },
  });
  return hit;
}

/* -------------------------------------------- mixed boolean arithmetic */

const binary = (n, op) => n?.type === "BinaryExpression" && n.operator === op;
const samePair = (a, b) => (t.isNodesEquivalent(a.left, b.left) && t.isNodesEquivalent(a.right, b.right)) || (t.isNodesEquivalent(a.left, b.right) && t.isNodesEquivalent(a.right, b.left));
const twice = (n) => (binary(n, "*") ? (n.left.type === "NumericLiteral" && n.left.value === 2 ? n.right : n.right.type === "NumericLiteral" && n.right.value === 2 ? n.left : null) : null);

function plainArithmetic(n) {
  if (binary(n, "+") && binary(n.left, "^")) {
    const and = twice(n.right);
    // (x ^ y) + 2 * (x & y)
    if (binary(and, "&") && samePair(n.left, and)) return t.binaryExpression("+", n.left.left, n.left.right);
    // (x ^ y) + (x & y)
    if (binary(n.right, "&") && samePair(n.left, n.right)) return t.binaryExpression("|", n.left.left, n.left.right);
  }
  if (binary(n, "-")) {
    // (x ^ y) - 2 * (~x & y)
    const and = twice(n.right);
    if (binary(n.left, "^") && binary(and, "&") && and.left.type === "UnaryExpression" && and.left.operator === "~" && t.isNodesEquivalent(and.left.argument, n.left.left) && t.isNodesEquivalent(and.right, n.left.right))
      return t.binaryExpression("-", n.left.left, n.left.right);
    // (x | y) - (x & y)
    if (binary(n.left, "|") && binary(n.right, "&") && samePair(n.left, n.right)) return t.binaryExpression("^", n.left.left, n.left.right);
  }
  // p + q - q, which is what is left of the first rule applied to its own result
  if (binary(n, "-") && binary(n.left, "+") && t.isNodesEquivalent(n.left.right, n.right) && binary(n.right, "&")) return n.left.left;
  return null;
}

/** x + y written as (x ^ y) + 2 * (x & y), and its relatives */
export function undoMixedArithmetic(ast) {
  let count = 0;
  programPath(ast).traverse({
    BinaryExpression: {
      exit(p) {
        for (let r = plainArithmetic(p.node); r; r = r.type === "BinaryExpression" ? plainArithmetic(r) : null) {
          p.replaceWith(r);
          count++;
        }
      },
    },
  });
  return count ? { title: "Undo mixed boolean arithmetic", why: `${count} sum(s) and difference(s) written with bit operations` } : null;
}

/* --------------------------------------------------- unused calculations */

const PURE_CALLS = { Math: null, Date: new Set(["now"]), String: new Set(["fromCharCode"]), JSON: new Set(["parse", "stringify"]), Number: null, performance: new Set(["now"]) };
const ARRAY_METHODS = new Set(["push", "pop", "shift", "unshift", "reverse", "sort", "join", "slice", "concat", "indexOf", "includes", "fill"]);

/** collects the variables a statement sets; false if it does anything else that shows */
function effects(path, out, { returns = false } = {}) {
  let ok = true;
  const no = (p) => { ok = false; p.stop(); };
  // `try { … throw new Error("…"); } catch {}` is over when it throws
  const swallowed = (p) => {
    const at = p.find((q) => q === path || (q.parentPath?.isTryStatement() && q.key === "block"));
    return at.key === "block" && at.parentPath?.isTryStatement() && !!at.parent.handler && !at.parent.handler.body.body.length && !!at.find((q) => q === path);
  };
  path.traverse({
    Function(p) { p.skip(); },
    ReturnStatement(p) { if (!returns) no(p); },
    ThrowStatement(p) {
      const e = p.node.argument;
      if (!swallowed(p) || !(isLiteralNode(e) || (e.type === "NewExpression" && e.callee.name === "Error" && e.arguments.every(isLiteralNode)))) return no(p);
      p.skip();
    },
    "AwaitExpression|YieldExpression|Class|TaggedTemplateExpression|ImportExpression|ForXStatement|DebuggerStatement|WithStatement|SpreadElement|NewExpression|OptionalCallExpression|LabeledStatement": no,
    "BreakStatement|ContinueStatement"(p) {
      const within = p.findParent((q) => q === path || q.isLoop() || (p.isBreakStatement() && q.isSwitchStatement()));
      if (p.node.label || !(within.isLoop() || within.isSwitchStatement())) no(p);
    },
    "AssignmentExpression|UpdateExpression"(p) {
      const target = p.node.left ?? p.node.argument;
      const b = target.type === "Identifier" && p.scope.getBinding(target.name);
      if (b) out.add(b);
      else no(p);
    },
    UnaryExpression(p) { if (p.node.operator === "delete") no(p); },
    CallExpression(p) {
      const c = p.node.callee;
      if (c.type === "Identifier" && c.name === "Symbol" && !p.scope.getBinding("Symbol")) return;
      if (c.type !== "MemberExpression") return no(p);
      const key = keyOf(c);
      // looking at source text
      if (key === "toString" && !p.node.arguments.length && (c.object.type === "Identifier" ? p.scope.getBinding(c.object.name)?.path.isFunction() || !p.scope.getBinding(c.object.name) : /^Function\.prototype\b/.test(generate(c.object)))) return;
      if (/^(match|indexOf|includes|charCodeAt)$/.test(key) && (key === "charCodeAt" || p.node.arguments.every((a) => isLiteralNode(a) || a.type === "RegExpLiteral"))) return;
      const global = c.object.type === "Identifier" && !p.scope.getBinding(c.object.name) && Object.hasOwn(PURE_CALLS, c.object.name) ? PURE_CALLS[c.object.name] : undefined;
      if (global === null || global?.has(key)) return;
      // a method of an array nothing else uses
      let base = c.object;
      while (base.type === "CallExpression" && base.callee.type === "MemberExpression" && ARRAY_METHODS.has(keyOf(base.callee))) base = base.callee.object;
      const b = base.type === "Identifier" && ARRAY_METHODS.has(key) ? p.scope.getBinding(base.name) : null;
      if (b?.path.isVariableDeclarator() && b.path.node.init?.type === "ArrayExpression" && !b.constantViolations.length) out.add(b);
      else no(p);
    },
  });
  return ok;
}

const JUNK_NAME = /^_[a-z]+_[0-9a-f]{3}$/;

const STATEMENTS = /^(VariableDeclaration|ExpressionStatement|IfStatement|WhileStatement|ForStatement|DoWhileStatement|TryStatement|BlockStatement|SwitchStatement|FunctionDeclaration)$/;

/**
 * Drops statements that only calculate things for each other: ones without a
 * visible effect, whose variables are used by nothing that stays.
 */
/**
 * An expression that can be left out when its value is not used: it is built
 * from fresh values and builtins without a side effect.
 */
function idleExpression(n, scope, depth = 0) {
  if (!n || depth > 40) return false;
  const go = (x) => idleExpression(x, scope, depth + 1);
  const global = (x, names) => t.isIdentifier(x) && names.test(x.name) && !scope.getBinding(x.name);
  if (isLiteralNode(n) || t.isRegExpLiteral(n)) return true;
  switch (n.type) {
    case "Identifier": return !!scope.getBinding(n.name) || n.name === "undefined";
    case "UnaryExpression": return n.operator !== "delete" && (n.operator === "typeof" && t.isIdentifier(n.argument) ? true : go(n.argument));
    case "BinaryExpression": return !/^(in|instanceof)$/.test(n.operator) && [n.left, n.right].every((x) => go(x) && !t.isIdentifier(x));
    case "LogicalExpression": return go(n.left) && (go(n.right) || (t.isBinaryExpression(n.left) && settled(n.right)));
    case "ConditionalExpression": return go(n.test) && go(n.consequent) && go(n.alternate);
    case "ArrayExpression": return n.elements.every((e) => e && go(e));
    case "ObjectExpression": return n.properties.every((p) => t.isObjectProperty(p) && !p.computed && go(p.value));
    case "CallExpression": {
      const { callee: c, arguments: args } = n;
      if (!t.isMemberExpression(c) || settled(n)) return settled(n);
      const key = keyOf(c);
      if (global(c.object, /^(Math|Date|performance|Number)$/) && args.every(go)) return !global(c.object, /^(Date|performance)$/) || key === "now";
      if (global(c.object, /^Object$/) && /^(freeze|keys|seal|create)$/.test(key)) return args.length === 1 && fresh(args[0]) && go(args[0]);
      if (t.isRegExpLiteral(c.object) && key === "test") return args.every(isLiteralNode);
      return fresh(c.object) && t.isArrayExpression(c.object) && go(c.object) && /^(reverse|join|slice|concat|indexOf|sort)$/.test(key) && args.every(isLiteralNode);
    }
    default: return false;
  }
  function fresh(x) { return t.isArrayExpression(x) || t.isObjectExpression(x); }
  // `Promise.resolve(5).then(function (x) { return x; })`
  function settled(x) {
    if (!t.isCallExpression(x) || !t.isMemberExpression(x.callee)) return false;
    const key = keyOf(x.callee);
    if (global(x.callee.object, /^Promise$/)) return key === "resolve" && x.arguments.every(isLiteralNode);
    const f = x.arguments[0];
    if (key !== "then" || x.arguments.length !== 1 || !t.isFunction(f) || !settled(x.callee.object)) return false;
    const r = t.isBlockStatement(f.body) ? (f.body.body.length === 1 && t.isReturnStatement(f.body.body[0]) ? f.body.body[0].argument : null) : f.body;
    return !!r && (isLiteralNode(r) || (t.isIdentifier(r) && t.isIdentifier(f.params[0], { name: r.name })));
  }
}

/** a declared function that only returns a constant */
function returnsConstant(n, scope) {
  if (!t.isCallExpression(n) || !t.isIdentifier(n.callee) || !n.arguments.every(isLiteralNode)) return false;
  const b = scope.getBinding(n.callee.name);
  const f = b?.path.isFunctionDeclaration() ? b.path.node : b?.path.isVariableDeclarator() ? b.path.node.init : null;
  return t.isFunction(f) && !f.async && !f.generator && !b.constantViolations.length && !f.params.length && t.isBlockStatement(f.body) && f.body.body.length === 1 && t.isReturnStatement(f.body.body[0]) && isLiteralNode(f.body.body[0].argument);
}

/** statements and variables that nothing depends on and that nobody would notice */
export function removeIdleStatements(ast, { evidence }) {
  if (!evidence) return null;
  let removed = 0;
  for (let changed = true; changed; ) {
    changed = false;
    programPath(ast, true).traverse({
      ExpressionStatement(p) {
        if (!Array.isArray(p.container)) return;
        const e = p.node.expression;
        const inner = t.isUnaryExpression(e, { operator: "void" }) ? e.argument : e;
        if (t.isStringLiteral(e) || !(idleExpression(e, p.scope) || returnsConstant(inner, p.scope))) return;
        p.remove();
        removed++;
        changed = true;
      },
      VariableDeclarator(p) {
        if (!t.isIdentifier(p.node.id) || !p.node.init || !p.parentPath.parentPath.isStatement() && !p.parentPath.parentPath.isProgram()) return;
        if (p.parentPath.parentPath.isLoop()) return;
        const b = p.scope.getBinding(p.node.id.name);
        // a global of a script could be another script's
        if (!b || b.path !== p || b.referencePaths.length || (b.scope.path.isProgram() && !isLiteralNode(p.node.init) && !idleExpression(p.node.init, p.scope)) || !idleExpression(p.node.init, p.scope)) return;
        if (b.scope.path.isProgram() && looksChosen(b.identifier.name)) return;
        if (!b.constantViolations.every((w) => w.isAssignmentExpression() && w.parentPath.isExpressionStatement() && Array.isArray(w.parentPath.container) && t.isIdentifier(w.node.left) && idleExpression(w.node.right, w.scope))) return;
        for (const w of b.constantViolations) w.parentPath.remove();
        p.remove();
        removed++;
        changed = true;
      },
      TryStatement(p) {
        if (p.node.block.body.length || p.node.finalizer?.body.length || !Array.isArray(p.container)) return;
        p.remove();
        removed++;
        changed = true;
      },
    });
  }
  return removed ? { title: "Remove idle statements", why: `${removed} statement(s) whose value nobody uses and that have no effect` } : null;
}
const looksChosen = (name) => /^[A-Za-z][a-z]+([A-Z][a-z]+)*$/.test(name);

export function removeUnusedCalculations(ast, { evidence, isMachineName }) {
  if (!evidence) return null;
  const root = programPath(ast, true);
  const junk = (b) => !!b && (JUNK_NAME.test(b.identifier.name) || isMachineName(b.identifier.name));
  const units = new Map(); // statement -> variables it sets
  const add = (s) => {
    if (!STATEMENTS.test(s.type)) return;
    const writes = new Set();
    if (s.isFunctionDeclaration()) writes.add(s.parentPath.scope.getBinding(s.node.id.name));
    else {
      if (!effects(s, writes)) return;
      const declared = (q) => { writes.add(q.node.id.type === "Identifier" ? q.scope.getBinding(q.node.id.name) : null); };
      if (s.isVariableDeclaration()) s.get("declarations").forEach(declared);
      s.traverse({ VariableDeclarator: declared, Function(q) { q.skip(); } });
      if (s.isExpressionStatement() && !writes.size && !s.get("expression").isCallExpression()) return;
    }
    if ([...writes].every(junk)) units.set(s.node, { path: s, writes });
  };
  root.get("body").forEach(add);
  root.traverse({ BlockStatement(p) { p.get("body").forEach(add); } });
  if (!units.size) return null;

  const around = (p) => { const out = []; for (let q = p; q; q = q.parentPath) if (units.has(q.node)) out.push(q.node); return out; };
  const uses = new Map(); // variable -> for each use, the statements it would go with
  for (const { writes } of units.values()) for (const b of writes) if (!uses.has(b)) uses.set(b, [...b.referencePaths, ...b.constantViolations, b.path].map(around));
  for (let changed = true; changed; ) {
    changed = false;
    for (const [node, { writes }] of units) {
      if (![...writes].some((b) => uses.get(b).some((chain) => !chain.some((n) => units.has(n))))) continue;
      units.delete(node);
      changed = true;
    }
  }
  let removed = 0;
  for (const { path } of units.values()) {
    const list = path.container;
    if (!Array.isArray(list) || !list.includes(path.node)) continue;
    list.splice(list.indexOf(path.node), 1);
    removed++;
  }
  // functions that do nothing, now or from the start
  const empty = (f) => t.isFunction(f) && !f.async && !f.generator && f.body.type === "BlockStatement" && !f.body.body.length && !f.params.length;
  programPath(ast, true).traverse({
    ExpressionStatement: {
      exit(p) {
        const e = p.node.expression;
        if (e.type !== "CallExpression") return;
        if (!t.isFunction(e.callee) || !e.arguments.every(isLiteralNode)) return;
        if (!empty(e.callee)) {
          // `(function () { var x = 1; return x * 2; })();`
          const f = p.get("expression.callee"), writes = new Set();
          if (e.callee.async || e.callee.generator || e.callee.params.length || !effects(f.get("body"), writes, { returns: true }) || [...writes].some((b) => b.scope.getFunctionParent() !== f.scope)) return;
        }
        p.remove();
        removed++;
      },
    },
    TryStatement: {
      exit(p) {
        if (p.node.block.body.length || p.node.finalizer?.body.length || !Array.isArray(p.container)) return;
        p.remove();
        removed++;
      },
    },
  });
  return removed ? { title: "Remove calculations nobody uses", why: `${removed} statement(s) that only worked out values for each other` } : null;
}

/* ------------------------------------------------------ tables of functions */

/** `const f = [function () {…}, …]; f[0]()` as functions of their own */
export function splitFunctionTables(ast, { evidence, isMachineName }) {
  if (!evidence) return null;
  const root = programPath(ast, true);
  let tables = 0, functions = 0;
  root.traverse({
    VariableDeclarator(p) {
      const { id, init } = p.node;
      if (id.type !== "Identifier" || init?.type !== "ArrayExpression" || !init.elements.length || !isMachineName(id.name)) return;
      if (!init.elements.every((f) => f?.type === "FunctionExpression" && !f.id)) return;
      const list = p.parentPath.container;
      if (!Array.isArray(list) || p.parent.declarations.length !== 1) return;
      let own = false;
      p.traverse({ ThisExpression(q) { if (init.elements.includes(q.getFunctionParent()?.node)) own = true; } });
      const b = p.scope.getBinding(id.name);
      if (own || !b || b.constantViolations.length) return;
      const uses = b.referencePaths.map((r) => r.parentPath);
      const at = (m) => m.node.computed && m.node.property.type === "NumericLiteral" && init.elements[m.node.property.value];
      if (!uses.every((m, i) => m.isMemberExpression() && b.referencePaths[i].key === "object" && at(m) && m.key === "callee" && m.parentPath.isCallExpression())) return;
      const names = init.elements.map(() => p.scope.generateUid("fn"));
      for (const m of uses) m.replaceWith(t.identifier(names[m.node.property.value]));
      const k = list.indexOf(p.parent);
      list.splice(k, 1, ...init.elements.map((f, i) => t.functionDeclaration(t.identifier(names[i]), f.params, f.body, f.generator, f.async)));
      tables++;
      functions += names.length;
      p.skip();
    },
  });
  return tables ? { title: "Split function tables", why: `${functions} function(s) were kept in ${tables} array(s) and called by index` } : null;
}

/** `const keys = Object.keys.bind(Object); keys(x)` as `Object.keys(x)` */
export function inlineBoundBuiltins(ast, { evidence, isMachineName }) {
  if (!evidence) return null;
  let count = 0;
  programPath(ast, true).traverse({
    VariableDeclarator(p) {
      const { id, init } = p.node;
      if (id.type !== "Identifier" || !isMachineName(id.name) || init?.type !== "CallExpression" || init.arguments.length !== 1) return;
      const bind = init.callee;
      if (bind.type !== "MemberExpression" || keyOf(bind) !== "bind" || bind.object.type !== "MemberExpression") return;
      const owner = bind.object.object;
      if (owner.type !== "Identifier" || !/^(Object|Math|Array|String|Number|JSON|Reflect|console)$/.test(owner.name) || p.scope.getBinding(owner.name) || !t.isNodesEquivalent(owner, init.arguments[0])) return;
      const b = p.scope.getBinding(id.name);
      if (!b || b.constantViolations.length || !b.referencePaths.every((r) => r.key === "callee" && r.parentPath.isCallExpression() && !r.scope.getBinding(owner.name))) return;
      for (const r of b.referencePaths) r.replaceWith(t.cloneNode(bind.object, true));
      p.remove();
      count++;
    },
  });
  return count ? { title: "Inline bound builtins", why: `${count} builtin method(s) were bound to other names first` } : null;
}

/* ------------------------------------------- functions that do nothing */

/** something of the same shape as a literal, without the program's values in it */
function sampleOf(n) {
  if (n.type === "ArrayExpression") return `[${n.elements.map((_, i) => `{i:${i}}`).join()}]`;
  if (n.type !== "ObjectExpression" || !n.properties.every((p) => (p.type === "ObjectProperty" || p.type === "ObjectMethod") && !p.computed)) return null;
  return `{${n.properties.map((p, i) => `${JSON.stringify(String(p.key.name ?? p.key.value))}:{i:${i}}`).join()}}`;
}

/**
 * `check(mark({…}, 71, 2))` where the two functions hand back what they were
 * given: found by running them on an object of the same shape and looking at
 * what comes out.
 */
export function removeIdentityCalls(ast, { QuickJS, evidence }) {
  if (!evidence) return null;
  const root = programPath(ast, true);
  const closures = new Map();
  const plain = (p) => {
    const b = p.node.type === "CallExpression" && p.node.callee.type === "Identifier" ? p.scope.getBinding(p.node.callee.name) : null;
    return b?.path.isFunctionDeclaration() && !b.constantViolations.length && closureOf(b, closures) ? b : null;
  };
  const sites = [], setup = new Map();
  root.traverse({
    CallExpression(p) {
      const outer = plain(p);
      if (!outer || p.node.arguments.length !== 1) return;
      const inner = p.get("arguments.0");
      const f = plain(inner);
      if (!f || !inner.node.arguments.slice(1).every(isLiteralNode)) return;
      const sample = sampleOf(inner.node.arguments[0]);
      if (!sample) return;
      sites.push({ p, sample, call: (x) => `${outer.identifier.name}(${f.identifier.name}(${[x, ...inner.node.arguments.slice(1).map((a) => generate(a))].join(", ")}))` });
      for (const b of [outer, f]) for (const [node, path] of closureOf(b, closures).statements) setup.set(node, path);
    },
  });
  if (!sites.length) return null;
  const code = [...setup.values()].sort((a, b) => a.node.start - b.node.start).map((p) => generate(p.node, { comments: false })).join(";\n");
  const seen = `function (x) { return JSON.stringify(x) + Object.keys(x).join() + Object.isFrozen(x); }`;
  const results = evaluateBatch(QuickJS, code, sites.map((s) => `(function () { var look = ${seen}, x = ${s.sample}, before = look(x); return ${s.call("x")} === x && look(x) === before; })()`));
  if (!results) return null;
  let count = 0;
  for (let i = sites.length - 1; i >= 0; i--) {
    if (results[i]?.[0] !== "b" || !results[i][1]) continue;
    sites[i].p.replaceWith(sites[i].p.node.arguments[0].arguments[0]);
    count++;
  }
  return count ? { title: "Remove calls that change nothing", why: `${count} literal(s) were passed through functions that returned them unchanged when run in the sandbox` } : null;
}

/* --------------------------------- checks of the environment that only warn */

const PROBES = /^(Date\.now|performance\.now|navigator\.\w+)$/;

/**
 * Parts of an obfuscated file that share nothing with the rest, look at the
 * clock, the browser or their own source, and at most print a warning.
 * They are told apart by what they can reach, so it does not matter whose they
 * are; the warnings are named in the notes.
 */
export function removeSelfChecks(ast, { evidence, notes }) {
  if (!evidence) return null;
  const root = programPath(ast, true);
  const said = [];
  let count = 0;
  for (const s of root.get("body")) {
    const f = s.isExpressionStatement() && s.get("expression").isCallExpression() ? s.get("expression.callee") : null;
    if (!f?.isFunction() || s.node.expression.arguments.length || f.node.params.length) continue;
    let ok = true, probes = 0;
    const warnings = [];
    const no = (p) => { ok = false; p.stop(); };
    f.traverse({
      ReferencedIdentifier(p) {
        const b = p.scope.getBinding(p.node.name);
        if (b ? !b.path.findParent((q) => q === f) : !/^(Date|performance|navigator|console|undefined|setInterval|setTimeout|Function)$/.test(p.node.name)) no(p);
      },
      "AssignmentExpression|UpdateExpression"(p) { if ((p.node.left ?? p.node.argument).type !== "Identifier") no(p); },
      "NewExpression|ThrowStatement|AwaitExpression|YieldExpression|Class|TaggedTemplateExpression|ImportExpression"(p) { no(p); },
      MemberExpression(p) { if (p.node.object.type === "Identifier" && PROBES.test(`${p.node.object.name}.${keyOf(p.node)}`)) probes++; },
      CallExpression(p) {
        const c = p.node.callee;
        if (c.type === "Identifier") {
          if (/^set(Interval|Timeout)$/.test(c.name)) { probes++; return; } // calls what is looked at here anyway
          const b = p.scope.getBinding(c.name);
          if (!b?.path.isFunctionDeclaration()) no(p);
          return;
        }
        if (c.type !== "MemberExpression") return no(p);
        const key = keyOf(c);
        if (c.object.type === "Identifier" && c.object.name === "console") {
          const inIf = p.findParent((q) => q.isIfStatement() && q.findParent((x) => x === f));
          if (!/^(warn|error|clear)$/.test(key) || !p.node.arguments.every(isLiteralNode) || !inIf) return no(p);
          warnings.push(...p.node.arguments.map((a) => a.value));
          return;
        }
        if (key === "toString" && !p.node.arguments.length && c.object.type === "Identifier" && p.scope.getBinding(c.object.name)?.path.isFunction()) { probes++; return; }
        if (!/^(now|toString|toLowerCase|toUpperCase|includes|indexOf|test|match|slice|length)$/.test(key)) no(p);
      },
    });
    if (!ok || !probes) continue;
    ast.program.body.splice(ast.program.body.indexOf(s.node), 1);
    said.push(...warnings);
    count++;
  }
  if (!count) return null;
  if (said.length) notes.push(`self-checks that could only print ${said.map((x) => JSON.stringify(x)).join(", ")} were removed`);
  return { title: "Remove self-checks", why: `${count} part(s) of the file share nothing with the program and only look at the clock, the browser or their own source` };
}

/* ------------------------------------------------ predicates over Math.random */

/** `x = Math.random() * 100; if (x > 99999)` never happens */
export function foldRandomTests(ast, { QuickJS }) {
  const root = programPath(ast);
  let count = 0;
  const bound = (n) => {
    if (n?.type === "CallExpression" && n.callee.type === "MemberExpression" && n.callee.object.type === "Identifier" && n.callee.object.name === "Math" && keyOf(n.callee) === "random") return 1;
    if (!binary(n, "*")) return null;
    const [a, b] = [bound(n.left) ?? (n.left.type === "NumericLiteral" ? n.left.value : null), bound(n.right) ?? (n.right.type === "NumericLiteral" ? n.right.value : null)];
    return a !== null && b !== null && (bound(n.left) !== null || bound(n.right) !== null) ? a * b : null;
  };
  root.traverse({
    IfStatement(p) {
      const { test } = p.node;
      if (!binary(test, ">") || test.left.type !== "Identifier" || test.right.type !== "NumericLiteral") return;
      const b = p.scope.getBinding(test.left.name);
      if (!b || p.scope.getBinding("Math")) return;
      const inits = [b.path, ...b.constantViolations].map((w) => (w.isVariableDeclarator() ? w.node.init : null));
      if (!inits.every((n) => { const m = bound(n); return m !== null && m <= test.right.value; })) return;
      p.node.test = t.booleanLiteral(false);
      count++;
    },
  });
  // `(x * x + x) % 2 === 0` for a random whole number x: try every x
  const asked = [];
  const ask = (p) => {
    if (asked.length >= 2000 || isLiteralNode(p.node)) return;
    let variable = null, top = 0, reads = 0;
    const plain = (n, scope) => {
      if (n.type === "Identifier") {
        const b = scope.getBinding(n.name), init = b?.path.isVariableDeclarator() && !b.constantViolations.length ? b.path.node.init : null;
        const whole = binary(init, "|") && init.right.type === "NumericLiteral" && init.right.value === 0 ? bound(init.left) : null;
        if (whole === null || whole > 20000 || (variable && variable !== n.name)) return false;
        variable = n.name;
        top = Math.ceil(whole);
        reads++;
        return true;
      }
      if (n.type === "NumericLiteral" || n.type === "StringLiteral" || n.type === "BooleanLiteral") return true;
      if (n.type === "BinaryExpression" || n.type === "LogicalExpression") return plain(n.left, scope) && plain(n.right, scope);
      return n.type === "UnaryExpression" && n.operator !== "delete" && plain(n.argument, scope);
    };
    if (plain(p.node, p.scope) && reads) asked.push({ p, code: `(function () { var first; for (var ${variable} = 0; ${variable} < ${top}; ${variable}++) { var now = !!(${generate(p.node)}); if (${variable} === 0) first = now; else if (now !== first) return null; } return first; })()` });
  };
  root.traverse({
    IfStatement(p) { ask(p.get("test")); },
    ConditionalExpression(p) { ask(p.get("test")); },
    WhileStatement(p) { ask(p.get("test")); },
  });
  const results = asked.length ? evaluateBatch(QuickJS, "", asked.map((a) => a.code)) : null;
  results?.forEach((r, i) => {
    if (r?.[0] !== "b") return;
    asked[i].p.replaceWith(t.booleanLiteral(r[1]));
    count++;
  });
  return count ? { title: "Remove opaque predicates and dead code", why: `${count} test(s) of a random number that come out the same for every number it can be` } : null;
}

/* ------------------------------------------------------- split declarations */

/** nothing in it runs yet */
const definesFunction = (s) => s.type === "FunctionDeclaration" || (s.type === "VariableDeclaration" && s.declarations.every((d) => t.isFunction(d.init))) || (s.type === "ExpressionStatement" && s.expression.type === "AssignmentExpression" && s.expression.left.type === "Identifier" && t.isFunction(s.expression.right));

/** `let x; … x = 1;` as `let x = 1;` where nothing uses it earlier */
export function joinDeclarations(ast, { evidence }) {
  if (!evidence) return null;
  let joined = 0;
  const join = (p) => {
    const list = p.node.body ?? p.node.consequent;
    for (let i = 0; i < list.length; i++) {
      const d = list[i];
      if (d.type !== "VariableDeclaration") continue;
      for (const one of [...d.declarations]) {
        if (one.init || one.id.type !== "Identifier") continue;
        const name = one.id.name;
        const b = p.scope.getBinding(name);
        if (!b || b.path.node !== one) continue;
        const k = list.findIndex((s) => s.type === "ExpressionStatement" && s.expression.type === "AssignmentExpression" && s.expression.operator === "=" && s.expression.left.type === "Identifier" && s.expression.left.name === name);
        if (k <= i) continue;
        const first = list[k];
        const position = (r) => { for (let q = r; q; q = q.parentPath) if (list.includes(q.node)) return list.indexOf(q.node); return -1; };
        const early = (r) => { const at = position(r); return at < k ? !(at >= 0 && definesFunction(list[at])) : at === k && r.node !== first.expression && r.node !== first.expression.left; };
        if ([...b.referencePaths, ...b.constantViolations].some(early)) continue;
        const only = b.constantViolations.length === 1;
        list[k] = t.variableDeclaration(d.kind === "var" ? "var" : only ? "const" : "let", [t.variableDeclarator(one.id, first.expression.right)]);
        t.inheritsComments(list[k], first);
        d.declarations = d.declarations.filter((x) => x !== one);
        joined++;
      }
      if (!d.declarations.length) { list.splice(i, 1); i--; }
    }
  };
  const root = programPath(ast, true);
  join(root);
  root.traverse({ BlockStatement: join, SwitchCase: join });
  return joined ? { title: "Join declarations with their values", why: `${joined} variable(s) declared apart from their first value` } : null;
}

/* ------------------------------------------------------------ last touches */

/** copies of variables that never change, wrappers and `return`s that do nothing */
export function tidyLeftovers(ast, { evidence, isMachineName }) {
  if (!evidence) return null;
  let copies = 0, wrappers = 0, functions = 0;
  let root = programPath(ast, true);
  const stable = (b) => b && (!b.constantViolations.length) && (b.kind === "param" || b.kind === "const" || b.kind === "let" || b.kind === "local" || b.path.isCatchClause());
  root.traverse({
    VariableDeclarator(p) {
      const { id, init } = p.node;
      if (id.type !== "Identifier" || init?.type !== "Identifier" || !isMachineName(id.name) || p.parentPath.parentPath.isFor() || p.parent.kind === "var") return;
      const b = p.scope.getBinding(id.name), from = p.scope.getBinding(init.name);
      if (!stable(b) || !stable(from) || b === from) return;
      if (b.referencePaths.some((r) => r.scope.getBinding(init.name) !== from || (r.parentPath.isObjectProperty() && r.parent.shorthand))) return;
      for (const r of b.referencePaths) r.replaceWith(t.identifier(init.name));
      for (const r of b.referencePaths) from.reference(r);
      p.remove();
      copies++;
    },
  });
  root = programPath(ast, true);
  const quietReturn = (s) => s?.type === "ReturnStatement" && !s.argument;
  root.traverse({
    Function: {
      exit(p) {
        if (p.node.body.type !== "BlockStatement") return;
        const list = p.node.body.body;
        while (quietReturn(list.at(-1))) { list.pop(); wrappers++; }
        // `(function () { (function () { … })(); })()`
        const only = list.length === 1 && list[0].type === "ExpressionStatement" && list[0].expression.type === "CallExpression" ? list[0].expression : null;
        const outer = p.parentPath.isCallExpression() && p.key === "callee" && p.parentPath.parentPath.isExpressionStatement();
        if (!only || !outer || only.callee.type !== "FunctionExpression" || only.arguments.length || p.node.params.length || only.callee.id || only.callee.params.length || only.callee.async || only.callee.generator || p.node.async || p.node.generator) return;
        p.node.body = only.callee.body;
        wrappers++;
      },
    },
    CallExpression(p) {
      // arguments a function has no parameters for
      const f = p.node.callee;
      if (f.type !== "FunctionExpression" || f.params.length || !p.node.arguments.length || !p.node.arguments.every((a) => isLiteralNode(a) || (a.type === "ObjectExpression" && !a.properties.length))) return;
      let uses = false;
      t.traverseFast(f, (n) => { if (n.type === "Identifier" && n.name === "arguments") uses = true; });
      if (uses) return;
      p.node.arguments = [];
      wrappers++;
    },
    ExpressionStatement(p) {
      // `void 53;`
      const e = p.node.expression;
      const value = e.type === "UnaryExpression" && e.operator === "void" ? e.argument : e;
      if (!Array.isArray(p.container) || !(isLiteralNode(value) || (value.type === "Identifier" && value.name === "undefined"))) return;
      p.remove();
      wrappers++;
    },
    VariableDeclaration(p) {
      const [d] = p.node.declarations;
      if (p.node.kind !== "const" || p.node.declarations.length !== 1 || d.id.type !== "Identifier" || d.init?.type !== "FunctionExpression" || d.init.id || !isMachineName(d.id.name) || !Array.isArray(p.container)) return;
      const { params, body, generator, async } = d.init;
      p.replaceWith(t.functionDeclaration(d.id, params, body, generator, async));
      functions++;
    },
  });
  const total = copies + wrappers + functions;
  return total ? { title: "Tidy up", why: `${copies} copy(ies) of variables that never change, ${wrappers} empty wrapper(s), value(s) or return(s), ${functions} function(s) written as constants` } : null;
}
