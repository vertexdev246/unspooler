/**
 * Runs one opcode handler on a symbolic machine state. The stack, scope chain,
 * frames and handler list are real arrays whose contents are unknown program
 * values (`Sym`); whatever the handler does to program values is recorded as
 * effects. A branch on an unknown value forks the run.
 */
import { Sym, sym } from "../vm/sym.mjs";
import { BINARY, UNARY } from "../vm/interp.mjs";
import { VmError } from "./find.mjs";
import * as t from "@babel/types";

/** one object of the VM's scope chain */
export class Scope {
  constructor(id, fn, block = false) {
    this.id = id;
    this.fn = fn;
    this.block = block;
    this.declared = new Map(); // name -> Var, filled in while lifting
  }
}
/** `s[i]` with the index found by searching the chain for a name */
const FOUND = Symbol("found scope");
const SEARCH = Symbol("search index");
/** writes, in order, to an object a handler builds under unknown keys */
const ENTRIES = Symbol("entries");

export class Fork {
  constructor(cond) { this.cond = cond; }
}
class Return { constructor(v) { this.v = v; } }
const BREAK = Symbol("break"), CONTINUE = Symbol("continue");
class Env {
  constructor(parent) { this.parent = parent; this.vars = new Map(); }
  find(n) { for (let e = this; e; e = e.parent) if (e.vars.has(n)) return e; return null; }
}

const ARRAY_METHODS = new Set(["push", "pop", "shift", "unshift", "slice", "splice", "concat", "reverse", "map", "forEach", "indexOf", "includes", "at", "fill"]);
const BLOCKED = new Set(["constructor", "__proto__", "__defineGetter__", "__defineSetter__", "__lookupGetter__", "__lookupSetter__"]);
const isPlain = (v) => v !== null && typeof v === "object" && !(v instanceof Sym) && !(v instanceof Scope);
export const isRecord = (v) => isPlain(v) && v.isRecord === true;

export class Evaluator {
  /** `data` answers questions about the runtime's own constants (sandboxed) */
  constructor(vm, data) {
    this.vm = vm;
    this.data = data;
    this.budget = 5e6;
    this.cases = new Map();
    this.fallback = -1;
    vm.loop.cases.forEach((c, i) => {
      if (!c.test) { this.fallback = i; return; }
      const v = c.test.type === "NumericLiteral" || c.test.type === "StringLiteral" ? c.test.value : data.evaluate(c.test);
      if (!this.cases.has(v)) this.cases.set(v, i);
    });
  }

  /**
   * @param m {values, scopes, frames, tries, pc}: mutated in place
   * @param choices outcomes of the unknown conditions met so far
   * @param temp allocates a register for an intermediate result
   */
  run(m, choices, temp, how) {
    this.m = m;
    this.choices = choices;
    this.taken = 0;
    this.effects = [];
    this.temp = temp;
    this.fresh = [];
    const env = new Env(null);
    if (how.exception) {
      if (this.vm.loop.param) env.vars.set(this.vm.loop.param.name, how.exception);
      this.block(this.vm.loop.handler, env);
    } else {
      const ins = this.data.instruction(m.pc);
      let i = this.cases.has(ins.op) ? this.cases.get(ins.op) : -1;
      if (i < 0) throw new VmError(`instruction ${m.pc} has no handler`);
      this.where = m.pc;
      for (const [k, v] of Object.entries(ins.locals)) env.vars.set(k, v);
      m.pc++;
      const inner = new Env(env);
      for (; i < this.vm.loop.cases.length; i++) {
        const r = this.block(this.vm.loop.cases[i].consequent, inner, true);
        if (r === BREAK || r === CONTINUE) break;
        if (r !== undefined) throw new VmError("a handler returns out of the interpreter");
      }
    }
    return this.effects;
  }

  tick() { if (--this.budget < 0) throw new VmError("step limit reached while reading the handlers"); }

  /** an operation whose result (and moment) matters gets a register */
  emit(k, props) {
    const dst = this.temp();
    this.effects.push({ t: "set", dst, val: sym(k, props) });
    return sym("reg", { i: dst });
  }

