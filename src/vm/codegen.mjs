/** IR expressions and statements -> Babel AST, with naming and declarations. */
import * as t from "@babel/types";
import { Sym, sym, walk, mapChildren } from "./sym.mjs";
import { Var } from "./opt.mjs";
import { structure, dominators, cleanList, StructureError } from "./structure.mjs";

const IDENT = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const RESERVED = new Set("break case catch class const continue debugger default delete do else enum export extends false finally for function if import in instanceof new null return super switch this throw true try typeof var void while with yield let static implements interface package private protected public await arguments eval".split(" "));

class CaughtOutside extends StructureError {}

export class CodeGen {
  constructor(globals) {
    this.taken = new Set(globals);
    this.counter = { v: 0, p: 0, f: 0, e: 0 };
    this.catches = [];
  }

  fresh(prefix) {
    let name;
    do name = prefix + this.counter[prefix]++;
    while (this.taken.has(name));
    return name;
  }

  name(v) {
    if (v.isArguments) return "arguments";
    if (!v.name && v.hint && !RESERVED.has(v.hint)) {
      let name = v.hint;
      for (let n = 2; this.taken.has(name); n++) name = `${v.hint}_${n}`;
      this.taken.add(name);
      v.name = name;
    }
    if (!v.name) v.name = this.fresh(v.param >= 0 ? "p" : v.holdsFunction ? "f" : "v");
    return v.name;
  }

  target(v) {
    return this.read(v);
  }

  /** every variable mentioned anywhere must be declared by its owner */
  read(v) {
    (v.fn.used ||= new Set()).add(v);
    return t.identifier(this.name(v));
  }

  catchParam() { return t.identifier(this.fresh("e")); }
  pushCatch(p) { this.catches.push(p.name); }
  popCatch() { this.catches.pop(); }

  expr(e) {
    if (!(e instanceof Sym)) {
      if (e === undefined) return t.identifier("undefined");
      return t.valueToNode(e);
    }
    const x = (v) => this.expr(v);
    const args = (e) => (e.spread !== undefined ? this.spread(e.spread) : e.args.map(x));
    switch (e.k) {
      case "var": return this.read(e.v);
      case "glob": return t.identifier(e.name);
      case "this": return t.thisExpression();
      case "exc":
        if (!this.catches.length) throw new CaughtOutside("caught value used outside its handler");
        return t.identifier(this.catches[this.catches.length - 1]);
      case "bin": return t.binaryExpression(e.op, x(e.a), x(e.b));
      case "logic": return t.logicalExpression(e.op, x(e.a), x(e.b));
      case "sel": return t.conditionalExpression(x(e.c), x(e.a), x(e.b));
      case "un": return t.unaryExpression(e.op, x(e.a));
      case "await": return t.awaitExpression(x(e.a));
      case "spread": return t.spreadElement(x(e.a));
      case "assign": return t.assignmentExpression("=", this.target(e.v), x(e.val));
      case "regex": return t.regExpLiteral(e.source, e.flags);
      case "member": return this.member(x(e.obj), e.key);
      case "delete": return t.unaryExpression("delete", this.member(x(e.obj), e.key));
      case "mcall": return t.callExpression(this.member(x(e.thisv), e.key), args(e));
      case "call": {
        const fn = x(e.fn);
        if (e.thisv === null) {
          // keep a property value from being re-bound as a method call
          const callee = t.isMemberExpression(fn) ? t.sequenceExpression([t.numericLiteral(0), fn]) : fn;
          return t.callExpression(callee, args(e));
        }
        const how = e.spread !== undefined ? "apply" : "call";
        const list = e.spread !== undefined ? [x(e.spread)] : e.args.map(x);
        return t.callExpression(t.memberExpression(fn, t.identifier(how)), [x(e.thisv), ...list]);
      }
      case "new": return t.newExpression(x(e.fn), args(e));
      case "arr": return t.arrayExpression(e.elems.map(x));
      case "obj":
        return t.objectExpression(e.entries.map(([k, v]) => {
          if (typeof k === "string") return t.objectProperty(IDENT.test(k) ? t.identifier(k) : t.stringLiteral(k), x(v));
          return t.objectProperty(x(k), x(v), true);
        }));
      case "closure": return this.func(e.fn);
      case "forin": {
        // snapshot of enumerable keys, for loops that could not be restored
        const o = t.identifier("o"), k = t.identifier("k"), p = t.identifier("p");
        const body = t.blockStatement([
          t.variableDeclaration("var", [t.variableDeclarator(k, t.arrayExpression([]))]),
          t.forInStatement(t.variableDeclaration("var", [t.variableDeclarator(p)]), o,
            t.expressionStatement(t.callExpression(t.memberExpression(k, t.identifier("push")), [p]))),
          t.returnStatement(e.list ? k : t.objectExpression([t.objectProperty(t.identifier("k"), k), t.objectProperty(t.identifier("i"), t.numericLiteral(0))])),
        ]);
        return t.callExpression(t.functionExpression(null, [o], body), [x(e.src)]);
      }
      default: throw new StructureError("cannot express " + e.k);
    }
  }

