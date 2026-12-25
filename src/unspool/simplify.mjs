/**
 * Behaviour-preserving simplifications that do not care which tool produced
 * the code. Each returns {title, why} after mutating the AST, or null having
 * changed nothing.
 */
import { t, generate, programPath, SAFE_GLOBALS, isLiteralNode, isSelfContained, resultNode, literalTruth } from "./ast.mjs";
import { evaluateBatch } from "./sandbox.mjs";

/* ------------------------------------------------ constant expressions */

/** shape test before the (more expensive) scope check */
function mayBeConstant(n, depth = 0) {
  if (!n || depth > 40) return false;
  switch (n.type) {
    case "StringLiteral": case "NumericLiteral": case "BooleanLiteral": case "NullLiteral": case "RegExpLiteral": return true;
    case "Identifier": return SAFE_GLOBALS.has(n.name);
    case "FunctionExpression": case "ArrowFunctionExpression": return depth > 0;
    case "ArrayExpression": return n.elements.every((e) => e && mayBeConstant(e, depth + 1));
    case "ObjectExpression": return n.properties.length === 0;
    case "TemplateLiteral": return n.expressions.every((e) => mayBeConstant(e, depth + 1));
    case "UnaryExpression": return n.operator !== "delete" && mayBeConstant(n.argument, depth + 1);
    case "BinaryExpression": case "LogicalExpression": return mayBeConstant(n.left, depth + 1) && mayBeConstant(n.right, depth + 1);
    case "ConditionalExpression": return [n.test, n.consequent, n.alternate].every((x) => mayBeConstant(x, depth + 1));
    case "MemberExpression": return mayBeConstant(n.object, depth + 1) && (!n.computed || mayBeConstant(n.property, depth + 1));
    case "CallExpression": return (n.callee.type === "MemberExpression" || n.callee.type === "Identifier" || t.isFunction(n.callee)) && mayBeConstant(n.callee, depth + 1) && n.arguments.every((a) => mayBeConstant(a, depth + 1));
    case "NewExpression": return t.isIdentifier(n.callee, { name: "RegExp" }) && n.arguments.every((a) => mayBeConstant(a, depth + 1));
    default: return false;
  }
}

/** readable constants such as `60 * 60 * 24` stay, unless the code is obfuscated */
function worthFolding(n, evidence) {
  if (isLiteralNode(n) || t.isTemplateLiteral(n)) return false;
  if (t.isArrayExpression(n) || t.isObjectExpression(n) || t.isFunction(n) || t.isIdentifier(n)) return false;
  if (t.isUnaryExpression(n) && (n.operator === "void" || n.operator === "typeof" && t.isIdentifier(n.argument))) return false;
  if (t.isCallExpression(n)) return true;
  return evidence;
}

export function foldConstants(ast, { QuickJS, evidence }) {
  const root = programPath(ast);
  const found = [];
  root.traverse({
    Expression(p) {
      if (p.isNewExpression()) return; // an object, only useful inside a larger constant
      if (found.length >= 20000 || !mayBeConstant(p.node) || !worthFolding(p.node, evidence)) return;
      // not where the value's identity or `this` matters
      if ((p.key === "callee" && (p.parentPath.isCallExpression() || p.parentPath.isNewExpression())) || (p.key === "left" && p.parentPath.isAssignmentExpression())) return;
      if (p.parentPath.isUpdateExpression() || p.parentPath.isUnaryExpression({ operator: "delete" }) || p.parentPath.isExpressionStatement()) return;
      if (!isSelfContained(p)) return;
      found.push(p);
      p.skip();
    },
  });
  if (!found.length) return null;
  const sources = found.map((p) => generate(p.node, { compact: true, comments: false }));
  const results = evaluateBatch(QuickJS, "", sources);
  if (!results) return null;
  let folded = 0;
  found.forEach((p, i) => {
    const r = results[i];
    // never grow the program (e.g. "x".repeat(1e6))
    if (!r || ((r[0] === "s" || r[0] === "a") && JSON.stringify(r[1]).length > sources[i].length * 3 + 64)) return;
    // arrays are only worth materialising where the source built one from a string
    if (r[0] === "a" && !(t.isCallExpression(p.node) && p.node.callee.property?.name === "split")) return;
    if (r[0] === "a" && !p.parentPath.isVariableDeclarator()) return;
    const node = resultNode(r);
    if (!node || generate(node, { compact: true }) === sources[i]) return;
    p.replaceWith(node);
    folded++;
  });
  return folded ? { title: "Fold constant expressions", why: `${folded} expression(s) built only from literals and builtins (charcode / base64 / XOR / string-method encodings) replaced by their value` } : null;
}

