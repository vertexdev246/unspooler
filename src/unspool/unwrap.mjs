/**
 * Undoes obfuscation made of functions: values passed through immediately
 * called lambdas, chains of copies between their parameters, builtins and
 * strings handed in as arguments, loops and `try` turned into helpers that take
 * callbacks, conditions turned into state machines.
 *
 * Everything here is ordinary partial evaluation on the syntax tree. All names
 * are made unique first, so that code can move between scopes, and the rules
 * are applied until none of them changes anything.
 */
import { t, generate, programPath, SAFE_GLOBALS } from "./ast.mjs";
import { Evaluator, Fork } from "../pe/eval.mjs";
import { Sym, sym } from "../vm/sym.mjs";
import { stateMachine } from "./machine.mjs";
import { rebuildClasses } from "./classes.mjs";

const { VISITOR_KEYS } = t;
const FORBIDDEN = /^(ThisExpression|Super|MetaProperty|AwaitExpression|YieldExpression)$/;
/** builtins whose static functions may be named directly */
const STATICS = new Set(["String", "Reflect", "Object", "Math", "JSON", "Number", "Array", "Symbol", "Promise", "Date"]);
const STANDARD = new Set([...SAFE_GLOBALS, "Reflect", "Date", "Promise", "Proxy", "WeakMap", "WeakSet", "BigInt", "Function", "console", "RangeError", "SyntaxError", "ReferenceError", "EvalError", "URIError", "Float32Array", "Float64Array", "ArrayBuffer", "DataView", "setTimeout", "setInterval", "clearTimeout", "clearInterval", "queueMicrotask", "globalThis", "Intl", "process", "require", "window", "document"]);
STANDARD.delete("arguments");

const undef = () => t.identifier("undefined");
const isUndefined = (n) => n?.type === "Identifier" && n.name === "undefined";
const isLambda = (n) => n?.type === "ArrowFunctionExpression" || n?.type === "FunctionExpression";
const isFn = (n) => !!n && t.isFunction(n);
const statement = (e) => t.expressionStatement(e);
const isLoop = (n) => /^(For|While|DoWhile|ForIn|ForOf)Statement$/.test(n.type);
const bodyOf = (s) => (!s ? [] : s.type === "BlockStatement" ? s.body : [s]);
const plainKey = (n) => (n.type === "MemberExpression" || n.type === "ObjectProperty" || n.type === "ObjectMethod" || n.type === "ClassMethod" || n.type === "ClassProperty") && !n.computed;

/** call `f(child, key, index)` for the children of a node */
function each(node, f) {
  for (const key of VISITOR_KEYS[node.type] ?? []) {
    const v = node[key];
    if (Array.isArray(v)) { for (let i = 0; i < v.length; i++) if (v[i]) f(v[i], key, i); } else if (v) f(v, key, -1);
  }
}

/** every node; `f` returning false skips what is inside */
function walk(node, f) {
  if (f(node) === false) return;
  each(node, (c) => walk(c, f));
}

const some = (node, f, intoFunctions = false) => {
  let hit = false;
  walk(node, (n) => { if (hit) return false; if (f(n)) { hit = true; return false; } return intoFunctions || n === node || !isFn(n); });
  return hit;
};

/** identifiers that stand for a variable, with what they hang from */
function variables(node, f, parent = null, key = null) {
  if (node.type === "Identifier") {
    if (parent && ((key === "property" || key === "key") && plainKey(parent))) return;
    if (parent && key === "label") return;
    f(node, parent, key);
    return;
  }
  each(node, (c, k) => variables(c, f, node, k));
}

function boundNames(p, out = []) {
  if (!p) return out;
  switch (p.type) {
    case "Identifier": out.push(p); break;
    case "AssignmentPattern": boundNames(p.left, out); break;
    case "RestElement": boundNames(p.argument, out); break;
    case "ArrayPattern": p.elements.forEach((e) => boundNames(e, out)); break;
    case "ObjectPattern": p.properties.forEach((q) => boundNames(q.type === "RestElement" ? q.argument : q.value, out)); break;
  }
  return out;
}

/* ---------------------------------------------------------------- literals */

const NONE = Symbol("not a constant");

function literal(n) {
  if (!n) return NONE;
  switch (n.type) {
    case "StringLiteral": case "NumericLiteral": case "BooleanLiteral": return n.value;
    case "NullLiteral": return null;
    case "Identifier": return n.name === "undefined" ? undefined : n.name === "NaN" ? NaN : n.name === "Infinity" ? Infinity : NONE;
    case "UnaryExpression": {
      if (n.operator !== "-") return NONE;
      const v = literal(n.argument);
      return typeof v === "number" ? -v : NONE;
    }
    default: return NONE;
  }
}

function toNode(v) {
  if (v === undefined) return undef();
  if (v === null) return t.nullLiteral();
  if (typeof v === "string") return t.stringLiteral(v);
  if (typeof v === "boolean") return t.booleanLiteral(v);
  if (typeof v === "number") {
    if (Number.isNaN(v)) return t.identifier("NaN");
    if (v < 0 || Object.is(v, -0)) return t.unaryExpression("-", toNode(-v));
    return v === Infinity ? t.identifier("Infinity") : t.numericLiteral(v);
  }
  return null;
}

/** what a few empty objects look like as text, which is where letters come from */
function textOf(n) {
  if (n.type === "ObjectExpression" && !n.properties.length) return "[object Object]";
  if (n.type === "ArrayExpression" && !n.elements.length) return "";
  return NONE;
}

const BINARY = {
  "+": (a, b) => a + b, "-": (a, b) => a - b, "*": (a, b) => a * b, "/": (a, b) => a / b, "%": (a, b) => a % b, "**": (a, b) => a ** b,
  "&": (a, b) => a & b, "|": (a, b) => a | b, "^": (a, b) => a ^ b, "<<": (a, b) => a << b, ">>": (a, b) => a >> b, ">>>": (a, b) => a >>> b,
  "<": (a, b) => a < b, "<=": (a, b) => a <= b, ">": (a, b) => a > b, ">=": (a, b) => a >= b,
  "==": (a, b) => a == b, "!=": (a, b) => a != b, "===": (a, b) => a === b, "!==": (a, b) => a !== b, // eslint-disable-line eqeqeq
};
const UNARY = { "!": (a) => !a, "~": (a) => ~a, "-": (a) => -a, "+": (a) => +a, typeof: (a) => typeof a, void: () => undefined };

const isBuiltinStatic = (n) => n.type === "MemberExpression" && !n.computed && n.object.type === "Identifier" && STATICS.has(n.object.name) && /^[a-z]/.test(n.property.name);

/** may be written again somewhere else instead of the variable that holds it */
const copyable = (n) => literal(n) !== NONE || (n?.type === "Identifier") || (n && isBuiltinStatic(n));

/** no effect and no dependence on when it is evaluated, apart from variables */
function pure(n) {
  if (!n) return true;
  switch (n.type) {
    case "StringLiteral": case "NumericLiteral": case "BooleanLiteral": case "NullLiteral": case "RegExpLiteral": case "BigIntLiteral":
    case "Identifier": case "ThisExpression": case "FunctionExpression": case "ArrowFunctionExpression": return true;
    case "ArrayExpression": return n.elements.every((e) => !e || (e.type !== "SpreadElement" && pure(e)));
    case "ObjectExpression": return n.properties.every((p) => (p.type === "ObjectMethod" ? !p.computed || pure(p.key) : p.type === "ObjectProperty" && (!p.computed || pure(p.key)) && pure(p.value)));
    case "UnaryExpression": return n.operator !== "delete" && pure(n.argument);
    case "BinaryExpression": return n.operator !== "in" && n.operator !== "instanceof" && pure(n.left) && pure(n.right);
    case "LogicalExpression": return pure(n.left) && pure(n.right);
    case "ConditionalExpression": return pure(n.test) && pure(n.consequent) && pure(n.alternate);
    case "SequenceExpression": return n.expressions.every(pure);
    case "MemberExpression": return isBuiltinStatic(n);
    default: return false;
  }
}

/** true / false when known, else null */
function truth(n) {
  const v = literal(n);
  if (v !== NONE) return !!v;
  if (n.type === "ArrayExpression" || n.type === "ObjectExpression" || isLambda(n)) return pure(n) ? true : null;
  if (n.type === "Identifier" && STANDARD.has(n.name) && /^[A-Z]/.test(n.name)) return true;
  if (isBuiltinStatic(n)) return true;
  return null;
}

/** can execution get past this statement? */
function completes(s) {
  if (!s) return true;
  switch (s.type) {
    case "ReturnStatement": case "ThrowStatement": case "BreakStatement": case "ContinueStatement": return false;
    case "BlockStatement": return s.body.every(completes);
    case "IfStatement": return completes(s.consequent) || completes(s.alternate);
    default: return true;
  }
}

const returnsInside = (s) => some(s, (n) => n.type === "ReturnStatement");
const block = (stmts) => t.blockStatement(stmts);
const ifStatement = (test, yes, no) => {
  if (!yes.length && no.length) return t.ifStatement(negate(test), block(no));
  return t.ifStatement(test, block(yes), no.length ? (no.length === 1 && no[0].type === "IfStatement" ? no[0] : block(no)) : null);
};

