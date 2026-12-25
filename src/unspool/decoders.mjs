/**
 * Generic string-decoder inlining, by dataflow instead of by shape.
 *
 * A "decoder" is any function that is called with constant arguments and whose
 * whole dependency closure (tables, helpers, one-off setup such as an array
 * rotator) touches nothing but safe builtins. The closure is run inside the
 * sandbox, every constant call is evaluated in one batch, and the results are
 * written back in place of the calls.
 */
import { t, generate, programPath, SAFE_GLOBALS, isLiteralNode, resultNode } from "./ast.mjs";
import { evaluateBatch } from "./sandbox.mjs";

const MUTATORS = new Set(["push", "pop", "shift", "unshift", "splice", "reverse", "sort", "fill", "set", "add", "delete"]);
const MAX_CALLS = 20000;
const DECODER_HINT = /fromCharCode|charCodeAt|\batob\b|decodeURIComponent|unescape|\.split\(|\.shift\(|\[\s*["']|["'`]\s*\[[^;]*\^/;

/**
 * What a decoder may look at without that making it impure: keys are often
 * mixed with a fingerprint of the machine. Reading is fine, calling or changing
 * is not, and the result only counts if another machine gives the same one.
 */
const MACHINE = new Set(["navigator", "screen", "document", "devicePixelRatio", "innerWidth", "innerHeight", "outerWidth", "outerHeight", "Buffer"]);
const OTHER_MACHINE = `globalThis.screen = { width: 1919, height: 1079, colorDepth: 24 };
globalThis.navigator = { language: "xx-YY", languages: ["xx-YY", "zz"], hardwareConcurrency: 7, userAgent: "other", platform: "other", maxTouchPoints: 3 };
globalThis.devicePixelRatio = 2; globalThis.innerWidth = 801; globalThis.innerHeight = 603; globalThis.outerWidth = 907; globalThis.outerHeight = 705;\n`;
function onlyLooksAt(p) {
  let up = p.parentPath;
  if (!up.isMemberExpression() || p.key !== "object") return !up.isAssignmentExpression() && !up.isUpdateExpression() && !(up.isCallExpression() || up.isNewExpression());
  if (p.node.name === "Buffer") return t.isIdentifier(up.node.property, { name: "from" });
  let key = up.key;
  while (up.isMemberExpression()) {
    key = up.key;
    up = up.parentPath;
  }
  return !(up.isAssignmentExpression() && key === "left") && !up.isUpdateExpression() && !up.isUnaryExpression({ operator: "delete" }) && !(up.isCallExpression() && key === "callee");
}

const isStatementInList = (p) => Array.isArray(p.container) && p.listKey === "body";
/** the enclosing statement (member of a statement list) */
function statementOf(path) {
  return path.find((p) => p.isProgram() || (isStatementInList(p) && p.isStatement()));
}

function declaringStatement(binding) {
  const p = binding.path;
  if (p.isFunctionDeclaration() || p.isClassDeclaration()) return isStatementInList(p) ? p : null;
  if (p.isVariableDeclarator()) {
    const d = p.parentPath;
    return isStatementInList(d) ? d : null;
  }
  return null;
}

/** is `ref` (a reference outside the closure) a mutation of the value? */
function mutates(ref) {
  const parent = ref.parentPath;
  if (!parent.isMemberExpression() || ref.key !== "object") return false;
  const up = parent.parentPath;
  if (up.isAssignmentExpression() && parent.key === "left") return true;
  if (up.isUpdateExpression() || up.isUnaryExpression({ operator: "delete" })) return true;
  const prop = parent.node.computed ? parent.node.property.value : parent.node.property.name;
  return up.isCallExpression() && parent.key === "callee" && MUTATORS.has(prop);
}

const within = (path, statements) => !!path.find((p) => statements.has(p.node));

/** every binding a statement reads or writes that is declared outside it, or null if it uses something unsafe */
function outsideBindings(statement) {
  const out = new Set();
  out.machine = false;
  let ok = true;
  const root = statement.node;
  const visit = (p, name) => {
    const b = p.scope.getBinding(name);
    if (!b) {
      const plain = name === "Function" && p.parentPath.isMemberExpression() && p.key === "object" && t.isIdentifier(p.parent.property, { name: "prototype" });
      if (MACHINE.has(name) && onlyLooksAt(p)) out.machine = true;
      else if (!SAFE_GLOBALS.has(name) && !plain) ok = false;
      return;
    }
    if (!b.path.find((q) => q.node === root)) out.add(b);
  };
  statement.traverse({
    ReferencedIdentifier(p) {
      visit(p, p.node.name);
    },
    "AssignmentExpression|UpdateExpression"(p) {
      const target = p.node.left || p.node.argument;
      if (t.isIdentifier(target)) visit(p, target.name);
    },
    "AwaitExpression|YieldExpression|DebuggerStatement|MetaProperty"() {
      ok = false;
    },
  });
  if (statement.isFunctionDeclaration()) {
    const self = statement.parentPath.scope.getBinding(root.id.name);
    out.delete(self);
  }
  return ok ? out : null;
}

/** statements needed to evaluate `binding`, or null if it cannot be isolated */
export function closureOf(binding, cache) {
  if (cache.has(binding)) return cache.get(binding);
  const statements = new Map(); // node -> path
  const bindings = new Set();
  const work = [binding];
  let failed = false;

  const addStatement = (st) => {
    if (statements.has(st.node)) return true;
    const free = outsideBindings(st);
    if (!free) return false;
    statements.set(st.node, st);
    work.push(...free);
    // a multi-declarator `var a = .., b = ..` declares several bindings at once
    for (const id of Object.keys(st.getBindingIdentifiers())) {
      const b = st.scope.getBinding(id);
      if (b && declaringStatement(b)?.node === st.node) work.push(b);
    }
    return true;
  };

  while (work.length && !failed) {
    const b = work.pop();
    if (bindings.has(b)) continue;
    bindings.add(b);
    const decl = declaringStatement(b);
    if (!decl || statements.size > 200 || !addStatement(decl)) {
      failed = true;
      break;
    }
    // one-off setup next to the declaration: rotators, table fills, self-wrapping
    for (const ref of [...b.referencePaths, ...b.constantViolations]) {
      let st = statementOf(ref);
      while (st && !st.isProgram() && st.parentPath.node !== decl.parentPath.node) st = statementOf(st.parentPath);
      if (!st || st.isProgram() || statements.has(st.node) || !st.isExpressionStatement()) continue;
      let e = st.node.expression;
      if (t.isUnaryExpression(e)) e = e.argument;
      const isSetup =
        (t.isCallExpression(e) && t.isFunction(e.callee)) ||
        t.isAssignmentExpression(e) ||
        (t.isCallExpression(e) && t.isMemberExpression(e.callee) && MUTATORS.has(e.callee.property.name ?? e.callee.property.value));
      if (isSetup) addStatement(st); // impure ones are simply program code
    }
  }
  if (!failed)
    for (const b of bindings)
      if (b.constantViolations.some((w) => !within(w, statements)) || b.referencePaths.some((r) => !within(r, statements) && mutates(r))) failed = true;
  const result = failed ? null : { statements, bindings };
  cache.set(binding, result);
  return result;
}

const constantArg = (n) => (t.isArrayExpression(n) && n.elements.length > 0 && n.elements.every((e) => e && constantArg(e))) || isLiteralNode(n) || t.isBigIntLiteral(n) || (t.isBinaryExpression(n) && constantArg(n.left) && constantArg(n.right));

/** follow `var alias = decoder;` */
function resolveFunction(binding, depth = 0) {
  if (!binding || depth > 8) return null;
  const p = binding.path;
  if (p.isFunctionDeclaration()) return binding;
  if (!p.isVariableDeclarator() || !t.isIdentifier(p.node.id)) return null;
  const init = p.node.init;
  if (t.isFunction(init) || (t.isCallExpression(init) && t.isFunction(init.callee))) return binding;
  if (t.isIdentifier(init) && !binding.constantViolations.length) return resolveFunction(p.scope.getBinding(init.name), depth + 1) && binding;
  return null;
}

/** `var n = decoder; … n(1)` -> `decoder(1)`: local aliases reuse the same few names */
function unalias(root) {
  let changed = false;
  root.traverse({
    CallExpression(p) {
      const { callee, arguments: args } = p.node;
      if (!t.isIdentifier(callee) || !args.length || !args.every(constantArg)) return;
      let binding = p.scope.getBinding(callee.name);
      const first = binding;
      for (let depth = 0; binding && depth < 8; depth++) {
        const d = binding.path;
        if (!d.isVariableDeclarator() || !t.isIdentifier(d.node.id) || !t.isIdentifier(d.node.init) || binding.constantViolations.length) break;
        binding = d.scope.getBinding(d.node.init.name);
      }
      if (!binding || binding === first || !binding.path.isFunctionDeclaration() || binding.constantViolations.length) return;
      const { name } = binding.identifier;
      if (p.scope.getBinding(name) !== binding) return;
      p.node.callee = t.identifier(name);
      changed = true;
    },
  });
  return changed;
}

/** `var a = f, b = {…};` -> one statement each, so that each can be taken alone */
function splitDeclarations(root) {
  root.traverse({
    VariableDeclaration(p) {
      if (p.node.declarations.length < 2 || !isStatementInList(p)) return;
      p.replaceWithMultiple(p.node.declarations.map((d) => t.variableDeclaration(p.node.kind, [d])));
    },
  });
}

export function inlineDecoders(ast, { QuickJS, isMachineName, evidence }) {
  let root = programPath(ast);
  splitDeclarations(root);
  root = programPath(ast, true);
  if (unalias(root)) root = programPath(ast, true);
  const closures = new Map();
  const sites = [];
  root.traverse({
    CallExpression(p) {
      const { callee, arguments: args } = p.node;
      if (sites.length >= MAX_CALLS || !args.every(constantArg)) return;
      // `(function (x) { return table.decode(x); })(17)`, `table.decode(17)`
      if (t.isFunction(callee) ? !callee.async && !callee.generator : evidence && t.isMemberExpression(callee) && t.isIdentifier(callee.object)) {
        if (t.isFunction(callee) && (p.parentPath.isExpressionStatement() || (p.parentPath.isUnaryExpression() && p.parentPath.parentPath.isExpressionStatement()))) return;
        const uses = outsideBindings(p);
        if (uses?.size || (uses?.machine && evidence)) sites.push({ path: p, uses, name: t.isFunction(callee) ? null : callee.object.name });
        return;
      }
      if (!t.isIdentifier(callee)) return;
      const binding = resolveFunction(p.scope.getBinding(callee.name));
      if (binding) sites.push({ path: p, binding, name: callee.name });
    },
  });
  if (!sites.length) return null;

  // a program's own hash or checksum also takes a constant now and then, but it
  // is mostly given data; a decoder is given constants all over the program
  const constantCalls = new Map(); // binding -> distinct constant calls
  for (const s of sites) {
    if (s.uses) continue;
    const b = s.path.scope.getBinding(s.name);
    if (!constantCalls.has(b)) constantCalls.set(b, new Set());
    constantCalls.get(b).add(generate(s.path.node, { compact: true, comments: false }));
  }
  const isProgramLogic = (b) =>
    constantCalls.get(b).size < 3 &&
    b.referencePaths.some((r) => r.key === "callee" && r.parentPath.isCallExpression() && !r.parentPath.node.arguments.every(constantArg) && !r.findParent((p) => p.scope === b.path.scope && p.isFunction()));

  const onlyConstants = (b) =>
    isMachineName(b.identifier.name) && (constantCalls.get(b)?.size ?? 0) > 3 && b.referencePaths.every((r) => r.key === "callee" && r.parentPath.isCallExpression() && r.parentPath.node.arguments.every(constantArg));

  const statements = new Map();
  const declared = new Map(); // name -> binding, the flattened setup must be unambiguous
  const usable = new Map(); // binding -> boolean
  const admit = (binding) => {
    if (usable.has(binding)) return usable.get(binding);
    const c = closureOf(binding, closures);
    let ok = !!c;
    if (ok) for (const b of c.bindings) if (declared.has(b.identifier.name) && declared.get(b.identifier.name) !== b) ok = false;
    if (ok) {
      // only functions that look like decoding: a program's own `fib(10)` is
      // not something to "deobfuscate", however its name was mangled
      const source = [...c.statements.values()].map((s) => generate(s.node, { comments: false })).join("\n");
      // ... unless constants are all it is ever given: then its results are
      // constants too, written in a roundabout way
      ok = DECODER_HINT.test(source) || (evidence && onlyConstants(binding));
    }
    if (ok) {
      for (const b of c.bindings) declared.set(b.identifier.name, b);
      for (const [node, path] of c.statements) statements.set(node, path);
    }
    usable.set(binding, ok);
    return ok;
  };

  const chosen = sites.filter((s) => s.uses ? [...s.uses].every((b) => admit(b) && s.path.scope.getBinding(b.identifier.name) === declared.get(b.identifier.name)) && !within(s.path, statements) : !isProgramLogic(s.path.scope.getBinding(s.name)) && admit(s.binding) && declared.get(s.name) === s.path.scope.getBinding(s.name) && !within(s.path, statements));
  if (!chosen.length) return null;

  // outermost statements only, in source order
  const ordered = [...statements.values()]
    .filter((p) => !p.parentPath.find((q) => statements.has(q.node)))
    .sort((a, b) => a.node.start - b.node.start);
  const setup = ordered.map((p) => generate(p.node, { comments: false })).join(";\n");
  const unique = [...new Set(chosen.map((s) => generate(s.path.node, { compact: true, comments: false })))];
  const index = new Map(unique.map((e, i) => [e, i]));
  // evaluate twice in one VM, then once backwards: stateful functions disagree
  const forward = evaluateBatch(QuickJS, setup, [...unique, ...unique], { timeoutMs: 4000 });
  if (!forward) return null;
  const backward = evaluateBatch(QuickJS, setup, unique, { reverse: true, timeoutMs: 4000 });
  if (!backward) return null;
  const looks = [...statements.values(), ...chosen.filter((s) => s.uses).map((s) => s.path)].some((p) => outsideBindings(p)?.machine);
  const elsewhere = looks ? evaluateBatch(QuickJS, OTHER_MACHINE + setup, unique, { timeoutMs: 4000 }) : forward;
  if (!elsewhere) return null;
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const value = unique.map((_, i) => (forward[i] && same(forward[i], forward[i + unique.length]) && same(forward[i], backward[i]) && same(forward[i], elsewhere[i]) ? forward[i] : null));

  let replaced = 0;
  const names = new Set();
  for (const s of chosen) {
    const r = value[index.get(generate(s.path.node, { compact: true, comments: false }))];
    if (!r || r[0] === "a" || r[0] === "u" || (r[0] !== "s" && !isMachineName(s.uses ? [...s.uses][0]?.identifier.name ?? "a" : s.binding.identifier.name))) continue;
    const node = resultNode(r);
    if (!node) continue;
    s.path.replaceWith(node);
    if (s.name) names.add(s.name);
    replaced++;
  }
  if (!replaced) return null;
  const removed = removeDeadClosure(ast, statements);
  return {
    title: "Inline string decoder calls",
    why: `${names.size || "some"} side-effect-free function(s) ${names.size ? `(${[...names].slice(0, 4).join(", ")}) ` : ""}called with constant arguments; evaluated ${replaced} call(s) in the sandbox${removed ? `, removed ${removed} now-unused helper statement(s)` : ""}`,
  };
}

/** drop closure statements nothing outside the closure still needs */
function removeDeadClosure(ast, statementNodes) {
  const root = programPath(ast, true);
  const paths = [];
  root.traverse({
    Statement(p) {
      // outermost only: a statement nested in a kept function lives or dies with it
      if (statementNodes.has(p.node) && !p.parentPath.find((q) => statementNodes.has(q.node))) paths.push(p);
    },
  });
  const set = new Map(paths.map((p) => [p.node, p]));
  const info = paths.map((p) => {
    const own = [];
    for (const name of Object.keys(p.getBindingIdentifiers())) {
      const b = p.scope.getBinding(name) || p.parentPath.scope.getBinding(name);
      if (b && declaringStatement(b)?.node === p.node) own.push(b);
    }
    return { path: p, own, uses: outsideBindings(p) || new Set() };
  });
  const alive = new Set(info.filter((i) => i.own.some((b) => [...b.referencePaths, ...b.constantViolations].some((r) => r.node !== i.path.node && !within(r, set)))));
  for (let changed = true; changed; ) {
    changed = false;
    const aliveBindings = new Set();
    const needed = new Set();
    for (const i of alive) {
      i.own.forEach((b) => aliveBindings.add(b));
      i.uses.forEach((b) => needed.add(b));
    }
    for (const i of info) {
      if (alive.has(i)) continue;
      // needed by a live statement, or a setup step (no declaration) of a live value
      if (i.own.some((b) => needed.has(b)) || (!i.own.length && [...i.uses].some((b) => aliveBindings.has(b) || needed.has(b)))) {
        alive.add(i);
        changed = true;
      }
    }
  }
  let removed = 0;
  for (const i of info)
    if (!alive.has(i) && !i.path.removed) {
      i.path.remove();
      removed++;
    }
  return removed;
}