/* ------------------------------------- constant variables, proxy wrappers */

const staticKey = (m) => (m.computed ? (t.isStringLiteral(m.property) || t.isNumericLiteral(m.property) ? String(m.property.value) : null) : m.property.name);
const pureArg = (n) => t.isIdentifier(n) || isLiteralNode(n);
const isWriteTarget = (member) =>
  (member.parentPath.isAssignmentExpression() && member.key === "left") || member.parentPath.isUpdateExpression() || member.parentPath.isUnaryExpression({ operator: "delete" });

/** `function (a, b) { return a + b; }` shapes that can be inlined at a call */
function proxyOf(fn) {
  if (!t.isFunction(fn) || fn.async || fn.generator || !fn.params.every((p) => t.isIdentifier(p))) return null;
  let body = fn.body;
  if (t.isBlockStatement(body)) {
    if (body.body.length !== 1 || !t.isReturnStatement(body.body[0]) || !body.body[0].argument) return null;
    body = body.body[0].argument;
  }
  const params = fn.params.map((p) => p.name);
  const uses = [];
  const free = [];
  let ok = true;
  let size = 0;
  (function walk(n, parent, key) {
    if (++size > 40) ok = false;
    if (!ok) return;
    if (t.isFunction(n) || t.isThisExpression(n) || t.isAssignmentExpression(n) || t.isUpdateExpression(n)) return void (ok = false);
    if (t.isIdentifier(n)) {
      if ((t.isMemberExpression(parent) && key === "property" && !parent.computed) || (t.isObjectProperty(parent) && key === "key")) return;
      if (params.includes(n.name)) uses.push(n.name);
      else free.push(n.name);
      return;
    }
    for (const k of t.VISITOR_KEYS[n.type]) for (const c of [].concat(n[k])) if (c) walk(c, n, k);
  })(body, null, null);
  if (!ok) return null;
  // only the pass-through shapes obfuscators generate: `a(b, c)`, `a + b`.
  // A function that adds text or logic of its own belongs to the program.
  const operand = (n) => t.isIdentifier(n) && params.includes(n.name);
  const passThrough = t.isCallExpression(body) || ((t.isBinaryExpression(body) || t.isLogicalExpression(body)) && operand(body.left) && operand(body.right));
  if (!passThrough || (t.isCallExpression(body) && !params.length)) return null;
  const inOrder = uses.length === params.length && uses.every((u, i) => u === params[i]) && !t.isLogicalExpression(body) && !t.isConditionalExpression(body);
  return { params, body, free, inOrder };
}

function substitute(proxy, args) {
  const map = new Map(proxy.params.map((p, i) => [p, args[i]]));
  return (function walk(n, parent, key) {
    if (t.isIdentifier(n)) {
      if ((t.isMemberExpression(parent) && key === "property" && !parent.computed) || (t.isObjectProperty(parent) && key === "key")) return n;
      const rep = map.get(n.name);
      if (!rep) return n;
      // calling a member passed as an argument must not bind `this`
      if (t.isCallExpression(parent) && key === "callee" && t.isMemberExpression(rep)) return t.sequenceExpression([t.numericLiteral(0), rep]);
      return rep;
    }
    for (const k of t.VISITOR_KEYS[n.type]) {
      if (Array.isArray(n[k])) n[k] = n[k].map((c) => (c ? walk(c, n, k) : c));
      else if (n[k]) n[k] = walk(n[k], n, k);
    }
    return n;
  })(t.cloneNode(proxy.body, true), null, null);
}

/** can the call at `site` be replaced by the proxy body without changing meaning? */
function canInline(proxy, fnScope, site) {
  const args = site.node.arguments;
  if (args.length !== proxy.params.length || args.some((a) => t.isSpreadElement(a))) return false;
  if (!proxy.inOrder && !args.every(pureArg)) return false;
  return proxy.free.every((name) => site.scope.getBinding(name) === fnScope.getBinding(name));
}