function negate(n) {
  if (n.type === "UnaryExpression" && n.operator === "!") return n.argument;
  const flip = { "===": "!==", "!==": "===", "==": "!=", "!=": "==" };
  if (n.type === "BinaryExpression" && flip[n.operator]) return t.binaryExpression(flip[n.operator], n.left, n.right);
  return t.unaryExpression("!", n);
}

/* ------------------------------------------------------------------ passes */

class Unwrapper {
  constructor(ast, { deadline }) {
    this.ast = ast;
    this.deadline = deadline;
    this.made = new Set(); // names that came from the obfuscation: parameters of lambdas called in place
    this.serial = 0;
    this.names = new Set();
    this.compiled = new WeakMap();
    this.count = { lambdas: 0, strings: 0, helpers: 0, machines: 0, classes: 0 };
  }

  // ----------------------------------------------------------------- names
  unique() {
    const root = programPath(this.ast, true);
    const bindings = [];
    const taken = new Set(Object.keys(root.scope.globals));
    root.traverse({ Scope: { enter(p) { for (const b of Object.values(p.scope.bindings)) bindings.push([b, p.scope]); } } });
    for (const b of Object.values(root.scope.bindings)) taken.add(b.identifier.name);
    const done = new Set();
    for (const [b, scope] of bindings) {
      if (done.has(b) || scope === root.scope) continue;
      done.add(b);
      const old = b.identifier.name;
      let name = old;
      while (taken.has(name)) name = `${old.replace(/_\d+$/, "")}_${++this.serial}`;
      taken.add(name);
      if (name === old) continue;
      const nodes = new Set([b.identifier]);
      for (const r of b.referencePaths) if (r.node.type === "Identifier") nodes.add(r.node);
      for (const v of b.constantViolations) variables(v.node, (n, p, k) => { if (n.name === old && (v.isUpdateExpression() || v.isAssignmentExpression() ? !p || k === "argument" || inTarget(v.node, n) : inTarget(v.node, n))) nodes.add(n); });
      for (const n of nodes) n.name = name;
    }
    this.names = taken;
    this.topLevel = new Set(Object.keys(root.scope.bindings)); // what other scripts could see
    // `{ a }` means `{ a: a }`, and only the value is a variable
    walk(this.ast.program, (n) => { if (n.type === "ObjectProperty" && n.shorthand) { n.shorthand = false; if (n.key === n.value) n.key = t.identifier(n.key.name); } });
  }

  fresh(base) {
    let name;
    do name = `${base.replace(/_\d+$/, "")}_${++this.serial}`; while (this.names.has(name));
    this.names.add(name);
    return name;
  }

  /** a copy whose own variables have names of their own */
  copy(node) {
    const c = t.cloneNode(node, true);
    const map = new Map();
    const declare = (ids) => ids.forEach((i) => { if (!map.has(i.name)) { const n = this.fresh(i.name); map.set(i.name, n); if (this.made.has(i.name)) this.made.add(n); } });
    walk(c, (n) => {
      if (n.type === "VariableDeclarator") declare(boundNames(n.id));
      else if (isFn(n)) { declare(n.params.flatMap((p) => boundNames(p))); if (n.id) declare([n.id]); } else if (n.type === "CatchClause" && n.param) declare(boundNames(n.param));
      else if (n.type === "ClassDeclaration" && n.id) declare([n.id]);
    });
    variables(c, (n) => { if (map.has(n.name)) n.name = map.get(n.name); });
    return c;
  }

  // ----------------------------------------------------------------- index
  index() {
    const info = (this.info = new Map());
    const of = (name) => { let i = info.get(name); if (!i) info.set(name, (i = { name, reads: 0, writes: 0, decl: null, same: true, values: [], refs: [] })); return i; };
    const visit = (n, parent, key, fn) => {
      if (n.type === "Identifier") {
        if (parent && (key === "property" || key === "key") && plainKey(parent)) return;
        if (key === "label") return;
        const i = of(n.name);
        i.reads++;
        i.refs.push({ node: n, parent, key, fn });
        return;
      }
      if (n.type === "VariableDeclarator") {
        const ids = boundNames(n.id);
        for (const id of ids) {
          const i = of(id.name);
          if (i.decl || (parent.loop && !n.init)) i.writes++, (i.same = false);
          else i.decl = { type: n.id.type === "Identifier" ? "var" : "pattern", node: n, fn };
        }
        if (n.id.type !== "Identifier") each(n.id, (c, k) => pattern(c, n.id, k, fn));
        if (n.init) visit(n.init, n, "init", fn);
        return;
      }
      if (n.type === "AssignmentExpression" && n.left.type === "Identifier") {
        const i = of(n.left.name);
        i.writes++;
        if (this.stepping) i.steps = (i.steps ?? 0) + 1;
        if (n.operator !== "=") { i.reads++; i.same = false; } else i.values.push(n.right);
        i.refs.push({ node: n.left, parent: n, key: "left", fn });
        visit(n.right, n, "right", fn);
        return;
      }
      if (n.type === "AssignmentExpression" && /Pattern$/.test(n.left.type)) {
        for (const id of boundNames(n.left)) { const i = of(id.name); i.writes++; i.same = false; }
        pattern(n.left, n, "left", fn);
        visit(n.right, n, "right", fn);
        return;
      }
      if (n.type === "UpdateExpression" && n.argument.type === "Identifier") {
        const i = of(n.argument.name);
        i.writes++; i.reads++; i.same = false;
        if (this.stepping) i.steps = (i.steps ?? 0) + 1;
        i.refs.push({ node: n.argument, parent: n, key: "argument", fn });
        return;
      }
      if (n.type === "ForInStatement" || n.type === "ForOfStatement") {
        if (n.left.type === "VariableDeclaration") {
          for (const d of n.left.declarations) for (const id of boundNames(d.id)) { const i = of(id.name); i.decl = { type: "loop", node: d, fn }; if (n.left.kind !== "const") { i.writes++; i.same = false; } }
          if (n.left.declarations[0].id.type !== "Identifier") pattern(n.left.declarations[0].id, n.left.declarations[0], "id", fn);
        } else if (n.left.type === "Identifier") { const i = of(n.left.name); i.writes++; i.same = false; } else pattern(n.left, n, "left", fn);
        visit(n.right, n, "right", fn);
        visit(n.body, n, "body", fn);
        return;
      }
      if (n.type === "ForStatement" && n.init?.type === "VariableDeclaration" && n.init.kind === "let") {
        visit(n.init, n, "init", fn);
        for (const d of n.init.declarations) for (const id of boundNames(d.id)) of(id.name).counter = true;
        if (n.test) visit(n.test, n, "test", fn);
        if (n.update) { this.stepping = true; visit(n.update, n, "update", fn); this.stepping = false; }
        visit(n.body, n, "body", fn);
        return;
      }
      if (n.type === "CatchClause") {
        for (const id of boundNames(n.param)) of(id.name).decl = { type: "catch", node: n, fn };
        visit(n.body, n, "body", fn);
        return;
      }
      if (isFn(n)) {
        if (n.id) of(n.id.name).decl = { type: n.type === "FunctionDeclaration" ? "function" : "self", node: n, fn };
        for (const p of n.params) {
          for (const id of boundNames(p)) of(id.name).decl = { type: "param", node: n, fn: n };
          if (p.type !== "Identifier") pattern(p, n, "params", n);
        }
        if (n.computed) visit(n.key, n, "key", fn);
        visit(n.body, n, "body", n);
        return;
      }
      if ((n.type === "ClassDeclaration" || n.type === "ClassExpression") && n.id) {
        of(n.id.name).decl = { type: "class", node: n, fn };
        if (n.superClass) visit(n.superClass, n, "superClass", fn);
        visit(n.body, n, "body", fn);
        return;
      }
      each(n, (c, k) => visit(c, n, k, fn));
    };
    // only defaults and computed keys of a pattern are read
    const pattern = (n, parent, key, fn) => {
      switch (n.type) {
        case "Identifier": break;
        case "AssignmentPattern": pattern(n.left, n, "left", fn); visit(n.right, n, "right", fn); break;
        case "RestElement": pattern(n.argument, n, "argument", fn); break;
        case "ArrayPattern": n.elements.forEach((e) => e && pattern(e, n, "elements", fn)); break;
        case "ObjectPattern": n.properties.forEach((p) => { if (p.type === "RestElement") return pattern(p.argument, p, "argument", fn); if (p.computed) visit(p.key, p, "key", fn); pattern(p.value, p, "value", fn); }); break;
        default: visit(n, parent, key, fn);
      }
    };
    visit(this.ast.program, null, null, null);
    this.findDummies();
  }

  /** functions that only advance a counter nobody looks at */
  findDummies() {
    this.dummies = new Set();
    for (const i of this.info.values()) {
      const fn = this.functionOf(i.name);
      if (!fn || fn.params.length || i.reads === 0) continue;
      const e = fn.body.type === "BlockStatement" ? (fn.body.body.length === 1 && fn.body.body[0].type === "ReturnStatement" ? fn.body.body[0].argument : null) : fn.body;
      if (e?.type !== "AssignmentExpression" || e.left.type !== "Identifier") continue;
      const c = this.info.get(e.left.name);
      if (!c?.decl || !c.refs.every((r) => r.fn === fn) || !pure(e.right) || some(e.right, (n) => n.type === "Identifier" && n.name !== c.name)) continue;
      this.dummies.add(i.name);
    }
  }