  /** runtime value -> program expression */
  value(v) {
    if (v instanceof Sym || v === null || typeof v !== "object" && typeof v !== "function" && typeof v !== "symbol") return v;
    if (isRecord(v)) throw new VmError("function record used as a value");
    if (v === this.m.values || v === this.m.scopes || v === this.m.frames || v === this.m.tries) throw new VmError("a handler hands the VM's own state to other code");
    if (Array.isArray(v)) return sym("arr", { elems: Array.from(v, (x) => this.value(x)) });
    if (isPlain(v)) {
      if (v instanceof RegExp) return sym("regex", { source: v.source, flags: v.flags });
      return sym("obj", { entries: (v[ENTRIES] ?? Object.entries(v)).map(([k, x]) => [this.value(k), this.value(x)]) });
    }
    throw new VmError("internal VM value escapes into the program");
  }

  truthy(v) {
    if (!(v instanceof Sym)) return !!v;
    if (v.k === "arr" || v.k === "obj" || v.k === "fn" || v.k === "regex") return true;
    if (this.taken < this.choices.length) return this.choices[this.taken++];
    throw new Fork(v);
  }

  // ------------------------------------------------------------- statements
  block(list, parent, flat = false) {
    const env = flat ? parent : new Env(parent);
    for (const s of list) {
      const r = this.stmt(s, env);
      if (r !== undefined) return r;
    }
  }

  stmt(n, env) {
    this.tick();
    switch (n.type) {
      case "EmptyStatement": return;
      case "ExpressionStatement": this.expr(n.expression, env); return;
      case "BlockStatement": return this.block(n.body, env);
      case "VariableDeclaration":
        for (const d of n.declarations) this.bind(d.id, d.init ? this.expr(d.init, env) : undefined, env, true);
        return;
      case "ReturnStatement": return new Return(n.argument ? this.expr(n.argument, env) : undefined);
      case "BreakStatement": if (n.label) throw new VmError("labelled jump in a handler"); return BREAK;
      case "ContinueStatement": if (n.label) throw new VmError("labelled jump in a handler"); return CONTINUE;
      case "IfStatement":
        if (this.truthy(this.expr(n.test, env))) return this.stmt(n.consequent, env);
        return n.alternate ? this.stmt(n.alternate, env) : undefined;
      case "ThrowStatement": {
        const v = this.expr(n.argument, env);
        if (v?.runtimeError) throw new VmError(`runtime error: ${v.runtimeError}`);
        this.m.thrown = { val: this.value(v) };
        return BREAK;
      }
      case "ForStatement": case "WhileStatement": case "DoWhileStatement": return this.loop(n, new Env(env));
      default: throw new VmError(`unsupported statement in a handler: ${n.type}`);
    }
  }

  loop(n, env) {
    const s = this.search(n, env);
    if (s !== null) return s.r;
    if (n.init) { if (n.init.type === "VariableDeclaration") this.stmt(n.init, env); else this.expr(n.init, env); }
    let first = n.type === "DoWhileStatement";
    for (;;) {
      this.tick();
      if (!first && n.test) {
        const c = this.expr(n.test, env);
        if (c instanceof Sym) throw new VmError("a handler loops over an unknown value");
        if (!c) return;
      }
      first = false;
      const r = this.stmt(n.body, env);
      if (r === BREAK) return;
      if (r !== undefined && r !== CONTINUE) return r;
      if (n.update) this.expr(n.update, env);
    }
  }

  /**
   * `for(i=s.length-1;i>=0;i--) if(name in s[i]) …`: which scope holds the name
   * is settled once all scopes are known, so take the first hit as "that one".
   */
  search(n, env) {
    if (n.type !== "ForStatement" || n.init?.type !== "VariableDeclaration") return null;
    const d = n.init.declarations[0];
    const chain = this.vm.state.scopes;
    let probes = false;
    const look = (x) => {
      if (!x || typeof x.type !== "string" || probes) return;
      if (x.type === "BinaryExpression" && x.operator === "in" && x.right.type === "MemberExpression" && x.right.object.name === chain && x.right.property.name === d.id.name) probes = true;
      for (const key of t.VISITOR_KEYS[x.type] ?? []) for (const c of [x[key]].flat()) look(c);
    };
    look(n.body);
    if (!probes) return null;
    const inner = new Env(env);
    inner.vars.set(d.id.name, SEARCH);
    const r = this.stmt(n.body, inner);
    return { r: r === BREAK || r === CONTINUE ? undefined : r };
  }

