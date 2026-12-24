/**
 * A small sandboxed partial evaluator for the JavaScript subset that VM
 * runtimes are written in. The AST is compiled once into nested closures (no
 * eval / Function anywhere). Concrete values are computed for real; guest
 * values are `Sym`s and build expression trees instead.
 *
 * The guest can only ever reach the builtins listed in `makeBuiltins` and
 * functions it defines itself, and loop/call counts are bounded.
 */
import { Sym, sym } from "./sym.mjs";

export class Halt {
  constructor(value) { this.value = value; }
}
export class GuestThrow {
  constructor(value) { this.value = value; }
}
export class LimitError extends Error {}

const BREAK = { t: 1 }, CONTINUE = { t: 2 };
class Ret { constructor(v) { this.v = v; } }
class Jump { constructor(t, label) { this.t = t; this.label = label; } }

const BLOCKED = new Set(["constructor", "__proto__", "__defineGetter__", "__defineSetter__", "__lookupGetter__", "__lookupSetter__"]);

function base64ToBytes(s) {
  const T = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  s = String(s).replace(/[^A-Za-z0-9+/]/g, "");
  const out = new Uint8Array(Math.floor((s.length * 3) / 4));
  let buf = 0, bits = 0, p = 0;
  for (let i = 0; i < s.length; i++) {
    buf = ((buf << 6) | T.indexOf(s[i])) & 0xffffff;
    bits += 6;
    if (bits >= 8) { bits -= 8; out[p++] = (buf >> bits) & 255; }
  }
  return out;
}
export const atobPure = (s) => {
  const b = base64ToBytes(s);
  let out = "";
  for (let i = 0; i < b.length; i++) out += String.fromCharCode(b[i]);
  return out;
};

export class Interp {
  constructor({ maxSteps = 5e7, deadline = Infinity } = {}) {
    this.budget = maxSteps;
    this.deadline = deadline; // Date.now() value; one step can be slow, so steps alone do not bound time
    // hooks filled in by the machine layer
    this.regs = null;       // the VM's flat slot array
    this.code = null;       // the VM's bytecode array
    this.base = Infinity;   // first register slot of the current frame
    this.hooks = null;
    this.haltLoop = null;
    this.decide = null;     // (cond) => boolean, for symbolic conditions
    this.symLoop = false;
    this.lastMapValue = new Map();
    this.globalObject = {};
    this.builtins = this.makeBuiltins();
  }

  tick() {
    if (--this.budget < 0) throw new LimitError("VM analysis step limit exceeded");
    if ((this.budget & 255) === 0 && Date.now() > this.deadline) throw new LimitError("VM analysis time limit exceeded");
  }