  functionOf(name) {
    const i = this.info.get(name);
    if (!i?.decl || i.writes) return null;
    if (i.decl.type === "function") return i.decl.node;
    return i.decl.type === "var" && isLambda(i.decl.node.init) ? i.decl.node.init : null;
  }

  /** the expression a variable always stands for */
  valueOf(name) {
    const i = this.info.get(name);
    if (!i?.decl || i.decl.type !== "var") return null;
    const { init } = i.decl.node;
    if (i.decl.node.dead) return null;
    if (!i.writes) return init ?? undef();
    // every assignment puts back what was there
    if (this.made.has(name) && i.same && init && literal(init) !== NONE && i.values.length === i.writes && i.values.every((v) => Object.is(literal(v), literal(init)))) return init;
    return null;
  }

  // ----------------------------------------------------------------- driver
  run() {
    this.unique();
    this.changed = false;
    const program = this.ast.program;
    for (let round = 0; round < 200; round++) {
      if (Date.now() > this.deadline) break;
      this.index();
      this.changed = false;
      this.prefix(program.body);
      program.body = this.list(program.body, { program: true });
      if (this.changed) continue;
      // the helpers of a class go once nothing uses them
      if (this.count.classes || !(this.count.classes = rebuildClasses(this.ast))) break;
    }
    return this.count;
  }

  touch() { this.changed = true; }

  // -------------------------------------------------------- opaque constants
  /** variables that are only written while nothing but arithmetic has run */
  prefix(stmts) {
    const env = new Map(), sites = new Map();
    const evaluate = (n) => {
      const v = literal(n);
      if (v !== NONE) return v;
      switch (n.type) {
        case "Identifier": {
          if (env.has(n.name)) return env.get(n.name);
          // a `var` that has not been reached yet
          return this.info.get(n.name)?.decl?.type === "var" && stmts.some((s) => s.type === "VariableDeclaration" && s.kind === "var" && s.declarations.some((d) => d.id.name === n.name)) ? undefined : NONE;
        }
        case "UnaryExpression": { const f = UNARY[n.operator], a = evaluate(n.argument); return !f || a === NONE ? NONE : f(a); }
        case "BinaryExpression": { const f = BINARY[n.operator], a = evaluate(n.left), b = evaluate(n.right); return !f || a === NONE || b === NONE ? NONE : f(a, b); }
        case "LogicalExpression": {
          const a = evaluate(n.left);
          if (a === NONE) return NONE;
          return (n.operator === "&&" ? a : n.operator === "||" ? !a : a === null || a === undefined) ? evaluate(n.right) : a;
        }
        case "ConditionalExpression": { const c = evaluate(n.test); return c === NONE ? NONE : evaluate(c ? n.consequent : n.alternate); }
        case "ParenthesizedExpression": return evaluate(n.expression);
        case "MemberExpression": {
          const o = n.object.type === "ConditionalExpression" ? (() => { const c = evaluate(n.object.test); return c === NONE ? null : c ? n.object.consequent : n.object.alternate; })() : n.object;
          const k = n.computed ? evaluate(n.property) : n.property.name;
          return o?.type === "Identifier" && o.name === "globalThis" && ["NaN", "Infinity", "undefined"].includes(k) ? { NaN: NaN, Infinity, undefined }[k] : NONE;
        }
        default: return NONE;
      }
    };
    const note = (name, place) => { if (!sites.has(name)) sites.set(name, []); sites.get(name).push(place); };
    outer: for (const s of stmts) {
      if (s.type === "FunctionDeclaration" || s.type === "EmptyStatement") continue;
      if (s.type === "VariableDeclaration") {
        for (const d of s.declarations) {
          if (d.id.type !== "Identifier") break outer;
          if (!d.init) { if (!env.has(d.id.name)) env.set(d.id.name, undefined); note(d.id.name, d); continue; }
          if (isLambda(d.init)) continue;
          const v = evaluate(d.init);
          if (v === NONE) break outer;
          env.set(d.id.name, v);
          note(d.id.name, d);
        }
        continue;
      }
      const e = s.type === "ExpressionStatement" ? s.expression : null;
      if (e?.type !== "AssignmentExpression" || e.operator !== "=" || e.left.type !== "Identifier") break;
      const v = evaluate(e.right);
      if (v === NONE) break;
      env.set(e.left.name, v);
      note(e.left.name, s);
    }
    for (const [name, places] of sites) {
      const i = this.info.get(name);
      if (!i?.decl || i.decl.type !== "var" || !places.includes(i.decl.node) || (this.topLevel.has(name) && stmts === this.ast.program.body)) continue;
      const opaque = places.length > 1 || (i.decl.node.init && literal(i.decl.node.init) === NONE);
      if (!opaque || places.length !== i.writes + 1) continue;
      const last = toNode(env.get(name));
      if (!last) continue;
      i.decl.node.init = last;
      for (const p of places) if (p !== i.decl.node) p.expression = undef();
      i.writes = 0;
      i.values = [];
      this.made.add(name);
      this.touch();
    }
  }

  // ------------------------------------------------------------- statements
  /** rewrite a list of statements; `ctx.loop`: it is the body of a loop */
  list(stmts, ctx = {}) {
    const out = [];
    const queue = [...stmts];
    while (queue.length) {
      const s = queue.shift();
      if (out.length && !completes(out[out.length - 1]) && s.type !== "FunctionDeclaration" && !(s.type === "VariableDeclaration" && s.kind === "var")) { this.touch(); continue; }
      const more = this.statement(s, queue, ctx);
      if (more === null) continue;
      out.push(...more);
    }
    return this.forward(out);
  }

  sub(s, ctx) {
    if (!s) return s;
    const stmts = this.list(bodyOf(s), ctx);
    if (s.type !== "BlockStatement") return stmts.length === 1 && !/Declaration$/.test(stmts[0].type) ? stmts[0] : block(stmts);
    s.body = stmts;
    return s;
  }

  /** the statements that take the place of `s`; null when they were queued instead */
  statement(s, queue, ctx) {
    const again = (...list) => { this.touch(); queue.unshift(...list); return null; };
    switch (s.type) {
      case "EmptyStatement": return [];
      case "BlockStatement": return again(...s.body);
      case "FunctionDeclaration": {
        if (!this.keep(s.id.name)) { this.touch(); return []; }
        this.fn(s);
        return [s];
      }
      case "ExpressionStatement": return this.expressionStatement(s, again);
      case "VariableDeclaration": return this.declaration(s, again);
      case "ReturnStatement": {
        if (!s.argument) return [s];
        s.argument = this.expr(s.argument, s, "argument");
        const e = s.argument;
        if (e.type === "SequenceExpression") return again(...e.expressions.slice(0, -1).map(statement), t.returnStatement(e.expressions.at(-1)));
        if (e.type === "UnaryExpression" && e.operator === "void") return again(statement(e.argument), t.returnStatement());
        const inner = this.inPlace(e);
        if (inner) return again(...inner, ...(inner.every(completes) ? [t.returnStatement()] : []));
        if (isUndefined(e)) { s.argument = null; this.touch(); }
        return [s];
      }
      case "ThrowStatement": {
        s.argument = this.expr(s.argument, s, "argument");
        const r = this.single(s.argument);
        return r ? again(...r.before, t.throwStatement(r.value)) : [s];
      }
      case "IfStatement": {
        s.test = this.condition(s.test, s);
        const r = this.single(s.test);
        if (r) return again(...r.before, t.ifStatement(r.value, s.consequent, s.alternate));
        const known = truth(s.test);
        if (known !== null) return again(...(pure(s.test) ? [] : [statement(s.test)]), ...bodyOf(known ? s.consequent : s.alternate));
        s.consequent = this.sub(s.consequent, {});
        s.alternate = this.sub(s.alternate, {});
        const yes = bodyOf(s.consequent), no = bodyOf(s.alternate);
        if (!yes.length && !no.length) return again(statement(s.test));
        if (!yes.length) { this.touch(); return [ifStatement(s.test, [], no)]; }
        if (s.alternate && !no.length) { this.touch(); s.alternate = null; }
        if (s.alternate && !yes.every(completes)) { const { alternate } = s; s.alternate = null; this.touch(); queue.unshift(...bodyOf(alternate)); return [s]; }
        if (s.alternate?.type === "BlockStatement" && no.length === 1 && no[0].type === "IfStatement") s.alternate = no[0];
        return [s];
      }
      case "ForStatement": {
        if (s.init?.type === "VariableDeclaration") {
          for (const d of s.init.declarations) if (d.init) d.init = this.expr(d.init, d, "init");
        } else if (s.init) s.init = this.expr(s.init, s, "init");
        if (s.test) s.test = this.condition(s.test, s);
        if (s.update) s.update = this.step(this.expr(s.update, s, "update"));
        s.body = this.sub(s.body, { loop: true });
        const d = s.init?.type === "VariableDeclaration" && s.init.declarations.length === 1 ? s.init.declarations[0] : null;
        // the counter of a loop helper that the program does not use
        if (d?.id.type === "Identifier" && this.made.has(d.id.name) && this.info.get(d.id.name)?.reads === 0 && (!d.init || pure(d.init))) {
          this.touch();
          s.init = null;
          if (s.update?.type === "AssignmentExpression" && s.update.left.name === d.id.name) s.update = pure(s.update.right) ? null : s.update.right;
        }
        if (!s.init && !s.update) { this.touch(); return [t.whileStatement(s.test ?? t.booleanLiteral(true), s.body)]; }
        return [s];
      }
      case "WhileStatement": {
        s.test = this.condition(s.test, s);
        s.body = this.sub(s.body, { loop: true });
        if (truth(s.test) === false) { this.touch(); return []; }
        return [s];
      }
      case "DoWhileStatement":
        s.body = this.sub(s.body, { loop: true });
        s.test = this.condition(s.test, s);
        return [s];
      case "ForInStatement": case "ForOfStatement":
        s.right = this.expr(s.right, s, "right");
        s.body = this.sub(s.body, { loop: true });
        return [s];
      case "TryStatement":
        s.block = this.sub(s.block, {});
        if (s.handler) s.handler.body = this.sub(s.handler.body, {});
        if (s.finalizer) s.finalizer = this.sub(s.finalizer, {});
        return [s];
      case "LabeledStatement": s.body = isLoop(s.body) ? this.statement(s.body, [], {})?.[0] ?? s.body : this.sub(s.body, {}); return [s];
      case "SwitchStatement":
        s.discriminant = this.expr(s.discriminant, s, "discriminant");
        for (const c of s.cases) { if (c.test) c.test = this.expr(c.test, c, "test"); c.consequent = this.list(c.consequent, {}); }
        return [s];
      case "ClassDeclaration": this.klass(s); return [s];
      default:
        each(s, (c, k, i) => { if (t.isExpression(c)) { const r = this.expr(c, s, k); if (i < 0) s[k] = r; else s[k][i] = r; } });
        return [s];
    }
  }

