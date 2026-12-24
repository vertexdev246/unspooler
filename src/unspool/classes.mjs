/**
 * Classes that were compiled to a constructor function and calls that define
 * its members:
 *
 *   function Shape(n) { check(new.target); this.n = n; }
 *   method(method(Shape.prototype, "a", function () { … }), "b", function () { … });
 *   Object.defineProperty(Shape.prototype, "c", { get: function () { … } });
 *
 * where `method` and `field` are helpers around Object.defineProperty.
 */
import { t } from "./ast.mjs";

const isName = (n, name) => n?.type === "Identifier" && n.name === name;
const isStatic = (n, object, property) => n?.type === "MemberExpression" && !n.computed && isName(n.object, object) && n.property.name === property;
const callOf = (n, object, property) => n?.type === "CallExpression" && isStatic(n.callee, object, property);
const isNewTarget = (n) => n?.type === "MetaProperty" && n.meta.name === "new";
const isFn = (n) => n?.type === "FunctionExpression" || n?.type === "ArrowFunctionExpression";

function eachChild(node, f) {
  for (const key of t.VISITOR_KEYS[node.type] ?? []) {
    const v = node[key];
    if (Array.isArray(v)) { for (let i = 0; i < v.length; i++) if (v[i]) f(v[i], (x) => { v[i] = x; }); } else if (v) f(v, (x) => { node[key] = x; });
  }
}

const mentions = (node, test) => { let hit = false; const go = (n) => { if (hit || (hit = test(n))) return; eachChild(n, go); }; go(node); return hit; };

function props(desc) {
  if (desc?.type !== "ObjectExpression" || !desc.properties.every((p) => p.type === "ObjectProperty" && !p.computed)) return null;
  return Object.fromEntries(desc.properties.map((p) => [p.key.name ?? p.key.value, p.value]));
}

/** `(o, k, v) => (Object.defineProperty(o, k, { value: v, enumerable: … }), o)` */
function definer(fn) {
  if (fn?.type !== "ArrowFunctionExpression" || fn.params.length !== 3 || fn.body.type !== "SequenceExpression" || fn.body.expressions.length !== 2) return null;
  const [o, k, v] = fn.params.map((p) => p.name), [call, result] = fn.body.expressions;
  if (!isName(result, o) || !callOf(call, "Object", "defineProperty") || !isName(call.arguments[0], o) || !isName(call.arguments[1], k)) return null;
  const d = props(call.arguments[2]);
  return d && isName(d.value, v) ? { enumerable: d.enumerable?.value === true } : null;
}

/** `(x) => x || fail(…)`: a class called without `new` */
const isCheck = (fn) => fn?.type === "ArrowFunctionExpression" && fn.params.length === 1 && fn.body.type === "LogicalExpression" && fn.body.operator === "||" && isName(fn.body.left, fn.params[0].name) && fn.body.right.type === "CallExpression";

/** `(o, k, v, own) => (own && field(o, k, v), v)` */
const isInitializer = (fn, helpers) => fn?.type === "ArrowFunctionExpression" && fn.params.length === 4 && fn.body.type === "SequenceExpression" && fn.body.expressions.length === 2 &&
  isName(fn.body.expressions[1], fn.params[2].name) && fn.body.expressions[0].type === "LogicalExpression" && fn.body.expressions[0].right.type === "CallExpression" && helpers.get(fn.body.expressions[0].right.callee.name)?.enumerable;