  bind(target, v, env, declare) {
    if (target.type === "Identifier") {
      if (declare) { env.vars.set(target.name, v); return v; }
      return this.assignName(target.name, v, env);
    }
    if (target.type === "ArrayPattern" && Array.isArray(v)) {
      target.elements.forEach((e, i) => e && this.bind(e, v[i], env, declare));
      return v;
    }
    if (target.type === "MemberExpression") return this.write(this.expr(target.object, env), this.key(target, env), v);
    throw new VmError("unsupported destructuring in a handler");
  }

  field(name) {
    const s = this.vm.state;
    return name === s.values ? "values" : name === s.scopes ? "scopes" : name === s.frames ? "frames" : name === s.tries ? "tries" : name === s.pc ? "pc" : null;
  }

  assignName(name, v, env) {
    const e = env.find(name);
    if (e) { e.vars.set(name, v); return v; }
    const f = this.field(name);
    if (!f) throw new VmError(`a handler changes runtime variable ${name}`);
    if (f === "pc" ? typeof v !== "number" : !Array.isArray(v)) throw new VmError(f === "pc" ? "computed jump target" : `unknown ${f}`);
    this.m[f] = v;
    return v;
  }

  // ------------------------------------------------------------ expressions
  key(n, env) { return n.computed ? this.expr(n.property, env) : n.property.name; }

  read(o, k) {
    if (o instanceof Scope || o === FOUND) {
      if (typeof k !== "string") throw new VmError("computed variable name");
      return this.emit("name", { name: k, chain: this.m.scopes.slice(), scope: o === FOUND ? null : o });
    }
    if (o === this.m.scopes && k === SEARCH) return FOUND;
    if (o instanceof Sym || k instanceof Sym) return this.emit("member", { obj: this.value(o), key: this.value(k) });
    if (o === null || o === undefined) throw new VmError("a handler reads a property of nothing");
    if (BLOCKED.has(k)) throw new VmError(`a handler reads .${k}`);
    if (typeof o === "string" || Array.isArray(o)) {
      return k === "length" || /^\d+$/.test(String(k)) ? o[k] : undefined;
    }
    if (o[ENTRIES]) throw new VmError("a handler reads back an object it is building");
    return Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined;
  }

  write(o, k, v) {
    if (o instanceof Scope || o === FOUND) {
      if (typeof k !== "string") throw new VmError("computed variable name");
      if (o instanceof Scope) o.names.add(k);
      this.effects.push({ t: "setName", name: k, chain: this.m.scopes.slice(), scope: o === FOUND ? null : o, val: this.value(v) });
      return v;
    }
    if (o instanceof Sym) {
      this.effects.push({ t: "setProp", obj: o, key: this.value(k), val: this.value(v) });
      return v;
    }
    if (!isPlain(o) || BLOCKED.has(k)) throw new VmError("unsupported write in a handler");
    if (v === o) throw new VmError("a handler builds a cyclic object");
    if ((k instanceof Sym || o[ENTRIES]) && !Array.isArray(o)) {
      if (!o[ENTRIES]) Object.defineProperty(o, ENTRIES, { value: Object.entries(o) });
      o[ENTRIES].push([k, v]);
      return v;
    }
    if (k instanceof Sym) throw new VmError("write under an unknown index");
    if (Array.isArray(o) && k === "length" && v > o.length) throw new VmError("stack grows by itself");
    o[k] = v;
    return v;
  }