export function inlineProxies(ast, { isMachineName, evidence }) {
  if (!evidence) return null;
  const root = programPath(ast);
  const count = { constants: 0, members: 0, calls: 0 };
  const bindings = new Set();
  root.traverse({
    Scopable(p) {
      for (const b of Object.values(p.scope.bindings)) bindings.add(b);
    },
  });
  for (const b of Object.values(root.scope.bindings)) bindings.add(b);
  const removeDecl = (b) => {
    if (b.path.removed) return;
    b.path.remove();
  };
  for (const b of bindings) {
    const p = b.path;
    if (p.removed || b.constantViolations.length || !isMachineName(b.identifier.name)) continue;
    if (!(p.isVariableDeclarator() && t.isIdentifier(p.node.id)) && !p.isFunctionDeclaration()) continue;
    if (p.parentPath.parentPath?.isForXStatement() || p.parentPath.isExportDeclaration()) continue;
    const init = p.isFunctionDeclaration() ? p.node : p.node.init;
    const refs = b.referencePaths.filter((r) => !r.removed);
    if (!init || !refs.length) continue;
    // `var` is undefined above its declaration; `const` cannot be read there at all
    const after = (r) => p.isFunctionDeclaration() || (b.kind === "const" && r.scope.getFunctionParent() !== p.scope.getFunctionParent()) || r.node.start === undefined || p.node.end === undefined || r.node.start >= p.node.end;
    if (!refs.every(after)) continue;

    if (isLiteralNode(init)) {
      if (t.isStringLiteral(init) && init.value.length > 200 && refs.length > 1) continue;
      for (const r of refs) r.replaceWith(t.cloneNode(init));
      count.constants += refs.length;
      removeDecl(b);
    } else if (t.isArrayExpression(init) && init.elements.every((e) => e && isLiteralNode(e))) {
      const ok = refs.every((r) => {
        const m = r.parentPath;
        return m.isMemberExpression() && r.key === "object" && !isWriteTarget(m) && t.isNumericLiteral(m.node.property) && m.node.computed && init.elements[m.node.property.value];
      });
      if (!ok) continue;
      for (const r of refs) r.parentPath.replaceWith(t.cloneNode(init.elements[r.parentPath.node.property.value]));
      count.members += refs.length;
      removeDecl(b);
    } else if (t.isObjectExpression(init) && init.properties.length) {
      const entries = new Map();
      for (const prop of init.properties) {
        if (!t.isObjectProperty(prop) || (prop.computed && !t.isStringLiteral(prop.key))) { entries.clear(); break; }
        const key = prop.key.name ?? String(prop.key.value);
        const value = isLiteralNode(prop.value) ? { literal: prop.value } : { proxy: proxyOf(prop.value) };
        if (key === "__proto__" || (!value.literal && !value.proxy)) { entries.clear(); break; }
        entries.set(key, value);
      }
      if (!entries.size) continue;
      const plan = [];
      const ok = refs.every((r) => {
        const m = r.parentPath;
        if (!m.isMemberExpression() || r.key !== "object" || isWriteTarget(m)) return false;
        const e = entries.get(staticKey(m.node));
        if (!e) return false;
        const call = m.parentPath;
        if (e.proxy) {
          if (!(call.isCallExpression() && m.key === "callee") || !canInline(e.proxy, p.scope, call)) return false;
          plan.push({ call, e });
        } else plan.push({ m, e });
        return true;
      });
      if (!ok) continue;
      // innermost first, so nested wrapper calls compose
      plan.sort((x, y) => (y.call || y.m).getAncestry().length - (x.call || x.m).getAncestry().length);
      for (const { call, m, e } of plan) {
        if (m) m.replaceWith(t.cloneNode(e.literal));
        else call.replaceWith(substitute(e.proxy, call.node.arguments));
      }
      count.members += plan.length;
      removeDecl(b);
    } else {
      const proxy = proxyOf(init);
      if (!proxy || proxy.free.includes(b.identifier.name)) continue;
      if (!refs.every((r) => r.parentPath.isCallExpression() && r.key === "callee" && canInline(proxy, p.scope, r.parentPath))) continue;
      const calls = refs.map((r) => r.parentPath).sort((x, y) => y.getAncestry().length - x.getAncestry().length);
      for (const call of calls) call.replaceWith(substitute(proxy, call.node.arguments));
      count.calls += calls.length;
      removeDecl(b);
    }
  }
  const total = count.constants + count.members + count.calls;
  return total ? { title: "Inline constants and proxy wrappers", why: `${count.constants} constant variable use(s), ${count.members} constant table / storage-object access(es), ${count.calls} pass-through wrapper call(s)` } : null;
}