  makeBuiltins() {
    const I = this;
    const from = (a, f) => (typeof a === "string" ? base64ToBytes(a) : Uint8Array.from(a, f));
    class TrackedWeakMap extends WeakMap {
      set(k, v) { I.lastMapValue.set(k, v); return super.set(k, v); }
    }
    const ObjectFn = (x) => x;
    ObjectFn.create = (p) => Object.create(p === null ? null : p);
    ObjectFn.getOwnPropertyDescriptor = (o, k) =>
      o instanceof Sym || k instanceof Sym || BLOCKED.has(k) ? undefined : Object.getOwnPropertyDescriptor(o, k);
    ObjectFn.defineProperty = (o, k, d) => {
      if (o instanceof Sym) I.hooks?.defineProp(o, k, d);
      else if (!(k instanceof Sym) && !BLOCKED.has(k) && o && typeof o === "object") Object.defineProperty(o, k, d);
      return o;
    };
    ObjectFn.getPrototypeOf = (o) => (o instanceof Sym ? o : null);
    ObjectFn.getOwnPropertyNames = (o) => (o instanceof Sym ? [] : Object.getOwnPropertyNames(o));
    ObjectFn.prototype = {
      hasOwnProperty: function (k) {
        return this === I.globalObject ? true : Object.prototype.hasOwnProperty.call(this, k);
      },
    };
    const ArrayFn = function (n) { return n === undefined ? [] : new Array(n); };
    ArrayFn.prototype = { slice: Array.prototype.slice };
    const ReflectObj = {
      set: (o, k, v) => {
        if (o instanceof Sym) I.hooks?.setProp(o, k, v);
        else I.set(o, k, v);
        return true;
      },
      construct: (f, a) =>
        f instanceof Sym
          ? sym("new", a instanceof Sym ? { fn: f, spread: a } : { fn: f, args: a.slice() })
          : I.construct(f, a),
    };
    const MathObj = Object.create(null);
    for (const k of Object.getOwnPropertyNames(Math)) MathObj[k] = Math[k];
    MathObj.pow = (a, b) =>
      a instanceof Sym || b instanceof Sym ? sym("bin", { op: "**", a, b }) : Math.pow(a, b);
    const g = this.globalObject;
    const err = (name) => function (m) { return { name, message: m }; };
    return {
      __proto__: null,
      globalThis: g,
      window: undefined, document: undefined, module: undefined, exports: undefined,
      undefined: undefined, NaN, Infinity,
      Buffer: { from: (a, enc) => (enc === "base64" ? base64ToBytes(a) : from(a)) },
      atob: atobPure,
      Uint8Array: Object.assign(function (x) { return new Uint8Array(x); }, { from }),
      Uint32Array: function (x) { return new Uint32Array(x); },
      String: Object.assign((x) => String(x), { fromCharCode: (...a) => String.fromCharCode(...a) }),
      Math: MathObj,
      Object: ObjectFn,
      Array: ArrayFn,
      Reflect: ReflectObj,
      WeakMap: function () { return new TrackedWeakMap(); },
      performance: { now: () => 0 },
      Date: { now: () => 0 },
      Error: err("Error"), ReferenceError: err("ReferenceError"), TypeError: err("TypeError"),
      RangeError: err("RangeError"),
      console: { log() {}, warn() {}, error() {} },
    };
  }

  // ------------------------------------------------------------- object model
  get(o, k) {
    if (o === this.regs) {
      if (k >= this.base) return sym("reg", { i: k - this.base });
      return this.hooks.getHeader(k);
    }
    if (o instanceof Sym) return this.hooks ? this.hooks.getProp(o, k) : sym("member", { obj: o, key: k });
    if (o === this.code) return this.hooks ? this.hooks.getCode(k) : o[k];
    if (typeof k === "string") {
      if (BLOCKED.has(k)) return undefined;
      if (o === this.globalObject && this.hooks) return sym("glob", { name: k });
    } else if (k instanceof Sym) {
      return sym("member", { obj: o, key: k });
    }
    if (o === this.hooks?.parentUps) return this.hooks.parentUp(k);
    if (o === null || o === undefined) throw new GuestThrow({ name: "TypeError", message: "read of " + o });
    return o[k];
  }

  set(o, k, v) {
    if (o === this.regs) {
      if (this.hooks && (k >= this.base || k === 0)) this.hooks.setReg(k, v);
      else { this.hooks?.setHeader(k, v); o[k] = v; }
      return v;
    }
    if (o instanceof Sym) { this.hooks?.setProp(o, k, v); return v; }
    if (o === this.code && this.hooks && this.hooks.setCode(k) === false) return v;
    if (o === this.globalObject) {
      if (this.hooks) { this.hooks.setGlobal(k, v); return v; }
    }
    if (k instanceof Sym) {
      // object literal built under a symbolic key (BUILD_OBJECT)
      (o[ENTRIES] || (o[ENTRIES] = [])).push([k, v]);
      return v;
    }
    if (BLOCKED.has(k)) return v;
    o[k] = v;
    return v;
  }

  construct(f, args) {
    if (typeof f !== "function") throw new GuestThrow({ name: "TypeError", message: "not a constructor" });
    if (f.guest) {
      const obj = Object.create(f.prototype || Object.prototype);
      const r = f.apply(obj, args);
      return r !== null && (typeof r === "object" || typeof r === "function") ? r : obj;
    }
    return f(...args); // whitelisted builtin factories behave like constructors
  }

  truthy(v) {
    if (v instanceof Sym) {
      if (v.k === "hdr") return false;
      return this.decide ? this.decide(v) : false;
    }
    return !!v;
  }