  binary(op, a, b) {
    if (op === "in" && (b instanceof Scope || b === FOUND)) {
      if (b === FOUND) return true;
      return b.names.has(a);
    }
    if (a instanceof Sym || b instanceof Sym) {
      // values the VM made itself are never null or undefined
      if (/^[!=]=/.test(op)) {
        const [x, y] = a instanceof Sym ? [a, b] : [b, a];
        if (["arr", "obj", "fn", "regex"].includes(x.k) && (y === null || y === undefined)) return op[0] === "!";
      }
      return this.emit("bin", { op, a: this.value(a), b: this.value(b) });
    }
    if (op === "instanceof") return b?.name === "RegExp" ? a instanceof RegExp : false;
    if (typeof a === "symbol" || typeof b === "symbol") throw new VmError("arithmetic on a scope");
    return BINARY[op](a, b);
  }

  expr(n, env) {
    this.tick();
    switch (n.type) {
      case "NumericLiteral": case "StringLiteral": case "BooleanLiteral": return n.value;
      case "NullLiteral": return null;
      case "TemplateLiteral": {
        let out = n.quasis[0].value.cooked;
        n.expressions.forEach((e, i) => {
          out = this.binary("+", out, this.expr(e, env));
          if (n.quasis[i + 1].value.cooked) out = this.binary("+", out, n.quasis[i + 1].value.cooked);
        });
        return out;
      }
      case "ParenthesizedExpression": return this.expr(n.expression, env);
      case "Identifier": {
        const e = env.find(n.name);
        if (e) return e.vars.get(n.name);
        const f = this.field(n.name);
        if (f) return this.m[f];
        if (n.name === "undefined") return undefined;
        const h = this.vm.helpers.get(n.name);
        if (h) return { helper: n.name };
        if (this.data.isConstant(n.name)) return this.data.evaluate(n);
        return sym("glob", { name: n.name });
      }
      case "ArrayExpression": {
        const out = [];
        for (const e of n.elements) {
          if (e?.type === "SpreadElement") {
            const v = this.expr(e.argument, env);
            if (Array.isArray(v)) out.push(...v);
            else if (n.elements.length === 1 && v instanceof Sym) return this.emit("arr", { elems: [sym("spread", { a: v })] });
            else out.push(sym("spread", { a: this.value(v) }));
          } else out.push(e ? this.expr(e, env) : undefined);
        }
        return out;
      }
      case "ObjectExpression": {
        // {__proto__: null} is how the runtime makes a scope
        const bare = n.properties.some((p) => p.type === "ObjectProperty" && !p.computed && (p.key.name ?? p.key.value) === "__proto__" && p.value.type === "NullLiteral");
        const o = {};
        for (const p of n.properties) {
          if (p.type !== "ObjectProperty") throw new VmError("unsupported object in a handler");
          const k = p.computed ? this.expr(p.key, env) : p.key.name ?? String(p.key.value);
          if (k === "__proto__") continue;
          if (typeof k === "symbol" || k instanceof Sym || BLOCKED.has(k)) throw new VmError("unsupported object key in a handler");
          o[k] = this.expr(p.value, env);
        }
        if (!bare) return o;
        const scope = this.newScope(this.fresh.length);
        this.fresh.push(scope);
        for (const [k, v] of Object.entries(o)) this.initScope(scope, k, v);
        return scope;
      }
      case "ArrowFunctionExpression": case "FunctionExpression":
        return { guest: (args) => this.invoke(n, args, env) };
      case "SequenceExpression": { let r; for (const e of n.expressions) r = this.expr(e, env); return r; }
      case "ConditionalExpression": return this.expr(this.truthy(this.expr(n.test, env)) ? n.consequent : n.alternate, env);
      case "LogicalExpression": {
        const a = this.expr(n.left, env);
        if (n.operator === "??") {
          if (!(a instanceof Sym)) return a ?? this.expr(n.right, env);
          return this.truthy(this.emit("bin", { op: "==", a, b: null })) ? this.expr(n.right, env) : a;
        }
        return this.truthy(a) === (n.operator === "&&") ? this.expr(n.right, env) : a;
      }
      case "BinaryExpression": return this.binary(n.operator, this.expr(n.left, env), this.expr(n.right, env));
      case "UnaryExpression": {
        if (n.operator === "delete") {
          const o = this.expr(n.argument.object, env), k = this.key(n.argument, env);
          if (o instanceof Sym) return this.emit("delete", { obj: o, key: this.value(k) });
          throw new VmError("a handler deletes runtime data");
        }
        const a = this.expr(n.argument, env);
        if (a instanceof Sym) {
          if (n.operator === "!" || n.operator === "typeof" || n.operator === "void") return sym("un", { op: n.operator, a });
          return this.emit("un", { op: n.operator, a });
        }
        if (n.operator === "typeof" && a?.helper) return "function";
        return UNARY[n.operator](a);
      }
      case "AwaitExpression": {
        const v = this.expr(n.argument, env);
        this.awaits = true;
        return this.emit("await", { a: this.value(v) });
      }
      case "UpdateExpression": case "AssignmentExpression": return this.assign(n, env);
      case "MemberExpression": case "OptionalMemberExpression": {
        const o = this.expr(n.object, env);
        if (n.optional && (o === null || o === undefined)) return undefined;
        return this.read(o, this.key(n, env));
      }
      case "NewExpression": {
        const c = this.expr(n.callee, env), args = this.args(n.arguments, env);
        if (c instanceof Sym && c.k === "glob" && /Error$/.test(c.name) && !args.some((a) => a instanceof Sym)) return { runtimeError: String(args[0]) };
        return this.emit("new", this.shape(c, args));
      }
      case "CallExpression": return this.callNode(n, env);
      default: throw new VmError(`unsupported expression in a handler: ${n.type}`);
    }
  }