/* ----------------------------------------------- opaque predicates, dead code */

/** does removing `node` take away a declaration that code outside it still uses? */
const hoists = (node, scope) => {
  const names = new Set();
  let unknown = false;
  (function walk(n) {
    if (t.isFunctionDeclaration(n)) return void names.add(n.id.name);
    if (t.isFunction(n)) return;
    if (t.isVariableDeclaration(n, { kind: "var" })) for (const id of Object.keys(t.getBindingIdentifiers(n))) names.add(id);
    for (const k of t.VISITOR_KEYS[n.type] ?? []) for (const c of [].concat(n[k])) if (c) walk(c);
  })(node);
  const inside = (p) => !!p.find((q) => q.node === node);
  for (const name of names) {
    const b = scope.getBinding(name);
    if (!b) unknown = true;
    else if (inside(b.path) && ![...b.referencePaths, ...b.constantViolations].every(inside)) unknown = true;
  }
  return unknown;
};
const lexical = (body) => body.some((s) => t.isFunctionDeclaration(s) || t.isClassDeclaration(s) || (t.isVariableDeclaration(s) && s.kind !== "var"));

export function removeDeadBranches(ast) {
  const root = programPath(ast);
  let branches = 0;
  let unreachable = 0;
  const replaceWithBranch = (p, node) => {
    if (!node) return p.remove();
    if (t.isBlockStatement(node) && !lexical(node.body) && (p.parentPath.isBlockStatement() || p.parentPath.isProgram())) {
      if (node.body.length) p.replaceWithMultiple(node.body);
      else p.remove();
    } else p.replaceWith(node);
  };
  root.traverse({
    IfStatement: {
      exit(p) {
        const v = literalTruth(p.node.test);
        if (v === null) return;
        const dead = v ? p.node.alternate : p.node.consequent;
        if (dead && hoists(dead, p.scope)) return;
        branches++;
        replaceWithBranch(p, v ? p.node.consequent : p.node.alternate);
      },
    },
    ConditionalExpression: {
      exit(p) {
        const v = literalTruth(p.node.test);
        if (v === null) return;
        branches++;
        p.replaceWith(v ? p.node.consequent : p.node.alternate);
      },
    },
    LogicalExpression: {
      exit(p) {
        if (p.node.operator === "??") return;
        const v = literalTruth(p.node.left);
        if (v === null) return;
        branches++;
        p.replaceWith(v === (p.node.operator === "&&") ? p.node.right : p.node.left);
      },
    },
    WhileStatement(p) {
      if (literalTruth(p.node.test) !== false || hoists(p.node.body, p.scope)) return;
      branches++;
      p.remove();
    },
    "BlockStatement|SwitchCase"(p) {
      const list = p.node.body || p.node.consequent;
      const cut = list.findIndex((s) => t.isReturnStatement(s) || t.isThrowStatement(s) || t.isBreakStatement(s) || t.isContinueStatement(s));
      if (cut < 0) return;
      const keep = list.filter((s, i) => i <= cut || hoists(s, p.scope) || lexical([s]));
      unreachable += list.length - keep.length;
      if (keep.length !== list.length) list.splice(0, list.length, ...keep);
    },
  });
  return branches || unreachable ? { title: "Remove opaque predicates and dead code", why: `${branches} branch(es) whose condition is a constant, ${unreachable} unreachable statement(s)` } : null;
}

/* ----------------------------------------------- switch-based flattening */

/** the switch driving a `while` / `for` dispatcher loop, plus what follows it in the body */
function dispatcher(loop) {
  if (!(t.isWhileStatement(loop) || t.isForStatement(loop))) return null;
  const body = t.isBlockStatement(loop.body) ? loop.body.body : [loop.body];
  if (!t.isSwitchStatement(body[0])) return null;
  const rest = body.slice(1);
  if (rest.length > 1 || (rest.length === 1 && !(t.isBreakStatement(rest[0]) && !rest[0].label))) return null;
  return { sw: body[0], breaksAfter: rest.length === 1 };
}