  /** is the declaration of a variable still needed? */
  keep(name) {
    const i = this.info.get(name);
    if (!i) return true; // made during this round
    if (this.topLevel.has(name) && !this.made.has(name)) return true;
    return i.reads > 0 || i.writes > 0;
  }

  expressionStatement(s, again) {
    s.expression = this.expr(s.expression, s, "expression");
    const e = s.expression;
    if (this.discardable(e)) { this.touch(); return []; }
    switch (e.type) {
      case "SequenceExpression": return again(...e.expressions.map(statement));
      case "ConditionalExpression": return again(ifStatement(e.test, [statement(e.consequent)], this.discardable(e.alternate) ? [] : [statement(e.alternate)]));
      case "LogicalExpression":
        if (e.operator === "??") break;
        return again(ifStatement(e.operator === "&&" ? e.left : negate(e.left), [statement(e.right)], []));
      case "UnaryExpression":
        if (e.operator === "delete") break;
        return again(statement(e.argument));
      case "BinaryExpression": if (pure(e.right)) return again(statement(e.left)); break;
      case "AssignmentExpression": {
        if (e.operator !== "=" || e.left.type !== "Identifier") break;
        const { name } = e.left, i = this.info.get(name);
        // written, never read
        if (this.made.has(name) && i && !i.reads) { return again(statement(e.right)); }
        if (e.right.type === "SequenceExpression") { const l = e.right.expressions; return again(...l.slice(0, -1).map(statement), statement(t.assignmentExpression("=", e.left, l.at(-1)))); }
        const r = this.tails(e.right, (v) => [statement(t.assignmentExpression("=", t.identifier(name), v))]);
        if (r) return again(...r);
        break;
      }
    }
    const r = this.tails(e, (v) => (this.discardable(v) ? [] : [statement(v)]));
    return r ? again(...r) : [s];
  }

  discardable(e) {
    if (pure(e)) return true;
    return e.type === "CallExpression" && e.callee.type === "Identifier" && this.dummies.has(e.callee.name);
  }

  declaration(s, again) {
    if (s.declarations.length > 1) return again(...s.declarations.map((d) => t.variableDeclaration(s.kind, [d])));
    const [d] = s.declarations;
    if (d.dead) { this.touch(); return []; }
    if (d.id.type !== "Identifier") {
      each(d.id, () => {});
      this.patternKeys(d.id);
      if (d.init) d.init = this.expr(d.init, d, "init");
      return [s];
    }
    const { name } = d.id;
    if (!this.keep(name) && (!d.init || pure(d.init))) { this.touch(); return []; }
    if (!d.init) return [s];
    if (s.kind === "let" && this.made.has(name) && this.info.get(name)?.writes === 0) s.kind = "const";
    d.init = this.expr(d.init, d, "init");
    if (d.dead) { this.touch(); return []; }
    const e = d.init;
    if (!this.keep(name)) return again(statement(e));
    if (e.type === "SequenceExpression") {
      d.init = e.expressions.at(-1);
      return again(...e.expressions.slice(0, -1).map(statement), s);
    }
    const one = this.single(e);
    if (one) { d.init = one.value; return again(...one.before, s); }
    if (isImmediate(e) && !this.rounds?.has(name)) {
      // several ways out: assign on each of them
      const r = this.tails(e, (v) => [statement(t.assignmentExpression("=", t.identifier(name), v))]);
      if (r) return again(t.variableDeclaration(s.kind === "var" ? "var" : "let", [t.variableDeclarator(t.identifier(name))]), ...r);
    }
    return [s];
  }

  patternKeys(p) {
    if (p.type !== "ObjectPattern") return;
    for (const q of p.properties) {
      if (q.type !== "ObjectProperty") continue;
      if (q.computed) { q.key = this.expr(q.key, q, "key"); this.nameKey(q); }
      if (q.value.type === "AssignmentPattern") q.value.right = this.expr(q.value.right, q.value, "right");
    }
  }

  /**
   * Statements that follow from each other: a value made for the next statement
   * only, a loop whose first round skips the test, one `return` for all branches.
   */
  forward(stmts) {
    for (let i = 0; i < stmts.length; i++) {
      const s = stmts[i], next = stmts[i + 1];
      if (s.type !== "VariableDeclaration" || s.declarations.length !== 1 || s.declarations[0].id.type !== "Identifier") continue;
      const [d] = s.declarations, { name } = d.id, info = this.info.get(name);
      if (!info || !next) continue;
      if (this.sentinel(d, stmts.slice(i + 1)) && this.split(stmts, i)) return stmts;
      const machine = stateMachine(stmts, i, name, info);
      if (machine) { this.touch(); this.count.machines++; stmts.splice(machine.from, machine.length, ...machine.stmts); return stmts; }
      const once = this.firstRound(d, info, next);
      if (once) { this.touch(); stmts.splice(i, 2, once); continue; }
      const [a] = next.type === "ExpressionStatement" ? [next.expression] : [null];
      if (!d.init && s.kind !== "var" && info.writes === 1 && a?.type === "AssignmentExpression" && a.operator === "=" && a.left.name === name && !some(a.right, (n) => n.type === "Identifier" && n.name === name, true)) {
        this.touch();
        stmts.splice(i, 2, t.variableDeclaration("const", [t.variableDeclarator(d.id, a.right)]));
        i--;
        continue;
      }
      const early = this.earlyReturn(d, info, next);
      if (early) { this.touch(); stmts.splice(i, 2, ...early); return stmts; }
      // `let r; … r = a; … return r;`
      const end = stmts.at(-1);
      if (!d.init && stmts.length > i + 2 && end.type === "ReturnStatement" && end.argument?.type === "Identifier" && end.argument.name === name && info.reads === 1) {
        const rest = this.returnTails(stmts.slice(i + 1, -1), name);
        if (rest && rest.count === info.writes) { this.touch(); stmts.splice(i, stmts.length - i, ...rest.stmts); return stmts; }
      }
      // only for values the obfuscator named
      if (d.init && this.made.has(name) && !info.writes && info.reads === 1 && this.firstUse(next, name, d.init)) { this.touch(); stmts.splice(i, 1); i -= 1; }
    }
    return stmts;
  }

  /**
   * `const r = loop(…); if (r !== undefined) return r[0];`, where the rounds that
   * return something hand it over as `[value]`.
   */
  earlyReturn(d, info, next) {
    if (!d.init || info.reads !== 2 || info.writes || next.type !== "IfStatement" || next.alternate) return null;
    const { test } = next, [back] = bodyOf(next.consequent), { name } = d.id;
    const isName = (n) => n?.type === "Identifier" && n.name === name;
    if (test.type !== "BinaryExpression" || test.operator !== "!==" || !isName(test.left) || !isUndefined(test.right)) return null;
    if (back?.type !== "ReturnStatement" || back.argument?.type !== "MemberExpression" || !isName(back.argument.object) || literal(back.argument.property) !== 0) return null;
    if (!isImmediate(d.init)) return null;
    const { body } = d.init.callee;
    let ok = true;
    const returns = [];
    walk(body, (n) => {
      if (isFn(n)) return false;
      if (n.type !== "ReturnStatement") return true;
      if (n.argument?.type === "ArrayExpression" && n.argument.elements.length === 1) returns.push(n); else ok = false;
      return true;
    });
    if (!ok || !returns.length) return null;
    for (const n of returns) [n.argument] = n.argument.elements;
    return body.body;
  }

  /** `let first = true; while (first || c) { first = false; … }` */
  firstRound(d, info, next) {
    if (literal(d.init) !== true || next.type !== "WhileStatement" || info.reads !== 1 || info.writes !== 1) return null;
    const { test } = next, body = bodyOf(next.body), [a] = body;
    if (test.type !== "LogicalExpression" || test.operator !== "||" || test.left.type !== "Identifier" || test.left.name !== d.id.name) return null;
    if (a?.type !== "ExpressionStatement" || a.expression.type !== "AssignmentExpression" || a.expression.left.name !== d.id.name || literal(a.expression.right) !== false) return null;
    return t.doWhileStatement(test.right, block(body.slice(1)));
  }