  // ---------------------------------------------------------------- compiler
  /** compile a whole program; returns a thunk that runs it */
  program(ast) {
    const scope = { names: new Map(), parent: null };
    declare(ast.program.body, scope);
    const body = this.block(ast.program.body, scope);
    return () => {
      const env = { v: new Array(scope.names.size), p: null };
      const r = body(env);
      return r instanceof Ret ? r.v : undefined;
    };
  }

  lookup(name, scope) {
    let depth = 0;
    for (let s = scope; s; s = s.parent, depth++) {
      const i = s.names.get(name);
      if (i !== undefined) return { depth, i };
    }
    return null;
  }

  variable(name, scope) {
    const r = this.lookup(name, scope);
    if (!r) {
      const b = this.builtins;
      return { get: () => b[name], set: (env, v) => v };
    }
    const { depth, i } = r;
    if (depth === 0) return { get: (e) => e.v[i], set: (e, v) => (e.v[i] = v) };
    if (depth === 1) return { get: (e) => e.p.v[i], set: (e, v) => (e.p.v[i] = v) };
    const up = (e) => { for (let d = 0; d < depth; d++) e = e.p; return e; };
    return { get: (e) => up(e).v[i], set: (e, v) => (up(e).v[i] = v) };
  }

  fn(node, scope) {
    const I = this;
    const inner = { names: new Map(), parent: scope };
    const params = node.params.map((p) => {
      const id = p.type === "RestElement" ? p.argument : p.type === "AssignmentPattern" ? p.left : p;
      return { rest: p.type === "RestElement", id, def: p.type === "AssignmentPattern" ? p.right : null };
    });
    for (const p of params) inner.names.set(p.id.name, inner.names.size);
    if (node.id && node.type === "FunctionExpression" && !inner.names.has(node.id.name)) inner.names.set(node.id.name, inner.names.size);
    const arrow = node.type === "ArrowFunctionExpression";
    if (!arrow) {
      if (!inner.names.has("arguments")) inner.names.set("arguments", inner.names.size);
      inner.names.set("%this", inner.names.size);
    }
    const isBlock = node.body.type === "BlockStatement";
    if (isBlock) declare(node.body.body, inner);
    const defs = params.map((p) => (p.def ? this.expr(p.def, inner) : null));
    const body = isBlock ? this.block(node.body.body, inner) : this.expr(node.body, inner);
    const argSlot = inner.names.get("arguments");
    const thisSlot = inner.names.get("%this");
    const selfSlot = node.id && node.type === "FunctionExpression" ? inner.names.get(node.id.name) : undefined;
    return (env) => {
      const f = function (...args) {
        I.tick();
        const e = { v: new Array(inner.names.size), p: env };
        for (let i = 0; i < params.length; i++) {
          e.v[i] = params[i].rest ? args.slice(i) : args[i];
          if (defs[i] && e.v[i] === undefined) e.v[i] = defs[i](e);
        }
        if (!arrow) { e.v[argSlot] = args; e.v[thisSlot] = this; }
        if (selfSlot !== undefined) e.v[selfSlot] = f;
        if (!isBlock) return body(e);
        const r = body(e);
        return r instanceof Ret ? r.v : undefined;
      };
      f.guest = true;
      return f;
    };
  }

  block(stmts, scope) {
    const hoisted = [];
    for (const s of stmts) {
      if (s.type === "FunctionDeclaration") {
        hoisted.push([this.variable(s.id.name, scope), this.fn(s, scope)]);
      }
    }
    const list = stmts.filter((s) => s.type !== "FunctionDeclaration").map((s) => this.stmt(s, scope));
    const n = list.length;
    return (env) => {
      for (const [v, make] of hoisted) v.set(env, make(env));
      for (let i = 0; i < n; i++) {
        const r = list[i](env);
        if (r !== undefined) return r;
      }
      return undefined;
    };
  }