  spread(e) {
    if (e instanceof Sym && e.k === "arr") return e.elems.map((v) => this.expr(v));
    return [t.spreadElement(this.expr(e))];
  }

  member(obj, key) {
    if (typeof key === "string" && IDENT.test(key)) return t.memberExpression(obj, t.identifier(key));
    return t.memberExpression(obj, this.expr(key), true);
  }

  statement(s) {
    const x = (v) => this.expr(v);
    const assign = (l, r) => t.expressionStatement(t.assignmentExpression("=", l, r));
    switch (s.t) {
      case "set": {
        if (s.val?.k === "closure") s.dst.holdsFunction = true;
        const stmt = assign(this.target(s.dst), x(s.val));
        stmt.sets = s.dst;
        return stmt;
      }
      case "expr": return t.expressionStatement(x(s.val));
      case "setGlobal": return assign(t.identifier(s.name), x(s.val));
      case "setProp": return assign(this.member(x(s.obj), s.key), x(s.val));
      case "debugger": return t.debuggerStatement();
      case "defGet": case "defSet": {
        const desc = t.objectExpression([
          t.objectProperty(t.identifier(s.t === "defGet" ? "get" : "set"), x(s.fn)),
          t.objectProperty(t.identifier("configurable"), t.booleanLiteral(true)),
          t.objectProperty(t.identifier("enumerable"), t.booleanLiteral(true)),
        ]);
        return t.expressionStatement(t.callExpression(
          t.memberExpression(t.identifier("Object"), t.identifier("defineProperty")), [x(s.obj), x(s.key), desc]));
      }
      default: throw new StructureError("unknown statement " + s.t);
    }
  }

  /** body of one function, declarations included */
  body(fn) {
    const outer = this.current;
    this.current = { fn };
    fn.used = new Set();
    const params = fn.params.map((v) => t.identifier(this.name(v)));
    if (fn.info.hasRest && params.length) params[params.length - 1] = t.restElement(params[params.length - 1]);
    let body = cleanList(this.structured(fn));
    const last = body[body.length - 1];
    if (last?.type === "ReturnStatement" && (!last.argument || last.argument.name === "undefined")) body.pop();
    body = forInLoops(body);
    body = declare(body, fn, this);
    this.current = outer;
    return { params, body };
  }

  structured(fn) {
    try {
      return structure(fn, this);
    } catch (err) {
      if (!(err instanceof CaughtOutside)) throw err;
      this.current = { fn };
      this.catches = [];
      holdCaught(fn);
      return structure(fn, this);
    }
  }

  func(fn) {
    if (fn.emitting) {
      // a function that calls itself does so by its own name
      if (fn.info.arrow) throw new StructureError("recursive closure definition");
      return t.identifier(fn.ownName ??= this.fresh("f"));
    }
    fn.emitting = true;
    const catches = this.catches;
    this.catches = [];
    let made;
    try {
      made = this.body(fn);
    } finally {
      this.catches = catches;
      fn.emitting = false;
    }
    const { params, body } = made;
    const { arrow, async } = fn.info;
    if (!arrow) return t.functionExpression(fn.ownName ? t.identifier(fn.ownName) : null, params, t.blockStatement(body), false, !!async);
    const only = body.length === 1 && body[0].type === "ReturnStatement" ? body[0].argument : null;
    return t.arrowFunctionExpression(params, only ?? t.blockStatement(body), !!async);
  }
}