  assign(n, env) {
    const update = n.type === "UpdateExpression";
    const target = update ? n.argument : n.left;
    const op = update ? n.operator[0] : n.operator.slice(0, -1);
    if (op === "&&" || op === "||" || op === "??") throw new VmError("unsupported assignment in a handler");
    if (!update && !op && target.type === "ArrayPattern") return this.bind(target, this.expr(n.right, env), env, false);
    let get, set;
    if (target.type === "Identifier") {
      get = () => this.expr(target, env);
      set = (v) => this.assignName(target.name, v, env);
    } else {
      const o = this.expr(target.object, env), k = this.key(target, env);
      get = () => this.read(o, k);
      set = (v) => this.write(o, k, v);
    }
    if (!update && !op) return set(this.expr(n.right, env));
    const old = get();
    if (update && old instanceof Sym) {
      const num = this.emit("un", { op: "+", a: old });
      const next = set(this.binary(op, num, 1));
      return n.prefix ? next : num;
    }
    const next = this.binary(op, old, update ? 1 : this.expr(n.right, env));
    set(next);
    return update && !n.prefix ? old : next;
  }

  args(list, env) {
    const out = [];
    for (const a of list) {
      if (a.type !== "SpreadElement") { out.push(this.expr(a, env)); continue; }
      const v = this.expr(a.argument, env);
      if (Array.isArray(v)) out.push(...v);
      else out.push(sym("spread", { a: this.value(v) }));
    }
    return out;
  }

  invoke(fn, args, parent) {
    const env = new Env(parent);
    fn.params.forEach((p, i) => {
      if (p.type === "RestElement") this.bind(p.argument, args.slice(i), env, true);
      else if (p.type === "AssignmentPattern") this.bind(p.left, args[i] === undefined ? this.expr(p.right, env) : args[i], env, true);
      else this.bind(p, args[i], env, true);
    });
    if (fn.body.type !== "BlockStatement") return this.expr(fn.body, env);
    const r = this.block(fn.body.body, env);
    return r instanceof Return ? r.v : undefined;
  }

  /** argument list, which may itself be an unknown array */
  shape(fn, args) {
    const f = this.value(fn);
    if (args instanceof Sym) return { fn: f, spread: args };
    return { fn: f, args: args.map((a) => this.value(a)) };
  }

  programCall(fn, args, self) {
    if (args instanceof Sym && args.k === "arr") args = args.elems;
    this.m.values.push(this.emit("call", { ...this.shape(fn, args ?? []), thisv: self === undefined ? null : this.value(self) }));
  }