  stmt(node, scope) {
    const I = this;
    switch (node.type) {
      case "EmptyStatement": return () => undefined;
      case "DebuggerStatement": return () => { I.hooks?.debugger(); };
      case "ExpressionStatement": {
        const e = this.expr(node.expression, scope);
        return (env) => { e(env); };
      }
      case "VariableDeclaration": {
        const ds = node.declarations.filter((d) => d.init).map((d) => [this.variable(d.id.name, scope), this.expr(d.init, scope)]);
        return (env) => { for (const [v, i] of ds) v.set(env, i(env)); };
      }
      case "FunctionDeclaration": return () => undefined;
      case "BlockStatement": return this.block(node.body, scope);
      case "ReturnStatement": {
        const e = node.argument ? this.expr(node.argument, scope) : null;
        return (env) => new Ret(e ? e(env) : undefined);
      }
      case "ThrowStatement": {
        const e = this.expr(node.argument, scope);
        return (env) => { throw new GuestThrow(e(env)); };
      }
      case "BreakStatement": {
        const j = node.label ? new Jump(1, node.label.name) : BREAK;
        return () => j;
      }
      case "ContinueStatement": {
        const j = node.label ? new Jump(2, node.label.name) : CONTINUE;
        return () => j;
      }
      case "IfStatement": {
        const t = this.expr(node.test, scope);
        const c = this.stmt(node.consequent, scope);
        const a = node.alternate ? this.stmt(node.alternate, scope) : null;
        return (env) => (I.truthy(t(env)) ? c(env) : a ? a(env) : undefined);
      }
      case "LabeledStatement": {
        const label = node.label.name;
        const body = this.stmt(node.body, scope);
        return (env) => {
          const r = body(env);
          return r instanceof Jump && r.label === label ? undefined : r;
        };
      }
      case "WhileStatement": return this.loop(node, scope, null, node.test, null, node.body);
      case "ForStatement": return this.loop(node, scope, node.init, node.test, node.update, node.body);
      case "DoWhileStatement": {
        const t = this.expr(node.test, scope);
        const b = this.stmt(node.body, scope);
        return (env) => {
          for (;;) {
            I.tick();
            const r = b(env);
            if (r === BREAK) break;
            if (r !== undefined && r !== CONTINUE) return r;
            const c = t(env);
            if (c instanceof Sym) { I.symLoop = true; break; }
            if (!c) break;
          }
        };
      }
      case "ForInStatement": {
        const name = node.left.type === "VariableDeclaration" ? node.left.declarations[0].id.name : node.left.name;
        const v = this.variable(name, scope);
        const obj = this.expr(node.right, scope);
        const b = this.stmt(node.body, scope);
        return (env) => {
          const o = obj(env);
          if (o instanceof Sym) { I.symLoop = true; return; }
          for (const k in o) {
            I.tick();
            v.set(env, k);
            const r = b(env);
            if (r === BREAK) break;
            if (r !== undefined && r !== CONTINUE) return r;
          }
        };
      }
      case "SwitchStatement": {
        const d = this.expr(node.discriminant, scope);
        const cases = node.cases.map((c) => ({
          test: c.test ? this.expr(c.test, scope) : null,
          body: this.block(c.consequent, scope),
        }));
        // numeric/string literal dispatch gets a table so large switches are O(1)
        let table = null;
        if (node.cases.length > 8 && node.cases.every((c) => !c.test || c.test.type === "NumericLiteral")) {
          table = new Map();
          node.cases.forEach((c, i) => { if (c.test && !table.has(c.test.value)) table.set(c.test.value, i); });
        }
        const def = node.cases.findIndex((c) => !c.test);
        return (env) => {
          const v = d(env);
          let i = -1;
          if (table) i = table.has(v) ? table.get(v) : -1;
          else {
            for (let j = 0; j < cases.length; j++) {
              if (cases[j].test && cases[j].test(env) === v) { i = j; break; }
            }
          }
          if (i < 0) i = def;
          if (i < 0) return;
          for (; i < cases.length; i++) {
            const r = cases[i].body(env);
            if (r === BREAK) return;
            if (r !== undefined) return r;
          }
        };
      }
      case "TryStatement": {
        const b = this.block(node.block.body, scope);
        const h = node.handler ? this.block(node.handler.body.body, scope) : null;
        const p = node.handler?.param ? this.variable(node.handler.param.name, scope) : null;
        const f = node.finalizer ? this.block(node.finalizer.body, scope) : null;
        return (env) => {
          // While lifting, guest exceptions are effects to observe, not to handle.
          if (I.hooks) return b(env);
          try {
            return b(env);
          } catch (e) {
            if (!(e instanceof GuestThrow) || !h) throw e;
            if (p) p.set(env, e.value);
            return h(env);
          } finally {
            if (f) f(env);
          }
        };
      }
      default: throw new Error("unsupported runtime statement: " + node.type);
    }
  }