/** would `stmts` change meaning if lifted out of the switch and loop? */
function escapes(stmts) {
  let bad = false;
  const walk = (n, inLoop, inSwitch) => {
    if (bad || !n || t.isFunction(n)) return;
    if ((t.isBreakStatement(n) && (n.label || (!inLoop && !inSwitch))) || (t.isContinueStatement(n) && (n.label || !inLoop))) return void (bad = true);
    inLoop ||= t.isLoop(n);
    inSwitch ||= t.isSwitchStatement(n);
    for (const k of t.VISITOR_KEYS[n.type]) for (const c of [].concat(n[k])) if (c) walk(c, inLoop, inSwitch);
  };
  stmts.forEach((s) => walk(s, false, false));
  return bad;
}

function caseMap(sw) {
  const map = new Map();
  for (const c of sw.cases) {
    if (!c.test || !(t.isStringLiteral(c.test) || t.isNumericLiteral(c.test)) || map.has(c.test.value)) return null;
    map.set(c.test.value, c.consequent.length === 1 && t.isBlockStatement(c.consequent[0]) && !lexical(c.consequent[0].body) ? c.consequent[0].body : c.consequent);
  }
  return map;
}

/** `switch (order[i++])` with a constant order */
function sequenceOrder(loopPath, d) {
  const disc = d.sw.discriminant;
  if (!t.isMemberExpression(disc, { computed: true }) || !t.isIdentifier(disc.object) || !t.isUpdateExpression(disc.property, { operator: "++", prefix: false }) || !t.isIdentifier(disc.property.argument)) return null;
  const orderB = loopPath.scope.getBinding(disc.object.name);
  const indexB = loopPath.scope.getBinding(disc.property.argument.name);
  if (!orderB?.path.isVariableDeclarator() || !indexB?.path.isVariableDeclarator()) return null;
  let init = orderB.path.node.init;
  if (t.isCallExpression(init) && t.isStringLiteral(init.callee.object) && (init.callee.property.value ?? init.callee.property.name) === "split" && t.isStringLiteral(init.arguments[0]))
    init = t.arrayExpression(init.callee.object.value.split(init.arguments[0].value).map((v) => t.stringLiteral(v)));
  if (!t.isArrayExpression(init) || !init.elements.every((e) => t.isStringLiteral(e) || t.isNumericLiteral(e))) return null;
  if (indexB.path.node.init?.value !== 0 || orderB.referencePaths.length !== 1 || indexB.constantViolations.length !== 1) return null;
  const cases = caseMap(d.sw);
  if (!cases) return null;
  const out = [];
  for (const { value } of init.elements) {
    const stmts = cases.get(value);
    if (!stmts) return null;
    const last = stmts[stmts.length - 1];
    if (t.isContinueStatement(last) && !last.label) out.push(...stmts.slice(0, -1));
    else if (t.isReturnStatement(last) || t.isThrowStatement(last)) {
      out.push(...stmts);
      return { stmts: out, bindings: [orderB, indexB] };
    } else return null;
  }
  return d.breaksAfter ? { stmts: out, bindings: [orderB, indexB] } : null;
}

/**
 * `for (i = 0; i < order.length; i++) switch (order[i]) { … }`: walk the list
 * the way the loop does and put the cases down in that order.
 */