  returnTails(stmts, name) {
    let count = 0;
    const go = (list) => {
      const last = list.at(-1);
      if (!last) return null;
      if (last.type === "ExpressionStatement" && last.expression.type === "AssignmentExpression" && last.expression.operator === "=" && last.expression.left.name === name) {
        count++;
        return [...list.slice(0, -1), t.returnStatement(last.expression.right)];
      }
      if (last.type === "IfStatement") {
        const yes = go(bodyOf(last.consequent)), no = go(bodyOf(last.alternate));
        return yes && no ? [...list.slice(0, -1), ifStatement(last.test, yes, no)] : null;
      }
      return completes(last) ? null : list;
    };
    const r = go(stmts);
    return r && { stmts: r, count };
  }

  /** put `value` where `name` is read, if nothing else is evaluated before it */
  firstUse(s, name, value) {
    const slot = { ExpressionStatement: "expression", ReturnStatement: "argument", ThrowStatement: "argument", IfStatement: "test", VariableDeclaration: null }[s.type];
    let holder = s, key = slot;
    if (s.type === "VariableDeclaration") { if (s.declarations.length !== 1 || !s.declarations[0].init) return false; [holder, key] = [s.declarations[0], "init"]; }
    if (!key || !holder[key]) return false;
    let done = false;
    // true: goes on to what is evaluated next
    const go = (n, put) => {
      if (n.type === "Identifier") { if (n.name === name) { put(value); done = true; return false; } return true; }
      if (isFn(n)) return true;
      if (literal(n) !== NONE) return true;
      const child = (k, i) => (i === undefined ? go(n[k], (v) => { n[k] = v; }) : go(n[k][i], (v) => { n[k][i] = v; }));
      switch (n.type) {
        case "BinaryExpression": return child("left") && child("right");
        case "LogicalExpression": child("left"); return false;
        case "ConditionalExpression": child("test"); return false;
        case "UnaryExpression": return child("argument");
        case "MemberExpression": child("object"); return false;
        case "SequenceExpression": child("expressions", 0); return false;
        case "AssignmentExpression": if (n.left.type === "Identifier" && n.operator === "=") child("right"); return false;
        case "CallExpression": case "NewExpression": {
          if (n.callee.type === "MemberExpression" ? !child2(n.callee) : !child("callee")) return false;
          for (let i = 0; i < n.arguments.length; i++) if (n.arguments[i].type === "SpreadElement" || !child("arguments", i)) return false;
          return false;
        }
        case "ArrayExpression": for (let i = 0; i < n.elements.length; i++) if (!n.elements[i] || n.elements[i].type === "SpreadElement" || !child("elements", i)) return false; return true;
        default: return false;
      }
    };
    const child2 = (m) => (m.object.type === "Identifier" && STANDARD.has(m.object.name) && !m.computed ? true : (go(m.object, (v) => { m.object = v; }), false));
    go(holder[key], (v) => { holder[key] = v; });
    return done;
  }

  // ------------------------------------------- lambdas called on the spot
  /** `(() => { … })()` whose statements may stand where a statement stands */
  inPlace(e) {
    return isImmediate(e) ? e.callee.body.body : null;
  }

  /** `(() => { …; return value; })()` */
  single(e) {
    if (!isImmediate(e)) return null;
    const { body } = e.callee.body, last = body.at(-1);
    if (last?.type !== "ReturnStatement" || body.slice(0, -1).some(returnsInside)) return null;
    return { before: body.slice(0, -1), value: last.argument ?? undef() };
  }

  /** the statements of `e`, with `then(value)` wherever a value comes out; null if that cannot be written down */
  tails(e, then) {
    if (!isImmediate(e)) return null;
    const go = (stmts) => {
      const out = [];
      for (let i = 0; i < stmts.length; i++) {
        const s = stmts[i], rest = stmts.slice(i + 1);
        if (s.type === "ReturnStatement") return [...out, ...then(s.argument ?? undef())];
        if (s.type === "ThrowStatement") return [...out, s];
        if (!returnsInside(s)) { out.push(s); continue; }
        if (s.type === "BlockStatement") return cat(out, go([...s.body, ...rest]));
        if (s.type === "IfStatement") {
          const yes = bodyOf(s.consequent), no = bodyOf(s.alternate);
          const a = yes.every(completes), b = no.every(completes);
          if (a && b && rest.length) return null;
          const x = go(a ? [...yes, ...rest] : yes), y = go(b ? [...no, ...rest] : no);
          return x && y ? [...out, ifStatement(s.test, x, y)] : null;
        }
        if (s.type === "TryStatement" && !rest.length && !(s.finalizer && returnsInside(s.finalizer))) {
          const x = go(s.block.body), y = s.handler ? go(s.handler.body.body) : null;
          if (!x || (s.handler && !y)) return null;
          return [...out, t.tryStatement(block(x), s.handler ? t.catchClause(s.handler.param, block(y)) : null, s.finalizer)];
        }
        return null;
      }
      return [...out, ...then(undef())];
    };
    const cat = (a, b) => b && [...a, ...b];
    const r = go(e.callee.body.body);
    if (r) this.count.lambdas++;
    return r;
  }

  // ---------------------------------------------------------- loop helpers
  /** the result of one round of a loop helper: marks for `break` and `continue`, or a value to return */
  sentinel(d, rest) {
    const { name } = d.id;
    if (this.rounds?.has(name)) return true;
    // `const v = c ? mark : undefined; return v === undefined ? next : v;`
    const [last] = rest;
    if (!this.made.has(name) || !d.init || rest.length !== 1 || last.type !== "ReturnStatement" || last.argument?.type !== "ConditionalExpression") return false;
    const known = (e) => (e.type === "ConditionalExpression" ? known(e.consequent) && known(e.alternate) : e.type === "SequenceExpression" ? known(e.expressions.at(-1)) : copyable(e));
    return d.init.type === "ConditionalExpression" && known(d.init) && some(last.argument.test, (n) => n.type === "Identifier" && n.name === name);
  }

  /** `const s = round(); if (s !== …) …` with the test done separately for each way out of the round */
  split(stmts, i) {
    const [d] = stmts[i].declarations, { name } = d.id, rest = stmts.slice(i + 1);
    let first = true;
    const then = (v) => {
      const own = first ? rest : rest.map((s) => this.copy(s));
      first = false;
      if (copyable(v)) {
        const r = block(own.map((s) => t.cloneNode(s, true)));
        this.replace(r, name, v);
        return r.body;
      }
      const again = this.fresh(name);
      this.made.add(again);
      const r = block(own.map((s) => t.cloneNode(s, true)));
      this.replace(r, name, t.identifier(again));
      return [t.variableDeclaration("const", [t.variableDeclarator(t.identifier(again), v)]), ...r.body];
    };
    const go = (e) => {
      if (e.type === "SequenceExpression") { const r = go(e.expressions.at(-1)); return r && [...e.expressions.slice(0, -1).map(statement), ...r]; }
      if (e.type === "ConditionalExpression") { const a = go(e.consequent), b = go(e.alternate); return a && b && [ifStatement(e.test, a, b)]; }
      if (isImmediate(e)) { let ok = true; const r = this.tails(e, (v) => { const x = go(v); if (!x) ok = false; return x ?? []; }); return ok ? r : null; }
      return then(e);
    };
    if (d.init.type === "CallExpression" && !isImmediate(d.init)) return false; // not taken apart yet
    const r = go(d.init);
    if (!r) return false;
    this.rounds?.delete(name);
    this.touch();
    stmts.splice(i, stmts.length - i, ...r);
    return true;
  }

  replace(root, name, value) {
    const go = (n) => {
      each(n, (c, k, i) => {
        if (c.type === "Identifier" && c.name === name && !((k === "property" || k === "key") && plainKey(n))) { const v = t.cloneNode(value, true); if (i < 0) n[k] = v; else n[k][i] = v; } else go(c);
      });
    };
    go(root);
  }

  /**
   * A call of a helper that stands for syntax, with the helper written out:
   * `tryCatch(f, g)`, `loop(test, step)`.
   */
  helperCall(e, fn) {
    if (fn.async || fn.generator || fn.body.type !== "BlockStatement" || !e.arguments.some(isLambda) || e.arguments.some((a) => a.type === "SpreadElement")) return null;
    const kind = this.helperKind(fn);
    if (!kind) return null;
    const c = this.copy(fn);
    c.type = "ArrowFunctionExpression";
    c.id = null;
    c.expression = false;
    if (kind === "loop") {
      this.rounds ??= new Set();
      walk(c.body, (n) => { if (n.type === "VariableDeclarator" && n.init?.type === "CallExpression" && n.id.type === "Identifier") this.rounds.add(n.id.name); });
    }
    walk(c.body, (n) => { if (n.type === "VariableDeclarator" && n.id.type === "Identifier") this.made.add(n.id.name); });
    this.count.helpers++;
    return this.enter(t.callExpression(c, e.arguments));
  }