  loop(node, scope, init, test, update, body) {
    const I = this;
    const i = init
      ? init.type === "VariableDeclaration" ? this.stmt(init, scope) : this.expr(init, scope)
      : null;
    const t = test ? this.expr(test, scope) : null;
    const u = update ? this.expr(update, scope) : null;
    const b = this.stmt(body, scope);
    return (env) => {
      if (i) i(env);
      if (node === I.haltLoop) throw new Halt({ env, body: b, test: t });
      for (;;) {
        I.tick();
        if (t) {
          const c = t(env);
          if (c instanceof Sym) { if (c.k !== "hdr") I.symLoop = true; break; }
          if (!c) break;
        }
        const r = b(env);
        if (r === BREAK) break;
        if (r !== undefined && r !== CONTINUE) return r;
        if (u) u(env);
      }
    };
  }

  expr(node, scope) {
    const I = this;
    switch (node.type) {
      case "NumericLiteral": case "StringLiteral": case "BooleanLiteral": {
        const v = node.value;
        return () => v;
      }
      case "NullLiteral": return () => null;
      case "TemplateLiteral": {
        const parts = node.expressions.map((e) => this.expr(e, scope));
        return (env) => node.quasis.reduce((s, q, i) => s + q.value.cooked + (i < parts.length ? String(parts[i](env)) : ""), "");
      }
      case "RegExpLiteral": return () => ({});
      case "Identifier": {
        const v = this.variable(node.name, scope);
        return v.get;
      }
      case "ThisExpression": {
        const v = this.variable("%this", scope);
        return v.get;
      }
      case "ParenthesizedExpression": return this.expr(node.expression, scope);
      case "FunctionExpression": case "ArrowFunctionExpression": return this.fn(node, scope);
      case "SequenceExpression": {
        const es = node.expressions.map((e) => this.expr(e, scope));
        return (env) => { let r; for (const e of es) r = e(env); return r; };
      }
      case "ArrayExpression": {
        const es = node.elements.map((e) => (e ? this.expr(e, scope) : null));
        return (env) => es.map((e) => (e ? e(env) : undefined));
      }
      case "ObjectExpression": {
        const props = node.properties.map((p) => ({
          key: p.computed ? this.expr(p.key, scope) : null,
          name: p.computed ? null : p.key.type === "Identifier" ? p.key.name : String(p.key.value),
          value: p.type === "ObjectMethod" ? this.fn({ ...p, type: "FunctionExpression", id: null }, scope) : this.expr(p.value, scope),
        }));
        return (env) => {
          const o = {};
          for (const p of props) I.set(o, p.key ? p.key(env) : p.name, p.value(env));
          return o;
        };
      }
      case "ConditionalExpression": {
        const t = this.expr(node.test, scope), c = this.expr(node.consequent, scope), a = this.expr(node.alternate, scope);
        return (env) => (I.truthy(t(env)) ? c(env) : a(env));
      }
      case "LogicalExpression": {
        const l = this.expr(node.left, scope), r = this.expr(node.right, scope);
        const op = node.operator;
        const eager = op === "&&" && !hasEffects(node.right);
        return (env) => {
          const a = l(env);
          if (op === "??") return a === null || a === undefined || a?.k === "hdr" ? r(env) : a;
          if (a instanceof Sym && a.k !== "hdr") {
            // `callee && map.get(callee)`: if the right side is concretely
            // falsy the whole thing is falsy whichever way the left goes.
            if (eager) {
              const b = r(env);
              if (!(b instanceof Sym) && !b) return b;
              return I.truthy(a) ? b : false;
            }
            if (op === "||") return I.truthy(a) ? a : r(env);
            return I.truthy(a) ? r(env) : a;
          }
          const t = I.truthy(a);
          return op === "&&" ? (t ? r(env) : a) : t ? a : r(env);
        };
      }
      case "BinaryExpression": {
        const l = this.expr(node.left, scope), r = this.expr(node.right, scope);
        const op = node.operator;
        const f = BINARY[op];
        if (!f) throw new Error("unsupported operator " + op);
        return (env) => {
          const a = l(env), b = r(env);
          if (a instanceof Sym || b instanceof Sym) {
            if (op === "in" && b === I.globalObject) return true;
            // an unwritten frame-header slot compares like `undefined`
            if ((a?.k === "hdr" || b?.k === "hdr") && /^[!=]==?$/.test(op)) {
              return f(a?.k === "hdr" ? undefined : a, b?.k === "hdr" ? undefined : b);
            }
            return sym("bin", { op, a, b });
          }
          if (op === "in" && b === I.globalObject) return true;
          return f(a, b);
        };
      }
      case "UnaryExpression": {
        const op = node.operator;
        if (op === "delete") {
          if (node.argument.type !== "MemberExpression") return () => true;
          const o = this.expr(node.argument.object, scope), k = this.key(node.argument, scope);
          return (env) => {
            const obj = o(env), key = k(env);
            if (obj instanceof Sym) return sym("delete", { obj, key });
            return delete obj[key];
          };
        }
        const a = this.expr(node.argument, scope);
        const f = UNARY[op];
        return (env) => {
          const v = a(env);
          return v instanceof Sym ? sym("un", { op, a: v }) : f(v);
        };
      }
      case "UpdateExpression": {
        const ref = this.ref(node.argument, scope);
        const d = node.operator === "++" ? 1 : -1;
        const prefix = node.prefix;
        return (env) => {
          const r = ref(env);
          const old = r.get();
          if (old instanceof Sym) {
            const nv = sym("bin", { op: d > 0 ? "+" : "-", a: old, b: 1 });
            r.set(nv);
            return prefix ? nv : old;
          }
          const n = Number(old) + d;
          r.set(n);
          return prefix ? n : Number(old);
        };
      }
      case "AssignmentExpression": {
        const rhs = this.expr(node.right, scope);
        const op = node.operator === "=" ? null : node.operator.slice(0, -1);
        const f = op ? BINARY[op] : null;
        if (node.left.type === "Identifier") {
          const v = this.variable(node.left.name, scope);
          if (!op) return (env) => v.set(env, rhs(env));
          return (env) => {
            const a = v.get(env), b = rhs(env);
            return v.set(env, a instanceof Sym || b instanceof Sym ? sym("bin", { op, a, b }) : f(a, b));
          };
        }
        const o = this.expr(node.left.object, scope), k = this.key(node.left, scope);
        if (!op) {
          return (env) => {
            const obj = o(env), key = k(env);
            return I.set(obj, key, rhs(env));
          };
        }
        return (env) => {
          const obj = o(env), key = k(env);
          const a = I.get(obj, key), b = rhs(env);
          return I.set(obj, key, a instanceof Sym || b instanceof Sym ? sym("bin", { op, a, b }) : f(a, b));
        };
      }
      case "MemberExpression": {
        const o = this.expr(node.object, scope), k = this.key(node, scope);
        return (env) => I.get(o(env), k(env));
      }
      case "CallExpression": {
        const args = node.arguments.map((a) => this.expr(a.type === "SpreadElement" ? a.argument : a, scope));
        const spread = node.arguments.map((a) => a.type === "SpreadElement");
        const evalArgs = (env) => {
          const out = [];
          for (let i = 0; i < args.length; i++) {
            const v = args[i](env);
            if (spread[i] && Array.isArray(v)) out.push(...v);
            else out.push(v);
          }
          return out;
        };
        if (node.callee.type === "MemberExpression") {
          const o = this.expr(node.callee.object, scope), k = this.key(node.callee, scope);
          return (env) => {
            const obj = o(env), key = k(env);
            if (obj instanceof Sym) return I.hooks.method(obj, key, evalArgs(env));
            const f = I.get(obj, key);
            const a = evalArgs(env);
            return I.call(f, obj, a);
          };
        }
        const c = this.expr(node.callee, scope);
        return (env) => {
          const f = c(env);
          return I.call(f, undefined, evalArgs(env));
        };
      }
      case "NewExpression": {
        const c = this.expr(node.callee, scope);
        const args = node.arguments.map((a) => this.expr(a, scope));
        return (env) => I.construct(c(env), args.map((a) => a(env)));
      }
      default: throw new Error("unsupported runtime expression: " + node.type);
    }
  }