/** what a handler leaves for the code after it is kept in a variable */
function holdCaught(fn) {
  const { blocks } = fn.cfg;
  const { idom } = dominators(fn.cfg);
  const held = new Map(); // handler block -> variable
  const handlers = new Set();
  for (const b of blocks.values()) if (b.term.t === "try") handlers.add(b.term.handler);
  for (const id of idom.keys()) {
    if (handlers.has(id)) continue;
    let h = id;
    while (!handlers.has(h)) {
      if (idom.get(h) === h) break;
      h = idom.get(h);
    }
    if (!handlers.has(h)) h = null; // several handlers lead here
    const go = (e) => {
      if (!(e instanceof Sym)) return e;
      if (e.k !== "exc") return mapChildren(e, go);
      if (!held.has(h)) held.set(h, new Var(fn));
      return sym("var", { v: held.get(h) });
    };
    const b = blocks.get(id);
    for (const s of b.stmts) for (const k of ["obj", "key", "val", "fn"]) if (s[k] !== undefined) s[k] = go(s[k]);
    for (const k of ["val", "c"]) if (b.term[k] !== undefined) b.term[k] = go(b.term[k]);
  }
  for (const [h, v] of held) for (const to of h === null ? handlers : [h]) blocks.get(to).stmts.unshift({ t: "set", dst: v, val: sym("exc") });
}

/** `it = forin(o); for (;;) {…forNext…}` back into `for (k in o)` */
function forInLoops(list) {
  const rewrite = (stmts) => {
    for (let i = 0; i < stmts.length; i++) {
      const s = stmts[i];
      for (const child of childLists(s)) rewrite(child);
      const loop = s.type === "LabeledStatement" ? s.body : s;
      if (!loop.forNext || loop.type === "IfStatement") continue;
      const { iter, dst } = loop.forNext;
      // the matching setup is the closest preceding assignment to the iterator
      let j = i - 1;
      while (j >= 0 && stmts[j].sets !== iter.v) j--;
      const setup = stmts[j];
      const call = setup?.expression.right;
      if (!call || call.type !== "CallExpression" || call.callee.type !== "FunctionExpression") continue;
      const src = call.arguments[0];
      const body = loop.body.body;
      // drop the `dst = it.k[it.i++]` step
      const step = body.shift();
      let left = step.expression.left;
      const second = body[0];
      if (second?.sets && second.expression.right.type === "Identifier" && second.expression.right.name === left.name && !dst.captured) {
        left = second.expression.left;
        body.shift();
      }
      const forIn = t.forInStatement(left, src, t.blockStatement(body));
      if (s.type === "LabeledStatement") s.body = forIn;
      else stmts[i] = forIn;
      stmts.splice(j, 1);
      i--;
    }
  };
  rewrite(list);
  return list;
}

function childLists(s) {
  switch (s.type) {
    case "BlockStatement": return [s.body];
    case "IfStatement": return [s.consequent, s.alternate].filter(Boolean).flatMap((n) => (n.type === "BlockStatement" ? [n.body] : childLists(n)));
    case "LabeledStatement": return childLists(s.body);
    case "ForStatement": case "WhileStatement": case "ForInStatement": return childLists(s.body);
    case "TryStatement": return [s.block.body, s.handler.body.body];
    default: return [];
  }
}

/** give every variable owned by `fn` one `var` */
function declare(body, fn, gen) {
  const owned = [...fn.used].filter((v) => v.param < 0 && !v.isArguments);
  if (!owned.length) return body;
  const pending = new Set(owned);
  // top-level assignments become declarations; everything else is hoisted
  for (let i = 0; i < body.length; i++) {
    const s = body[i];
    if (!s.sets || !pending.has(s.sets)) continue;
    const v = s.sets;
    const { left, right } = s.expression;
    pending.delete(v);
    if (right.type === "FunctionExpression" && v.defs === 1) {
      if (right.id) t.traverseFast(right.body, (n) => { if (n.type === "Identifier" && n.name === right.id.name) n.name = left.name; });
      body[i] = t.functionDeclaration(left, right.params, right.body, false, right.async);
    } else body[i] = t.variableDeclaration("var", [t.variableDeclarator(left, right)]);
  }
  if (pending.size) {
    const names = [...pending].map((v) => t.variableDeclarator(t.identifier(gen.name(v))));
    body.unshift(t.variableDeclaration("var", names));
  }
  return body;
}