  helperKind(fn) {
    const params = new Set(fn.params.map((p) => p.name));
    const callsParam = (n) => n?.type === "CallExpression" && n.callee.type === "Identifier" && params.has(n.callee.name);
    const stmts = fn.body.body;
    let kind = null;
    if (fn.params.every((p) => p.type === "Identifier") && !some(fn.body, (n) => FORBIDDEN.test(n.type) || isFn(n))) {
      const [a] = stmts;
      if (stmts.length === 1 && a.type === "TryStatement" && a.handler && [a.block, a.handler.body, ...(a.finalizer ? [a.finalizer] : [])].every((b) => b.body.length === 1 && callsParam(b.body[0].argument ?? b.body[0].expression))) kind = "try";
      const loop = stmts.find(isLoop);
      if (loop && stmts.length <= 3 && bodyOf(loop.body).some((s) => s.type === "VariableDeclaration" && callsParam(s.declarations[0].init)) && some(loop.body, (n) => n.type === "BreakStatement") && some(loop.body, (n) => n.type === "ReturnStatement")) kind = "loop";
    }
    return kind;
  }

  // ------------------------------------------------------------- functions
  fn(n) {
    for (const p of n.params) if (p.type === "AssignmentPattern") p.right = this.expr(p.right, p, "right");
    if (n.body.type === "BlockStatement") {
      this.prefix(n.body.body);
      n.body.body = this.list(n.body.body, {});
      const last = n.body.body.at(-1);
      if (last?.type === "ReturnStatement" && !last.argument) n.body.body.pop();
      if (n.type === "ArrowFunctionExpression" && n.body.body.length === 1 && n.body.body[0].type === "ReturnStatement" && this.lambdaParent !== n) {
        n.body = n.body.body[0].argument;
        n.expression = true;
      }
    } else n.body = this.expr(n.body, n, "body");
    return n;
  }

  klass(c) {
    if (c.superClass) c.superClass = this.expr(c.superClass, c, "superClass");
    for (const m of c.body.body) {
      if (m.computed) { m.key = this.expr(m.key, m, "key"); this.nameKey(m); }
      if (isFn(m)) this.fn(m);
      else if (m.type === "StaticBlock") m.body = this.list(m.body, {});
      else if (m.value) m.value = this.expr(m.value, m, "value");
    }
  }

  /** arguments become variables of the body, so that the call has none */
  enter(call) {
    const fn = call.callee;
    if (fn.async || fn.generator || !fn.params.every((p) => p.type === "Identifier") || call.arguments.some((a) => a.type === "SpreadElement")) return null;
    if (fn.type === "FunctionExpression" && (fn.id || some(fn.body, (n) => n.type === "ThisExpression" || (n.type === "Identifier" && n.name === "arguments")))) return null;
    if (some(fn.body, (n) => n.type === "Identifier" && n.name === "arguments") || call.arguments.some((a) => some(a, (n) => /^(Await|Yield)Expression$/.test(n.type)))) return null;
    const own = fn.body.type === "BlockStatement" ? fn.body.body : [t.returnStatement(fn.body)];
    const decls = [];
    fn.params.forEach((p, i) => {
      this.made.add(p.name);
      const a = call.arguments[i];
      const written = !this.info.get(p.name) || this.info.get(p.name).writes > 0;
      decls.push(t.variableDeclaration(a && !written ? "const" : "let", [t.variableDeclarator(t.identifier(p.name), a ?? null)]));
    });
    for (const a of call.arguments.slice(fn.params.length)) decls.push(statement(a));
    const lambda = t.arrowFunctionExpression([], block([...decls, ...own]));
    return t.callExpression(lambda, []);
  }

  /** `((a, b, c) => (a = x, b = a, c = b))()`: x */
  chain(fn) {
    if (fn.params.length < 1 || fn.async || fn.generator || !fn.params.every((p) => p.type === "Identifier") || fn.body.type === "BlockStatement") return null;
    const params = new Set(fn.params.map((p) => p.name));
    const list = fn.body.type === "SequenceExpression" ? fn.body.expressions : [fn.body];
    if (!list.every((e) => e.type === "AssignmentExpression" && e.operator === "=" && params.has(e.left.name))) return null;
    const held = new Map(), values = [];
    let last = null;
    for (const e of list) {
      let r = e.right;
      if (r.type === "SequenceExpression" && r.expressions.slice(0, -1).every((x) => this.discardable(x))) r = r.expressions.at(-1);
      if (r.type === "Identifier" && params.has(r.name)) last = held.get(r.name) ?? 0;
      else {
        if (some(r, (n) => n.type === "Identifier" && params.has(n.name), true)) return null;
        values.push(r);
        last = values.length;
      }
      held.set(e.left.name, last);
    }
    if (last !== values.length || !values.slice(0, -1).every(pure)) return null;
    return values.at(-1);
  }

  // ----------------------------------------------------------- expressions
  /** an expression whose value is only tested */
  condition(e, parent) {
    e = this.expr(e, parent, "test");
    while (e.type === "UnaryExpression" && e.operator === "!" && e.argument.type === "UnaryExpression" && e.argument.operator === "!") { this.touch(); e = e.argument.argument; }
    return e;
  }

  step(e) {
    // v = v + 1
    if (e.type === "AssignmentExpression" && e.operator === "=" && e.left.type === "Identifier" && e.right.type === "BinaryExpression" && /^[+-]$/.test(e.right.operator) && e.right.left.type === "Identifier" && e.right.left.name === e.left.name && literal(e.right.right) === 1) {
      this.touch();
      return t.updateExpression(e.right.operator + e.right.operator, e.left);
    }
    return e;
  }

  expr(n, parent, key) {
    if (isLambda(n)) { this.fn(n); return n; }
    if (n.type === "ClassExpression") { this.klass(n); return n; }
    if (n.type === "CallExpression" && isLambda(n.callee)) {
      const r = this.beforeCall(n);
      if (r) { this.touch(); return this.expr(r, parent, key); }
    }
    if (n.type !== "Identifier") {
      each(n, (c, k, i) => {
        if (/^(TemplateElement|PrivateName|Import|Super)$/.test(c.type) || ((k === "property" || k === "key") && plainKey(n))) return;
        if (k === "left" && n.type === "AssignmentExpression" && c.type !== "MemberExpression") { this.patternKeys(c); return; }
        if (k === "argument" && n.type === "UpdateExpression" && c.type === "Identifier") return;
        if (c.type === "ObjectMethod") { if (c.computed) { c.key = this.expr(c.key, c, "key"); this.nameKey(c); } this.fn(c); return; }
        if (c.type === "ObjectProperty" || c.type === "SpreadElement") { this.part(c); return; }
        const r = this.expr(c, n, k);
        if (i < 0) n[k] = r; else n[k][i] = r;
      });
    }
    const r = this.reduce(n, parent, key);
    if (r === n) return n;
    this.touch();
    return r;
  }

  part(p) {
    if (p.type === "SpreadElement") { p.argument = this.expr(p.argument, p, "argument"); return; }
    if (p.computed) { p.key = this.expr(p.key, p, "key"); this.nameKey(p); }
    p.value = this.expr(p.value, p, "value");
  }

  /** `["name"]: …` */
  nameKey(p) {
    if (!p.computed) return;
    const v = literal(p.key);
    if (typeof v !== "string" && typeof v !== "number") return;
    if (v === "__proto__" || (v === "constructor" && p.type === "ClassMethod")) return;
    p.key = typeof v === "string" && t.isValidIdentifier(v, false) ? t.identifier(v) : toNode(v);
    p.computed = false;
    this.touch();
  }

  /** calls of a lambda, seen before their parts are rewritten */
  beforeCall(n) {
    const fn = n.callee;
    if (!n.arguments.length) {
      const x = this.chain(fn);
      if (x) { this.count.lambdas++; return x; }
      if (!fn.params.length && !fn.async && !fn.generator && fn.body.type !== "BlockStatement" && fn.type === "ArrowFunctionExpression") { this.count.lambdas++; return fn.body; }
    }
    if (n.arguments.length && fn.body.type !== "Identifier" && n.arguments.every(isConstant) && n.arguments.some((a) => typeof literal(a) === "string" || a.type === "ArrayExpression") && this.closed(fn)) {
      const v = this.decode(null, fn, n.arguments);
      if (v) { this.count.strings++; return v; }
    }
    // `(v => v === undefined ? next : v)(c ? a : undefined)`: decided separately for each value
    if (n.arguments.length === 1 && fn.params.length === 1 && fn.body.type === "ConditionalExpression" && fn.params[0].type === "Identifier") {
      const r = this.decide(fn, n.arguments[0]);
      if (r) return r;
    }
    if (!fn.params.length && !n.arguments.length) return null;
    return this.enter(n);
  }

  decide(fn, arg) {
    const p = fn.params[0].name;
    if (fn.body.test.type !== "BinaryExpression" || !some(fn.body.test, (x) => x.type === "Identifier" && x.name === p)) return null;
    let used = 0;
    const go = (a) => {
      if (a.type === "SequenceExpression") { const r = go(a.expressions.at(-1)); return r && t.sequenceExpression([...a.expressions.slice(0, -1), r]); }
      if (a.type === "ConditionalExpression") { const x = go(a.consequent), y = go(a.alternate); return x && y && t.conditionalExpression(a.test, x, y); }
      if (!copyable(a)) return null;
      const test = t.unaryExpression("!", t.cloneNode(fn.body.test, true));
      this.replace(test, p, a);
      const v = truth(this.expr(test, null, null));
      if (v === null) return null;
      const side = v ? fn.body.alternate : fn.body.consequent;
      if (!copyable(side) && ++used > 1) return null;
      const r = t.unaryExpression("!", side);
      if (copyable(side)) r.argument = t.cloneNode(side, true);
      this.replace(r, p, a);
      return r.argument;
    };
    if (arg.type !== "ConditionalExpression" && arg.type !== "SequenceExpression") return null;
    return go(arg);
  }