  callNode(n, env) {
    const c = n.callee;
    if (c.type === "Identifier" && !env.find(c.name)) {
      const h = this.vm.helpers.get(c.name);
      if (h) return this.callHelper(c.name, h, this.args(n.arguments, env), env);
    }
    if (c.type === "MemberExpression") {
      const o = this.expr(c.object, env), k = this.key(c, env);
      const args = this.args(n.arguments, env);
      if (o instanceof Sym) return this.callGlobal(o, k, args);
      if (Array.isArray(o) && ARRAY_METHODS.has(k)) return this.arrayMethod(o, k, args);
      throw new VmError(`unsupported call .${String(k)}() in a handler`);
    }
    const f = this.expr(c, env), args = this.args(n.arguments, env);
    if (f?.helper) return this.callHelper(f.helper, this.vm.helpers.get(f.helper), args, env);
    if (f?.guest) return f.guest(args);
    if (f instanceof Sym) {
      if (f.k === "glob" && /Error$/.test(f.name) && !args.some((a) => a instanceof Sym)) return { runtimeError: String(args[0]) };
      return this.emit("call", { ...this.shape(f, args), thisv: null });
    }
    throw new VmError("a handler calls something unknown");
  }

  callGlobal(o, k, args) {
    if (o.k === "glob" && o.name === "Reflect") {
      if (k === "construct" && args.length === 2) return this.emit("new", this.shape(args[0], args[1] instanceof Sym && args[1].k === "arr" ? args[1].elems : args[1]));
      if (k === "apply") return this.emit("call", { ...this.shape(args[0], args[2]), thisv: args[1] === undefined ? null : this.value(args[1]) });
    }
    if (o.k === "glob" && o.name === "Array" && k === "isArray" && Array.isArray(args[0])) return true;
    return this.emit("mcall", { thisv: o, key: this.value(k), args: args.map((a) => this.value(a)) });
  }

  arrayMethod(o, k, args) {
    if (k === "map" || k === "forEach") {
      const f = args[0];
      const call = f?.helper ? (v) => this.callHelper(f.helper, this.vm.helpers.get(f.helper), [v], null) : f?.guest ? (v, i) => f.guest([v, i, o]) : null;
      if (!call) throw new VmError("unknown callback in a handler");
      const out = o.map((v, i) => call(v, i));
      return k === "map" ? out : undefined;
    }
    if (o === this.m.values && k === "pop" && !o.length) throw new VmError("stack underflow");
    if (o === this.m.values && k === "push") args = args.map((v) => this.value(v));
    return Array.prototype[k].apply(o, args);
  }

  callHelper(name, h, args, env) {
    switch (h.role) {
      case "identity": return args[0];
      case "get": return this.read(this.hold(args[0]), args[1]);
      case "set": return this.write(this.hold(args[0]), args[1], args[2]);
      case "call": this.programCall(args[h.fn], args[h.args], args[h.self]); return undefined;
      case "inline": return this.invoke(h.node, args, null);
      default: {
        // closure creation: a function record joined with the scope chain
        const chain = args.find((a) => Array.isArray(a) && a.length && a.every((x) => x instanceof Scope));
        const record = args.find((a) => isPlain(a) && !Array.isArray(a) && Array.isArray(a[this.vm.call.record.params]));
        if (chain && record) return this.emit("fn", { info: this.data.functionInfo(record), chain });
        if (args.every((a) => !hasSym(a))) return this.data.call(name, args);
        throw new VmError(`runtime helper ${name}() is not understood`);
      }
    }
  }

  /** a literal the handler just built becomes a program value once it is shared */
  hold(v) { return v instanceof Sym ? v : isPlain(v) ? this.value(v) : v; }
}

function hasSym(v, depth = 0) {
  if (v instanceof Sym || v instanceof Scope || typeof v === "symbol") return true;
  if (!isPlain(v) || v instanceof RegExp || depth > 6) return false;
  return !!v[ENTRIES] || Object.values(v).some((x) => hasSym(x, depth + 1));
}