  call(f, thisv, args) {
    if (f instanceof Sym) return this.hooks.method(f, null, args);
    if (typeof f !== "function") throw new GuestThrow({ name: "TypeError", message: "not a function" });
    return f.apply(thisv, args);
  }

  key(member, scope) {
    if (!member.computed) {
      const name = member.property.name;
      return () => name;
    }
    return this.expr(member.property, scope);
  }

  ref(node, scope) {
    const I = this;
    if (node.type === "Identifier") {
      const v = this.variable(node.name, scope);
      return (env) => ({ get: () => v.get(env), set: (x) => v.set(env, x) });
    }
    const o = this.expr(node.object, scope), k = this.key(node, scope);
    return (env) => {
      const obj = o(env), key = k(env);
      return { get: () => I.get(obj, key), set: (x) => I.set(obj, key, x) };
    };
  }
}

/** marks object literals that received entries under symbolic keys */
export const ENTRIES = Symbol("entries");

export const BINARY = {
  __proto__: null,
  "+": (a, b) => a + b, "-": (a, b) => a - b, "*": (a, b) => a * b, "/": (a, b) => a / b,
  "%": (a, b) => a % b, "**": (a, b) => a ** b, "&": (a, b) => a & b, "|": (a, b) => a | b,
  "^": (a, b) => a ^ b, "<<": (a, b) => a << b, ">>": (a, b) => a >> b, ">>>": (a, b) => a >>> b,
  "<": (a, b) => a < b, ">": (a, b) => a > b, "<=": (a, b) => a <= b, ">=": (a, b) => a >= b,
  "===": (a, b) => a === b, "!==": (a, b) => a !== b, "==": (a, b) => a == b, "!=": (a, b) => a != b,
  in: (a, b) => a in b,
  instanceof: (a, b) => (typeof b === "function" ? a instanceof b : false),
};
export const UNARY = {
  __proto__: null,
  "-": (a) => -a, "+": (a) => +a, "!": (a) => !a, "~": (a) => ~a,
  typeof: (a) => typeof a, void: () => undefined,
};