function walkedList(loopPath, d) {
  const loop = loopPath.node;
  const disc = d.sw.discriminant;
  if (d.breaksAfter || !t.isMemberExpression(disc, { computed: true }) || !t.isIdentifier(disc.object)) return null;
  const steps = (n) => t.isUpdateExpression(n, { operator: "++" }) && t.isIdentifier(n.argument) ? n.argument.name : null;
  const inside = steps(disc.property);
  const name = inside ?? (t.isIdentifier(disc.property) ? disc.property.name : null);
  if (!name || (inside ? disc.property.prefix || loop.update : steps(loop.update) !== name)) return null;
  const { scope } = loopPath.get("body");
  const list = scope.getBinding(disc.object.name), index = scope.getBinding(name);
  const values = list?.path.isVariableDeclarator() && !list.constantViolations.length ? list.path.node.init : null;
  if (!t.isArrayExpression(values) || !values.elements.length || !values.elements.every((e) => t.isStringLiteral(e) || t.isNumericLiteral(e))) return null;
  if (!index?.path.isVariableDeclarator() || index.path.node.init?.value !== 0 || index.constantViolations.length !== 1) return null;
  const { test } = loop;
  const measured = t.isBinaryExpression(test, { operator: "<" }) && t.isIdentifier(test.left, { name }) && t.isMemberExpression(test.right) && t.isIdentifier(test.right.object, { name: disc.object.name }) && (test.right.property.name ?? test.right.property.value) === "length";
  // the list and the index are there for this loop only
  if (!measured || list.referencePaths.length !== 2 || index.referencePaths.length !== 2 + (inside ? 0 : 1)) return null;
  if (loop.init ? index.path.parent !== loop.init : index.path.parentPath.container !== loopPath.container) return null;
  if (loop.init && loop.init.declarations.length !== 1) return null;
  const cases = new Map();
  let fallback = null;
  for (const c of d.sw.cases) {
    if (!c.test) fallback = c.consequent;
    else if (!(t.isStringLiteral(c.test) || t.isNumericLiteral(c.test)) || cases.has(c.test.value)) return null;
    else cases.set(c.test.value, c.consequent);
  }
  const out = [];
  const used = new Set();
  for (const { value } of values.elements) {
    let stmts = cases.has(value) ? cases.get(value) : fallback;
    if (!stmts) continue;
    if (used.has(stmts)) return null;
    used.add(stmts);
    let last = stmts[stmts.length - 1];
    if (t.isBlockStatement(last) && stmts.length === 1) last = last.body[last.body.length - 1];
    if (last && !t.isBreakStatement(last) && !t.isContinueStatement(last) && !t.isReturnStatement(last) && !t.isThrowStatement(last) && stmts !== d.sw.cases[d.sw.cases.length - 1].consequent) return null;
    const leaves = (n) => (t.isBreakStatement(n) || t.isContinueStatement(n)) && !n.label;
    if (stmts.length && leaves(stmts[stmts.length - 1])) stmts = stmts.slice(0, -1);
    if (stmts.length === 1 && t.isBlockStatement(stmts[0])) {
      const inner = stmts[0].body.length && leaves(stmts[0].body[stmts[0].body.length - 1]) ? stmts[0].body.slice(0, -1) : stmts[0].body;
      stmts = lexical(inner) ? [t.blockStatement(inner)] : inner;
    } else if (lexical(stmts)) return null; // declared for the whole switch
    out.push(...stmts);
    if (t.isReturnStatement(last) || t.isThrowStatement(last)) break;
  }
  return { stmts: out, bindings: loop.init ? [list] : [list, index] };
}

/** `while (s !== END) switch (s) { case 3: ...; s = 7; break; }` with literal transitions */
function stateMachine(loopPath, d) {
  const loop = loopPath.node;
  const disc = d.sw.discriminant;
  if (!t.isIdentifier(disc) || d.breaksAfter) return null;
  const binding = loopPath.scope.getBinding(disc.name);
  if (!binding?.path.isVariableDeclarator() || !isLiteralNode(binding.path.node.init)) return null;
  const inLoop = (p) => !!p.find((q) => q.node === loop);
  // every use of the state must belong to the machine
  if (![...binding.referencePaths, ...binding.constantViolations].every(inLoop)) return null;
  const cases = caseMap(d.sw);
  if (!cases) return null;
  const test = loop.test;
  let end = null;
  if (test && literalTruth(test) !== true) {
    if (!t.isBinaryExpression(test) || !["!==", "!="].includes(test.operator) || !t.isIdentifier(test.left, { name: disc.name }) || !isLiteralNode(test.right)) return null;
    end = test.right.value;
  }
  if (loop.init || loop.update) return null;
  const out = [];
  const seen = new Set();
  let state = binding.path.node.init.value;
  while (state !== end || end === null) {
    if (seen.has(state)) return null; // a real loop in the original program
    seen.add(state);
    const stmts = cases.get(state);
    if (!stmts) return null;
    const last = stmts[stmts.length - 1];
    if (t.isReturnStatement(last) || t.isThrowStatement(last)) {
      out.push(...stmts);
      break;
    }
    if (!(t.isBreakStatement(last) || t.isContinueStatement(last)) || last.label) return null;
    const prev = stmts[stmts.length - 2];
    if (t.isExpressionStatement(prev) && t.isAssignmentExpression(prev.expression, { operator: "=" }) && t.isIdentifier(prev.expression.left, { name: disc.name }) && isLiteralNode(prev.expression.right)) {
      state = prev.expression.right.value;
      out.push(...stmts.slice(0, -2));
    } else return null;
  }
  let usesState = false;
  for (const s of out) t.traverseFast(s, (n) => void (usesState ||= n.type === "Identifier" && n.name === disc.name));
  return usesState ? null : { stmts: out, bindings: [binding] };
}