export function rebuildClasses(ast) {
  const helpers = new Map();
  const constants = [];
  const scan = (n) => {
    if (n.type === "VariableDeclaration" && n.kind === "const") for (const d of n.declarations) if (d.id.type === "Identifier" && d.init) constants.push([d.id.name, d.init]);
    eachChild(n, scan);
  };
  scan(ast.program);
  for (const [name, init] of constants) { const d = definer(init); if (d) helpers.set(name, d); }
  const checks = new Set(constants.filter(([, i]) => isCheck(i)).map(([n]) => n));
  const initializers = new Set(constants.filter(([, i]) => isInitializer(i, helpers)).map(([n]) => n));
  if (!checks.size) return 0;
  const texts = new Map(constants.filter(([, i]) => i.type === "StringLiteral").map(([n, i]) => [n, i.value]));
  const text = (n) => (n?.type === "StringLiteral" ? n.value : n?.type === "Identifier" ? texts.get(n.name) : undefined);
  let built = 0;

  const lists = [];
  const find = (n) => {
    if (n.type === "Program" || n.type === "BlockStatement") lists.push(n);
    eachChild(n, find);
  };
  find(ast.program);
  for (const list of lists) {
    for (let i = 0; i < list.body.length; i++) {
      const f = list.body[i];
      const first = f.type === "FunctionDeclaration" ? f.body.body[0] : null;
      if (first?.type !== "ExpressionStatement" || first.expression.type !== "CallExpression" || !checks.has(first.expression.callee.name) || !isNewTarget(first.expression.arguments[0])) continue;
      const r = build(f, list.body, i + 1);
      if (!r) continue;
      list.body.splice(i, r.end - i, r.node);
      built++;
    }
  }
  return built;

  function build(f, stmts, from) {
    const { name } = f.id;
    const isProto = (n) => isStatic(n, name, "prototype");
    const members = [], aliases = new Set();
    let base = null, linked = 0;

    /** the object that `n` defines members on: "proto", "static", or null */
    const target = (n) => {
      if (isProto(n) || aliases.has(n?.name)) return "proto";
      if (isName(n, name)) return "static";
      return define(n);
    };
    const define = (n) => {
      if (n?.type !== "CallExpression") return null;
      const h = n.callee.type === "Identifier" ? helpers.get(n.callee.name) : null;
      const plain = callOf(n, "Object", "defineProperty");
      if (!h && !plain) return null;
      const on = target(n.arguments[0]);
      const key = text(n.arguments[1]);
      if (!on || key === undefined) return null;
      const d = h ? { value: n.arguments[2], enumerable: h.enumerable } : props(n.arguments[2]);
      if (!d) return null;
      if (d.get || d.set) {
        for (const kind of ["get", "set"]) if (d[kind]) { if (d[kind].type !== "FunctionExpression") return null; members.push({ on, key, kind, value: d[kind] }); }
        return on;
      }
      const enumerable = d.enumerable === true || d.enumerable?.value === true;
      if (!d.value || (on === "proto" && (enumerable || !isFn(d.value)))) return null;
      members.push({ on, key, kind: enumerable ? "field" : "method", value: d.value });
      return on;
    };

    let end = from;
    for (; end < stmts.length; end++) {
      const s = stmts[end];
      const before = members.length;
      if (s.type === "ExpressionStatement") {
        const e = s.expression;
        if (callOf(e, "Object", "setPrototypeOf") && e.arguments[1]) {
          const [a, b] = e.arguments;
          if (isProto(a) && b.type === "MemberExpression" && !b.computed && b.property.name === "prototype" && b.object.type === "Identifier") { base = b.object; linked++; continue; }
          if (isName(a, name) && b.type === "Identifier") { linked++; continue; }
          break;
        }
        if (define(e)) continue;
      } else if (s.type === "VariableDeclaration" && s.declarations.length === 1 && s.declarations[0].id.type === "Identifier") {
        const d = s.declarations[0];
        if (define(d.init) === "proto") { aliases.add(d.id.name); continue; }
      }
      members.length = before;
      break;
    }
    if (linked !== 0 && linked !== 2) return null;

    const body = f.body.body.slice(1);
    const constructor = construct(body, base);
    if (!constructor) return null;
    const made = [];
    if (f.params.length || constructor.length) made.push(t.classMethod("constructor", t.identifier("constructor"), f.params, t.blockStatement(constructor)));
    for (const m of members) {
      const key = t.isValidIdentifier(m.key, false) ? t.identifier(m.key) : t.stringLiteral(m.key);
      const isStaticMember = m.on === "static";
      if (m.kind === "field") { made.push(t.classProperty(key, m.value, null, null, false, isStaticMember)); continue; }
      const block = m.value.body.type === "BlockStatement" ? m.value.body : t.blockStatement([t.returnStatement(m.value.body)]);
      if (base) superCalls(block, name);
      const method = t.classMethod(m.kind, key, m.value.params, block, false, isStaticMember, m.value.generator, m.value.async);
      made.push(method);
    }
    const node = t.classDeclaration(t.identifier(name), base, t.classBody(made));
    if (mentions(node, (n) => n.type === "Identifier" && aliases.has(n.name)) || stmts.slice(end).some((s) => mentions(s, (n) => n.type === "Identifier" && aliases.has(n.name)))) return null;
    return { node, end };
  }

  function construct(body, base) {
    const fields = (n) => {
      eachChild(n, (c, put) => {
        // this.x = initial(this, "x", value, "x" in this)
        if (c.type === "CallExpression" && c.callee.type === "Identifier" && initializers.has(c.callee.name) && c.arguments.length === 4) put(c.arguments[2]);
        fields(c);
      });
    };
    const holder = t.blockStatement(body);
    fields(holder);
    if (!base) return mentions(holder, isNewTarget) ? null : holder.body;
    // const self = Reflect.construct(base, [ … ], new.target); … return self;
    const at = body.findIndex((s) => s.type === "VariableDeclaration" && s.declarations.length === 1 && callOf(s.declarations[0].init, "Reflect", "construct"));
    if (at < 0) return null;
    const { id, init } = body[at].declarations[0], [b, args, nt] = init.arguments;
    if (!isName(b, base.name) || args.type !== "ArrayExpression" || !isNewTarget(nt)) return null;
    const last = body[body.length - 1];
    const rest = body.slice(at + 1);
    if (last?.type === "ReturnStatement" && isName(last.argument, id.name)) rest.pop();
    const out = t.blockStatement([...body.slice(0, at), t.expressionStatement(t.callExpression(t.super(), args.elements)), ...rest]);
    let ok = true;
    const self = (n, inside) => eachChild(n, (c, put) => {
      if (isName(c, id.name) && !(n.type === "MemberExpression" && !n.computed && n.property === c)) { if (inside) ok = false; else put(t.thisExpression()); return; }
      self(c, inside || c.type === "FunctionExpression" || c.type === "FunctionDeclaration");
    });
    self(out, false);
    return ok && !mentions(out, isNewTarget) ? out.body : null;
  }

  /** `Reflect.get(Object.getPrototypeOf(C.prototype), "m", this).call(this, …)` */
  function superCalls(node, name) {
    const get = (n) => {
      if (!callOf(n, "Reflect", "get") || !callOf(n.arguments[0], "Object", "getPrototypeOf")) return null;
      const [o] = n.arguments[0].arguments, key = text(n.arguments[1]);
      if (!(isStatic(o, name, "prototype") || isName(o, name)) || key === undefined || n.arguments[2]?.type !== "ThisExpression" || !t.isValidIdentifier(key, false)) return null;
      return t.memberExpression(t.super(), t.identifier(key));
    };
    eachChild(node, (c, put) => {
      const { callee } = c;
      if (c.type === "CallExpression" && callee.type === "MemberExpression" && !callee.computed && callee.property.name === "call" && c.arguments[0]?.type === "ThisExpression") {
        const m = get(callee.object);
        if (m) { c.callee = m; c.arguments.shift(); }
      }
      const m = get(c);
      if (m) put(m);
      if (c.type !== "FunctionExpression") superCalls(c, name);
    });
  }
}