  reduce(n, parent, key) {
    switch (n.type) {
      case "Identifier": return this.identifier(n, parent, key);
      case "ParenthesizedExpression": return n.expression;
      case "UnaryExpression": {
        const v = literal(n.argument);
        if (n.operator === "-" && typeof v === "number") return n;
        const f = UNARY[n.operator];
        if (f && v !== NONE) return toNode(f(v)) ?? n;
        if (n.operator === "!") { const x = truth(n.argument); if (x !== null) return toNode(!x); }
        if (n.operator === "void" && pure(n.argument)) return undef();
        // ~~x of something that is an integer already
        return n;
      }
      case "BinaryExpression": return this.binary(n);
      case "LogicalExpression": {
        const v = literal(n.left);
        const known = n.operator === "??" ? (v === NONE ? (isLambda(n.left) ? true : null) : v !== null && v !== undefined) : truth(n.left);
        if (n.operator !== "??" && (n.left.type === "ArrayExpression" || n.left.type === "ObjectExpression") && n.operator === "||") return n.left;
        if (known === null || !pure(n.left)) return n;
        return (n.operator === "&&") === known ? n.right : n.left;
      }
      case "ConditionalExpression": {
        const v = truth(n.test);
        if (v !== null && pure(n.test)) return v ? n.consequent : n.alternate;
        if (literal(n.consequent) === true && literal(n.alternate) === false && isBoolean(n.test)) return n.test;
        return n;
      }
      case "SequenceExpression": {
        const list = n.expressions.flatMap((e) => (e.type === "SequenceExpression" ? e.expressions : [e]));
        const last = list.pop();
        const kept = list.filter((e) => !this.discardable(e));
        if (kept.length === n.expressions.length - 1 && last === n.expressions.at(-1)) return n;
        // `(0, o.f)()` calls without `this`
        if (!kept.length && key === "callee" && last.type === "MemberExpression" && !isBuiltinStatic(last)) return n.expressions.length === 2 && literal(n.expressions[0]) === 0 ? n : t.sequenceExpression([toNode(0), last]);
        return kept.length ? t.sequenceExpression([...kept, last]) : last;
      }
      case "MemberExpression": return this.member(n);
      case "ObjectExpression": {
        // {...{ a: 1 }}
        if (!n.properties.some((p) => p.type === "SpreadElement" && p.argument.type === "ObjectExpression")) return n;
        n.properties = n.properties.flatMap((p) => (p.type === "SpreadElement" && p.argument.type === "ObjectExpression" && !p.argument.properties.some((q) => q.type === "ObjectMethod" && q.kind !== "method") ? p.argument.properties : [p]));
        this.touch();
        return n;
      }
      case "TemplateLiteral": {
        const at = n.expressions.findIndex((e) => literal(e) !== NONE);
        if (at < 0) return n;
        const quasis = n.quasis.map((q) => q.value.cooked);
        const expressions = [...n.expressions];
        for (let i = expressions.length - 1; i >= 0; i--) {
          const v = literal(expressions[i]);
          if (v === NONE) continue;
          quasis.splice(i, 2, quasis[i] + String(v) + quasis[i + 1]);
          expressions.splice(i, 1);
        }
        if (!expressions.length) return t.stringLiteral(quasis[0]);
        return t.templateLiteral(quasis.map((q, i) => t.templateElement({ raw: q.replace(/[\\`]|\$\{/g, "\\$&"), cooked: q }, i === quasis.length - 1)), expressions);
      }
      case "CallExpression": return this.call(n, parent, key);
      default: return n;
    }
  }

  identifier(n, parent, key) {
    const i = this.info.get(n.name);
    if (!i?.decl) return n;
    const v = this.valueOf(n.name);
    if (!v || v === n) return n;
    const mine = this.made.has(n.name);
    const isKey = (key === "property" && parent.type === "MemberExpression") || key === "key" || (parent.type === "CallExpression" && key === "arguments" && parent.arguments[1] === n && parent.arguments.length === 3);
    const text = typeof literal(v) === "string";
    const nothing = literal(v) === undefined || literal(v) === null;
    // keep the program's own named constants, but not a table of property names
    if (copyable(v) && (mine || (isKey && text) || nothing)) {
      if (v.type === "Identifier" && !nothing && literal(v) === NONE) {
        if (v.name === n.name) return n;
        const o = this.info.get(v.name);
        // the counter of a loop is the same during a round
        if (o?.decl ? o.writes > 0 && !(mine && o.counter && o.steps === o.writes) : !STANDARD.has(v.name)) return n;
      }
      return t.cloneNode(v, true);
    }
    // a function that was only passed along; one that computes a constant is run instead
    if (mine && isLambda(v) && key === "callee" && parent.arguments.length && parent.arguments.every(isConstant) && this.closed(v)) return n;
    if (mine && isLambda(v) && i.reads === 1 && !i.writes && i.decl.type === "var" && v !== parent) {
      i.decl.node.dead = true;
      i.decl.node.init = null;
      return v;
    }
    return n;
  }

  binary(n) {
    const f = BINARY[n.operator];
    if (!f) return n;
    let a = literal(n.left), b = literal(n.right);
    if (n.operator === "+") {
      if (a === NONE && typeof b === "string") a = textOf(n.left);
      if (b === NONE && typeof a === "string") b = textOf(n.right);
    }
    if (a !== NONE && b !== NONE) return toNode(f(a, b)) ?? n;
    if (/^[!=]==$/.test(n.operator)) {
      const eq = this.identical(n.left, n.right);
      if (eq !== null) return toNode(n.operator === "===" ? eq : !eq);
    }
    // "a" + (x + …) stays; ("a" + "b") + x is folded by its parts; x + "a" + "b" is
    if (n.operator === "+" && typeof b === "string" && n.left.type === "BinaryExpression" && n.left.operator === "+" && typeof literal(n.left.right) === "string") {
      return t.binaryExpression("+", n.left.left, t.stringLiteral(literal(n.left.right) + b));
    }
    return n;
  }

  /** two values that can only be the same if they are the same object */
  identical(a, b) {
    const kind = (e) => {
      if (literal(e) !== NONE) return "plain";
      if (e.type !== "Identifier") return null;
      const v = this.info.get(e.name)?.writes === 0 ? this.valueOf(e.name) : null;
      return v && (isLambda(v) || v.type === "ObjectExpression" || v.type === "ArrayExpression") ? "own:" + e.name : null;
    };
    const x = kind(a), y = kind(b);
    if (!x || !y || (x === "plain" && y === "plain")) return null;
    return x === y;
  }

  member(n) {
    if (n.computed) {
      const k = literal(n.property);
      const s = literal(n.object);
      if (typeof k === "number" && Number.isInteger(k) && k >= 0) {
        if (typeof s === "string") return toNode(s[k]);
        if (n.object.type === "ArrayExpression" && n.object.elements.every((e) => e && e.type !== "SpreadElement")) {
          const { elements } = n.object;
          if (elements.every((e, i) => i === k || pure(e))) return elements[k] ?? undef();
        }
      }
      if (typeof k === "string" && t.isValidIdentifier(k, false)) { n.computed = false; n.property = t.identifier(k); this.touch(); }
    }
    if (n.computed) {
      // [f, g][c ? 0 : 1]
      const c = n.property;
      if (n.object.type === "ArrayExpression" && c.type === "ConditionalExpression" && n.object.elements.every((e) => e && isLambda(e)) && n.object.elements.length === 2) {
        const [x, y] = [literal(c.consequent), literal(c.alternate)], { elements } = n.object;
        if (elements[x] && elements[y] && x !== y) return t.conditionalExpression(c.test, elements[x], elements[y]);
      }
      return n;
    }
    const { name } = n.property;
    if (n.object.type === "Identifier" && n.object.name === "globalThis" && !this.info.get("globalThis")?.decl && STANDARD.has(name) && !this.info.get(name)?.decl) return t.identifier(name);
    if (name === "constructor") {
      const s = literal(n.object);
      if (typeof s === "string") return t.identifier("String");
      if (typeof s === "number") return t.identifier("Number");
    }
    if (name === "length" && typeof literal(n.object) === "string") return toNode(literal(n.object).length);
    return n;
  }

  call(n) {
    const { callee } = n;
    if (callee.type === "ConditionalExpression" && isLambda(callee.consequent) && isLambda(callee.alternate) && !n.arguments.length) {
      return t.conditionalExpression(callee.test, t.callExpression(callee.consequent, []), t.callExpression(callee.alternate, []));
    }
    if (isBuiltinStatic(callee) && callee.object.name === "Reflect") {
      const [f, a, b] = n.arguments;
      if (callee.property.name === "construct" && n.arguments.length === 2 && a.type === "ArrayExpression" && a.elements.every(Boolean) && (f.type === "Identifier" || f.type === "MemberExpression")) return t.newExpression(f, a.elements);
      void b;
    }
    if (isLambda(callee)) return this.immediate(n);
    if (callee.type !== "Identifier") return n;
    if (callee.name === "RegExp" && n.arguments.length && n.arguments.every((a) => typeof literal(a) === "string")) {
      try {
        const x = new RegExp(...n.arguments.map(literal));
        return t.regExpLiteral(x.source, x.flags);
      } catch { return n; }
    }
    const fn = this.functionOf(callee.name);
    if (!fn) return n;
    const written = this.helperCall(n, fn);
    if (written) return written;
    const decoded = this.decode(callee.name, fn, n.arguments);
    if (decoded) { this.count.strings++; return decoded; }
    const i = this.info.get(callee.name);
    if (this.made.has(callee.name) && i.reads === 1 && i.decl.type === "var" && n.arguments.every(isConstant)) {
      i.decl.node.dead = true;
      i.decl.node.init = null;
      return this.enter(t.callExpression(fn, n.arguments)) ?? t.callExpression(fn, n.arguments);
    }
    if (this.forwards(fn) && !n.arguments.some((a) => a.type === "SpreadElement")) return this.enter(t.callExpression(this.copy(fn), n.arguments)) ?? n;
    return n;
  }

  /** what is left of a lambda called on the spot */
  immediate(n) {
    const fn = n.callee;
    if (n.arguments.length || fn.params.length || fn.async || fn.generator || fn.type !== "ArrowFunctionExpression") return n;
    if (fn.body.type !== "BlockStatement") return fn.body;
    const { body } = fn.body;
    if (!body.length) return undef();
    // only expressions
    const last = body.at(-1);
    if (!body.slice(0, -1).every((s) => s.type === "ExpressionStatement") || !(last.type === "ExpressionStatement" || last.type === "ReturnStatement")) return n;
    const list = body.slice(0, -1).map((s) => s.expression);
    if (last.type === "ExpressionStatement") list.push(last.expression, undef()); else list.push(last.argument ?? undef());
    return list.length === 1 ? list[0] : t.sequenceExpression(list);
  }

  /** `(f, args) => Reflect.construct(f, args)`, `(o, k, d) => (Object.defineProperty(o, k, d), o)` */
  forwards(fn) {
    if (!fn.params.length || fn.async || fn.generator || !fn.params.every((p) => p.type === "Identifier") || fn.type !== "ArrowFunctionExpression") return false;
    const params = new Set(fn.params.map((p) => p.name));
    const isParam = (e) => e.type === "Identifier" && params.has(e.name);
    const calls = (e, deep = 0) => {
      if (e?.type !== "CallExpression" || deep > 4) return false;
      if (e.callee.type === "Identifier" && e.callee.name === "RegExp") return e.arguments.every(isParam);
      if (isBuiltinStatic(e.callee) && /^(Reflect|Object)$/.test(e.callee.object.name)) return e.arguments.every(isParam);
      if (e.callee.type !== "Identifier") return false;
      const f = this.functionOf(e.callee.name);
      return !!f && f !== fn && f.type === "ArrowFunctionExpression" && calls(f.body.type === "SequenceExpression" ? f.body.expressions[0] : f.body, deep + 1) && e.arguments.every((a) => isParam(a) || a.type === "ObjectExpression");
    };
    if (fn.body.type === "SequenceExpression") return fn.body.expressions.length === 2 && isParam(fn.body.expressions[1]) && calls(fn.body.expressions[0]);
    return calls(fn.body);
  }

  // ------------------------------------------------- calls that are constant
  decode(name, fn, args) {
    const mine = (name === null || this.made.has(name)) && args.length && args.every(isConstant);
    // a calculator that is given its program as numbers
    const program = !mine && args.length === 2 && args[0].type === "ArrayExpression" && args[0].elements.length > 2 && isConstant(args[0]) && args[1].type === "ArrayExpression" && args[1].elements.every((e) => e && (copyable(e) || isConstant(e))) && some(fn.body, (n) => n.type === "SwitchStatement");
    if (!mine && !program) return null;
    if (!this.closed(fn)) return null;
    let c = this.compiled.get(fn);
    if (!c) {
      const I = new Evaluator({ maxSteps: 2e6, deadline: Math.min(this.deadline, Date.now() + 2000) });
      const state = { choices: [], taken: 0 };
      const no = () => { throw new Error("not a constant"); };
      I.hooks = { alloc: (o) => o, isCell: () => false, read() {}, write() {}, emit: no, effect: no, decide(c2) { if (state.taken < state.choices.length) return state.choices[state.taken++]; throw new Fork(c2); } };
      const node = t.cloneNode(fn, true);
      node.type = node.type === "FunctionDeclaration" ? "FunctionExpression" : node.type;
      node.id = null;
      try {
        I.program(t.file(t.program([statement(t.assignmentExpression("=", t.memberExpression(t.identifier("globalThis"), t.identifier("answer")), node))])))();
        c = { I, state, f: I.host.global.answer };
      } catch { c = { f: null }; }
      this.compiled.set(fn, c);
    }
    if (!c.f) return null;
    const free = [];
    const toValue = (a) => {
      const v = literal(a);
      if (v !== NONE) return v;
      if (a.type === "ArrayExpression") return a.elements.map(toValue);
      free.push(a);
      return sym("glob", { name: "$" + (free.length - 1) });
    };
    const values = args.map(toValue);
    const run = (choices) => {
      if (choices.length > 4) throw new Error("too many ways");
      c.state.choices = choices;
      c.state.taken = 0;
      try {
        return this.express(c.I.call(c.f, undefined, structuredCloneSyms(values)), free);
      } catch (e) {
        if (!(e instanceof Fork)) throw e;
        return t.conditionalExpression(this.express(e.cond, free), run([...choices, true]), run([...choices, false]));
      }
    };
    try { return run([]); } catch { return null; }
  }

  express(v, free) {
    if (!(v instanceof Sym)) {
      const n = v !== null && typeof v === "object" ? null : toNode(v);
      if (!n) throw new Error("not a constant");
      return n;
    }
    if (v.k === "glob" && v.name[0] === "$") return t.cloneNode(free[+v.name.slice(1)], true);
    if (v.k === "bin") return t.binaryExpression(v.op, this.express(v.a, free), this.express(v.b, free));
    if (v.k === "un") return t.unaryExpression(v.op, this.express(v.a, free));
    throw new Error("not a constant");
  }

  /** depends on nothing but its arguments and builtins */
  closed(fn) {
    const own = new Set(fn.params.flatMap((p) => boundNames(p)).map((i) => i.name));
    walk(fn, (n) => {
      if (n.type === "VariableDeclarator") boundNames(n.id).forEach((i) => own.add(i.name));
      else if (n !== fn && isFn(n)) { n.params.forEach((p) => boundNames(p).forEach((i) => own.add(i.name))); if (n.id) own.add(n.id.name); }
    });
    let ok = true;
    variables(fn, (n, p, k) => { if (p === fn && k === "id") return; if (!own.has(n.name) && !(SAFE_GLOBALS.has(n.name) && n.name !== "arguments")) ok = false; });
    return ok && !some(fn, (n) => FORBIDDEN.test(n.type) || (n.type === "MemberExpression" && n.object.name === "Math" && n.property.name === "random"), true);
  }
}

const isConstant = (a) => literal(a) !== NONE || (a.type === "ArrayExpression" && a.elements.every((e) => e && isConstant(e)));
const structuredCloneSyms = (v) => (Array.isArray(v) ? v.map(structuredCloneSyms) : v);
const isBoolean = (n) => (n.type === "BinaryExpression" && /^([!=]==?|[<>]=?|in|instanceof)$/.test(n.operator)) || (n.type === "UnaryExpression" && n.operator === "!");
const isImmediate = (n) => n?.type === "CallExpression" && n.callee.type === "ArrowFunctionExpression" && !n.callee.async && !n.callee.params.length && !n.arguments.length && n.callee.body.type === "BlockStatement";

/** is `id` something that `node` assigns to? */
function inTarget(node, id) {
  if (node.type === "VariableDeclaration") return node.declarations.some((d) => boundNames(d.id).includes(id));
  if (node.type === "VariableDeclarator") return boundNames(node.id).includes(id);
  if (node.type === "AssignmentExpression") return boundNames(node.left).includes(id);
  if (node.type === "ForInStatement" || node.type === "ForOfStatement") return inTarget(node.left, id) || node.left === id || boundNames(node.left).includes(id);
  return node.id === id || node.argument === id;
}

/** the tell-tale shapes; ordinary code has a few of them at most */
const HINTS = [/\(\(\w+(?:, ?\w+){3,}\) ?=> ?\(?\w+ ?= ?\(/g, /\(!?[\dn{\[][^()]{0,6} ?\+ ?""\)\[\d+\]/g, /\(\{\} ?\+ ?""\)\[\d+\]/g, /\[\]\[0\]/g];

export function unwrapFunctions(ast, { deadline = Date.now() + 20_000 } = {}) {
  const code = generate(ast, { compact: true, comments: false });
  if (HINTS.reduce((sum, h) => sum + (code.match(h)?.length ?? 0), 0) < 8) return null;
  const n = new Unwrapper(ast, { deadline }).run();
  if (!n.lambdas && !n.strings) return null;
  const parts = [`${n.lambdas} function(s) that only pass a value along`, `${n.strings} encoded string(s) or number(s)`];
  if (n.helpers) parts.push(`${n.helpers} loop / try helper call(s)`);
  if (n.classes) parts.push(`${n.classes} class(es)`);
  if (n.machines) parts.push(`${n.machines} state machine(s)`);
  return { title: "Unwrap nested functions", why: `partially evaluated: ${parts.join(", ")}` };
}