export function unflattenSwitches(ast) {
  const root = programPath(ast);
  let machines = 0;
  root.traverse({
    Loop: {
      exit(p) {
        const d = dispatcher(p.node);
        if (!d || !(p.parentPath.isBlockStatement() || p.parentPath.isProgram())) return;
        const r = sequenceOrder(p, d) || stateMachine(p, d) || walkedList(p, d);
        if (!r || escapes(r.stmts)) return;
        if (r.stmts.length) p.replaceWithMultiple(r.stmts);
        else p.remove();
        for (const b of r.bindings) if (!b.path.removed) b.path.remove();
        machines++;
      },
    },
  });
  return machines ? { title: "Unflatten switch control flow", why: `${machines} dispatcher loop(s) whose execution order is fixed by constants` } : null;
}

/* ------------------------------------------------------- anti-debugging */

const onlyDebugger = (code) => /^[\s;]*(debugger[\s;]*)+$/.test(code);

export function removeAntiDebug(ast) {
  const root = programPath(ast);
  let removed = 0;
  const emptyFn = (f) => t.isFunction(f) && t.isBlockStatement(f.body) && f.body.body.every((s) => t.isDebuggerStatement(s) || t.isEmptyStatement(s));
  root.traverse({
    DebuggerStatement(p) {
      removed++;
      p.remove();
    },
    CallExpression: {
      exit(p) {
        if (!p.parentPath.isExpressionStatement()) return;
        const { callee, arguments: args } = p.node;
        // setInterval(function () { debugger }, n) / setInterval("debugger", n)
        if (t.isIdentifier(callee) && /^set(Interval|Timeout)$/.test(callee.name) && !p.scope.getBinding(callee.name)) {
          if ((args[0] && emptyFn(args[0])) || (t.isStringLiteral(args[0]) && onlyDebugger(args[0].value))) {
            removed++;
            p.parentPath.remove();
          }
          return;
        }
        // Function("debugger")() and x.constructor("debugger").call(...)
        let inner = callee;
        if (t.isMemberExpression(inner) && ["call", "apply"].includes(inner.property.name ?? inner.property.value)) inner = inner.object;
        if (!t.isCallExpression(inner) || !t.isStringLiteral(inner.arguments[0]) || !onlyDebugger(inner.arguments[0].value)) return;
        const c = inner.callee;
        if (t.isIdentifier(c, { name: "Function" }) || (t.isMemberExpression(c) && (c.property.name ?? c.property.value) === "constructor")) {
          removed++;
          p.parentPath.remove();
        }
      },
    },
  });
  return removed ? { title: "Remove anti-debugging traps", why: `${removed} debugger statement(s) / self-triggering debugger calls` } : null;
}

/* ------------------------------------------------------ readable literals */

export function normalizeLiterals(ast, { evidence }) {
  if (!evidence) return null;
  let escapesCleared = 0;
  let members = 0;
  let patterns = 0;
  programPath(ast).traverse({
    NewExpression(p) {
      const { callee, arguments: args } = p.node;
      if (!t.isIdentifier(callee, { name: "RegExp" }) || p.scope.getBinding("RegExp") || !args.length || args.length > 2 || !args.every((a) => t.isStringLiteral(a)) || !args[0].value) return;
      let made;
      try {
        made = new RegExp(args[0].value, args[1]?.value ?? "");
      } catch {
        return; // the program is meant to fail here
      }
      p.replaceWith(t.regExpLiteral(made.source, made.flags));
      patterns++;
    },
  });
  t.traverseFast(ast.program, (n) => {
    if ((n.type === "StringLiteral" || n.type === "NumericLiteral") && n.extra?.raw) {
      if (n.type === "StringLiteral" ? /\\(x[0-9a-fA-F]{2}|u[0-9a-fA-F]{4}|u\{)/.test(n.extra.raw) : /^0[xXbBoO]/.test(n.extra.raw)) {
        delete n.extra;
        escapesCleared++;
      }
    } else if ((n.type === "MemberExpression" || n.type === "OptionalMemberExpression") && n.computed && n.property.type === "StringLiteral" && t.isValidIdentifier(n.property.value, false)) {
      n.property = t.identifier(n.property.value);
      n.computed = false;
      members++;
    }
  });
  return escapesCleared || members || patterns ? { title: "Decode escapes and property names", why: `${escapesCleared} hex / unicode escaped literal(s), ${members} bracket property access(es), ${patterns} regular expression(s) built from text` } : null;
}