/** collect function-scoped names (vars, functions, catch params) */
function declare(stmts, scope) {
  const add = (n) => { if (!scope.names.has(n)) scope.names.set(n, scope.names.size); };
  const visit = (s) => {
    if (!s) return;
    switch (s.type) {
      case "VariableDeclaration": for (const d of s.declarations) add(d.id.name); break;
      case "FunctionDeclaration": add(s.id.name); break;
      case "BlockStatement": s.body.forEach(visit); break;
      case "IfStatement": visit(s.consequent); visit(s.alternate); break;
      case "ForStatement": visit(s.init); visit(s.body); break;
      case "ForInStatement": visit(s.left); visit(s.body); break;
      case "WhileStatement": case "DoWhileStatement": case "LabeledStatement": visit(s.body); break;
      case "SwitchStatement": for (const c of s.cases) c.consequent.forEach(visit); break;
      case "TryStatement":
        visit(s.block); visit(s.finalizer);
        if (s.handler) { if (s.handler.param) add(s.handler.param.name); visit(s.handler.body); }
        break;
    }
  };
  stmts.forEach(visit);
}

/** could evaluating this change state? (lookups like `map.get` cannot) */
function hasEffects(node) {
  const stack = [node];
  while (stack.length) {
    const n = stack.pop();
    if (n.type === "AssignmentExpression" || n.type === "UpdateExpression" || n.type === "NewExpression") return true;
    if (n.type === "CallExpression" && !/^(get|has)$/.test(n.callee.property?.name ?? "")) return true;
    for (const k in n) {
      const v = n[k];
      if (Array.isArray(v)) { for (const x of v) if (x?.type) stack.push(x); }
      else if (v && typeof v.type === "string") stack.push(v);
    }
  }
  return false;
}
