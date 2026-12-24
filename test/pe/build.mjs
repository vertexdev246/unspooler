/**
 * A small compiler to stack bytecode and an interpreter for it, written for
 * these tests: opcode numbers and names change with the seed, the interpreter
 * is a table of functions or a `switch`, and a file is compiled as a whole,
 * function by function, or in steps that hand over its top-level variables.
 */
import { createRequire } from "node:module";

const parser = createRequire(import.meta.url)("@babel/parser");

const OPS = ["CONST", "LOAD", "STORE", "DECL", "POP", "BIN", "NOT", "GET", "SET", "CALL", "MCALL", "NEW", "JMP", "JF", "RET", "THROW", "TRY", "END", "CLOSURE", "ARRAY", "OBJECT", "PUSH", "PUT", "ITER", "NEXT", "KEYS", "SCOPE", "LEAVE", "YIELD", "DUP", "THIS", "TYPEOF"];
const BIN = ["+", "-", "*", "/", "%", "<", ">", "<=", ">=", "===", "!==", "^", ">>>"];

function rng(seed) {
  let x = seed * 2654435761 >>> 0 || 1;
  return (n) => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x % n; };
}

class Compiler {
  constructor(codes, constants, units) { this.codes = codes; this.constants = constants; this.units = units; }

  unit(params, body, { steps = null, fnBody = true } = {}) {
    const index = this.units.push(null) - 1;
    const out = [], loops = [];
    const emit = (op, arg = 0) => out.push(op, arg) - 2;
    const here = () => out.length;
    const patch = (at, to = here()) => { out[at + 1] = to; };
    const K = (v) => { let i = this.constants.findIndex((c) => Object.is(c, v)); if (i < 0) i = this.constants.push(v) - 1; return i; };
    let depth = 0;

    const fn = (n) => emit("CLOSURE", this.unit(n.params.map((p) => p.name), n.body.type === "BlockStatement" ? n.body.body : [{ type: "ReturnStatement", argument: n.body }]));
    const store = (target, value) => {
      if (target.type === "Identifier") { value(); emit("STORE", K(target.name)); return; }
      expr(target.object); key(target); value(); emit("SET");
    };
    const key = (m) => (m.computed ? expr(m.property) : emit("CONST", K(m.property.name)));
    const expr = (n) => {
      switch (n.type) {
        case "NumericLiteral": case "StringLiteral": case "BooleanLiteral": emit("CONST", K(n.value)); break;
        case "NullLiteral": emit("CONST", K(null)); break;
        case "Identifier": n.name === "undefined" ? emit("CONST", K(undefined)) : emit("LOAD", K(n.name)); break;
        case "ThisExpression": emit("THIS"); break;
        case "BinaryExpression": expr(n.left); expr(n.right); emit("BIN", BIN.indexOf(n.operator)); break;
        case "UnaryExpression": expr(n.argument); emit(n.operator === "!" ? "NOT" : "TYPEOF"); break;
        case "LogicalExpression": {
          expr(n.left); emit("DUP");
          if (n.operator === "||") emit("NOT");
          const end = emit("JF");
          emit("POP"); expr(n.right); patch(end);
          break;
        }
        case "ConditionalExpression": {
          expr(n.test);
          const no = emit("JF"); expr(n.consequent);
          const end = emit("JMP"); patch(no); expr(n.alternate); patch(end);
          break;
        }
        case "AssignmentExpression":
          store(n.left, () => { if (n.operator !== "=") { expr(n.left); expr(n.right); emit("BIN", BIN.indexOf(n.operator.slice(0, -1))); } else expr(n.right); });
          break;
        case "UpdateExpression": store(n.argument, () => { expr(n.argument); emit("CONST", K(1)); emit("BIN", BIN.indexOf(n.operator[0])); }); break;
        case "MemberExpression": expr(n.object); key(n); emit("GET"); break;
        case "CallExpression":
          if (n.callee.type === "MemberExpression") { expr(n.callee.object); key(n.callee); n.arguments.forEach(expr); emit("MCALL", n.arguments.length); } else { expr(n.callee); n.arguments.forEach(expr); emit("CALL", n.arguments.length); }
          break;
        case "NewExpression": expr(n.callee); n.arguments.forEach(expr); emit("NEW", n.arguments.length); break;
        case "ArrayExpression": emit("ARRAY"); for (const e of n.elements) { expr(e); emit("PUSH"); } break;
        case "ObjectExpression": emit("OBJECT"); for (const p of n.properties) { emit("CONST", K(p.key.name ?? p.key.value)); expr(p.value); emit("PUT"); } break;
        case "FunctionExpression": case "ArrowFunctionExpression": fn(n); break;
        default: throw new Error("test compiler: " + n.type);
      }
    };
    const scoped = (f) => { emit("SCOPE"); depth++; f(); depth--; emit("LEAVE"); };
    const loop = (body, again) => {
      const l = { depth, out: [], again: [] };
      loops.push(l); body(); loops.pop();
      for (const at of l.again) patch(at, again ?? here());
      return l;
    };
    const leave = (list) => { for (let d = depth; d > loops.at(-1).depth; d--) emit("LEAVE"); list.push(emit("JMP")); };
    const stmt = (n, top = false) => {
      switch (n.type) {
        case "ExpressionStatement": expr(n.expression); emit("POP"); break;
        case "VariableDeclaration":
          for (const d of n.declarations) {
            if (top && steps) { expr(d.init); emit("YIELD"); steps.push({ kind: n.kind, name: d.id.name }); continue; }
            emit("DECL", K(d.id.name));
            if (d.init) { expr(d.init); emit("STORE", K(d.id.name)); emit("POP"); }
          }
          break;
        case "FunctionDeclaration": break;
        case "ReturnStatement": n.argument ? expr(n.argument) : emit("CONST", K(undefined)); emit("RET"); break;
        case "ThrowStatement": expr(n.argument); emit("THROW"); break;
        case "BlockStatement": scoped(() => list(n.body)); break;
        case "IfStatement": {
          expr(n.test);
          const no = emit("JF"); stmt(n.consequent);
          if (!n.alternate) { patch(no); break; }
          const end = emit("JMP"); patch(no); stmt(n.alternate); patch(end);
          break;
        }
        case "WhileStatement": {
          const start = here(); expr(n.test);
          const end = emit("JF"); const l = loop(() => stmt(n.body), start);
          emit("JMP", start); patch(end); for (const at of l.out) patch(at);
          break;
        }
        case "ForStatement":
          scoped(() => {
            if (n.init) stmt(n.init.type === "VariableDeclaration" ? n.init : { type: "ExpressionStatement", expression: n.init });
            const start = here(); expr(n.test);
            const end = emit("JF"); const l = loop(() => stmt(n.body));
            expr(n.update); emit("POP"); emit("JMP", start); patch(end); for (const at of l.out) patch(at);
          });
          break;
        case "ForOfStatement": case "ForInStatement": {
          expr(n.right); emit(n.type === "ForInStatement" ? "KEYS" : "ITER");
          const start = here(), end = emit("NEXT");
          const l = loop(() => scoped(() => { const { name } = n.left.declarations[0].id; emit("DECL", K(name)); emit("STORE", K(name)); emit("POP"); stmt(n.body); }), start);
          emit("JMP", start); for (const at of l.out) patch(at);
          const over = emit("JMP"); patch(end); patch(over);
          emit("POP");
          break;
        }
        case "BreakStatement": leave(loops.at(-1).out); break;
        case "ContinueStatement": leave(loops.at(-1).again); break;
        case "TryStatement": {
          const t = emit("TRY"); stmt(n.block); emit("END");
          const end = emit("JMP"); patch(t);
          scoped(() => { emit("DECL", K(n.handler.param.name)); emit("STORE", K(n.handler.param.name)); emit("POP"); list(n.handler.body.body); });
          patch(end);
          break;
        }
        default: throw new Error("test compiler: " + n.type);
      }
    };
    const list = (body, top = false) => {
      for (const n of body) if (n.type === "FunctionDeclaration") { emit("DECL", K(n.id.name)); fn(n); emit("STORE", K(n.id.name)); emit("POP"); }
      for (const n of body) stmt(n, top);
    };
    list(body, true);
    if (fnBody) { emit("CONST", K(undefined)); emit("RET"); }
    this.units[index] = { p: params.map(K), c: out.map((x) => (typeof x === "string" ? this.codes[x] : x)) };
    return index;
  }
}

/** @param options {mode: "whole" | "functions" | "steps", table: boolean} */
export function build(source, seed, { mode = "whole", table = seed % 2 === 0 } = {}) {
  const next = rng(seed);
  const numbers = [];
  while (numbers.length < OPS.length) { const n = next(200) + 1; if (!numbers.includes(n)) numbers.push(n); }
  const codes = Object.fromEntries(OPS.map((o, i) => [o, numbers[i]]));
  const used = new Set();
  const names = {};
  const N = new Proxy(names, { get: (o, k) => (o[k] ??= (() => { for (;;) { const s = "$" + String.fromCharCode(97 + next(26), 97 + next(26), 97 + next(26)); if (!used.has(s)) { used.add(s); return s; } } })()) });
  const constants = [], units = [];
  const c = new Compiler(codes, constants, units);
  const { body } = parser.parse(source).program;

  const n = { stack: N.stack, pc: N.pc, arg: N.arg, scope: N.scope, tries: N.tries, K: N.constants, done: N.done, value: N.value, run: N.run, self: N.self, U: N.units, frame: N.frame, lookup: N.lookup, wait: N.wait };
  // a program that stops half-way keeps its state in an object
  const F = N.frame, stepper = mode === "steps";
  if (stepper) for (const k of ["stack", "pc", "arg", "scope", "tries", "done", "value", "self", "wait"]) n[k] = `${F}.${n[k]}`;
  const S = n.stack;
  const handlers = {
    CONST: `${S}.push(${n.K}[${n.arg}]);`,
    LOAD: `const s = ${n.lookup}(${n.scope}, ${n.K}[${n.arg}]); ${S}.push(s ? s[${n.K}[${n.arg}]] : globalThis[${n.K}[${n.arg}]]);`,
    STORE: `const s = ${n.lookup}(${n.scope}, ${n.K}[${n.arg}]), v = ${S}[${S}.length - 1]; if (s) s[${n.K}[${n.arg}]] = v; else globalThis[${n.K}[${n.arg}]] = v;`,
    DECL: `${n.scope}[${n.K}[${n.arg}]] = undefined;`,
    POP: `${S}.pop();`,
    BIN: `const b = ${S}.pop(), a = ${S}.pop(); switch (${n.arg}) { ${BIN.map((o, i) => `case ${i}: ${S}.push(a ${o} b); break;`).join(" ")} }`,
    NOT: `${S}.push(!${S}.pop());`,
    TYPEOF: `${S}.push(typeof ${S}.pop());`,
    THIS: `${S}.push(${n.self});`,
    DUP: `${S}.push(${S}[${S}.length - 1]);`,
    GET: `const k = ${S}.pop(), o = ${S}.pop(); ${S}.push(o[k]);`,
    SET: `const v = ${S}.pop(), k = ${S}.pop(), o = ${S}.pop(); o[k] = v; ${S}.push(v);`,
    CALL: `const a = ${S}.splice(${S}.length - ${n.arg}, ${n.arg}), f = ${S}.pop(); ${S}.push(f(...a));`,
    MCALL: `const a = ${S}.splice(${S}.length - ${n.arg}, ${n.arg}), k = ${S}.pop(), o = ${S}.pop(); ${S}.push(o[k](...a));`,
    NEW: `const a = ${S}.splice(${S}.length - ${n.arg}, ${n.arg}), f = ${S}.pop(); ${S}.push(new f(...a));`,
    JMP: `${n.pc} = ${n.arg};`,
    JF: `if (!${S}.pop()) ${n.pc} = ${n.arg};`,
    RET: `${n.done} = true; ${n.value} = ${S}.pop();`,
    YIELD: `${n.wait} = true; ${n.value} = ${S}.pop();`,
    THROW: `throw ${S}.pop();`,
    TRY: `${n.tries}.push([${n.arg}, ${S}.length, ${n.scope}]);`,
    END: `${n.tries}.pop();`,
    CLOSURE: `const u = ${n.U}[${n.arg}], s = ${n.scope}; ${S}.push(function (...a) { return ${n.run}(u, a, s, this); });`,
    ARRAY: `${S}.push([]);`,
    OBJECT: `${S}.push({});`,
    PUSH: `const v = ${S}.pop(); ${S}[${S}.length - 1].push(v);`,
    PUT: `const v = ${S}.pop(), k = ${S}.pop(); ${S}[${S}.length - 1][k] = v;`,
    ITER: `const i = ${S}.pop()[Symbol.iterator](), m = i.next; ${S}.push({ step: () => m.call(i) });`,
    KEYS: `const o = ${S}.pop(); const i = (function* () { for (const k in o) yield k; })()[Symbol.iterator](), m = i.next; ${S}.push({ step: () => m.call(i) });`,
    NEXT: `const r = ${S}[${S}.length - 1].step(); if (r.done) ${n.pc} = ${n.arg}; else ${S}.push(r.value);`,
    SCOPE: `${n.scope} = Object.create(${n.scope});`,
    LEAVE: `${n.scope} = Object.getPrototypeOf(${n.scope});`,
  };
  const order = OPS.map((o, i) => [next(1000), i]).sort((a, b) => a[0] - b[0]).map(([, i]) => OPS[i]);
  const op = N.op, unit = N.unit, args = N.args;
  const loop = `
    try {
      const ${op} = ${unit}.c[${n.pc}]; ${n.arg} = ${unit}.c[${n.pc} + 1]; ${n.pc} += 2;
      ${table ? `${N.table}[${op}](${stepper ? F : ""});` : `switch (${op}) { ${order.map((o) => `case ${codes[o]}: { ${handlers[o]} break; }`).join("\n")} }`}
    } catch (e) {
      const t = ${n.tries}.pop();
      if (!t) throw e;
      ${n.pc} = t[0]; ${S}.length = t[1]; ${n.scope} = t[2]; ${S}.push(e);
    }`;
  const handlersTable = `const ${N.table} = { ${order.map((o) => `${codes[o]}: (${stepper ? F : ""}) => { ${handlers[o]} }`).join(",\n")} };`;
  const frame = (scope, self) => `{ ${[[n.stack, "[]"], [n.pc, 0], [n.arg, 0], [n.scope, scope], [n.tries, "[]"], [n.done, false], [n.wait, false], [n.value, "undefined"], [n.self, self], [`${F}.${unit}`, unit]].map(([k, v]) => `${k.split(".")[1]}: ${v}`).join(", ")} }`;
  const runtime = () => `
    const ${n.K} = JSON.parse(atob("%K%"), (k, v) => v && v.u ? undefined : v);
    while (${n.K}.length < %L%) ${n.K}.push(undefined);
    const ${n.U} = JSON.parse(atob("%U%"));
    function ${n.lookup}(s, k) { for (; s; s = Object.getPrototypeOf(s)) if (Object.prototype.hasOwnProperty.call(s, k)) return s; return null; }
    ${stepper ? `
    ${table ? handlersTable : ""}
    function ${N.exec}(${F}) {
      const ${unit} = ${F}.${unit};
      ${n.wait} = false;
      while (!${n.done} && !${n.wait}) {${loop}\n}
      return ${n.value};
    }` : ""}
    function ${n.run}(${unit}, ${args}, ${N.outer}, ${N.me}) {
      let ${N.env} = Object.create(${N.outer});
      for (let i = 0; i < ${unit}.p.length; i++) ${N.env}[${n.K}[${unit}.p[i]]] = ${args}[i];
      ${stepper ? `return ${N.exec}(${frame(N.env, N.me)});` : `
      let ${n.pc} = 0, ${n.arg} = 0, ${n.done} = false, ${n.value}, ${n.scope} = ${N.env}, ${n.self} = ${N.me};
      const ${S} = [], ${n.tries} = [];
      ${table ? handlersTable : ""}
      while (!${n.done}) {${loop}\n}
      return ${n.value};`}
    }`;
  const fill = (text) => {
    // `undefined` does not survive JSON
    const list = constants.map((v) => (v === undefined ? { u: 1 } : v));
    return text.replace("%K%", () => btoa(JSON.stringify(list))).replace("%L%", constants.length).replace("%U%", () => btoa(JSON.stringify(units)));
  };

  if (mode === "whole") {
    const main = c.unit([], body);
    return fill(`(() => {${runtime()}\n ${n.run}(${n.U}[${main}], [], null, undefined);\n})();`);
  }
  const names2 = body.flatMap((s) => (s.type === "FunctionDeclaration" ? [s.id.name] : s.type === "VariableDeclaration" ? s.declarations.map((d) => d.id.name) : []));
  const access = (names) => names.map((k) => `Object.defineProperty(${N.shared}, "${k}", { get: function () { return ${k}; }, set: function (v) { ${k} = v; }, enumerable: true, configurable: true });`).join("\n");
  if (mode === "functions") {
    const rest = body.map((s) => {
      if (s.type !== "FunctionDeclaration") return source.slice(s.start, s.end);
      const u = c.unit(s.params.map((p) => p.name), s.body.body);
      return `function ${s.id.name}(...a) { var n = a.length | 0; return ${N.enter}(${u}, a, ${N.shared}, this); }`;
    });
    return fill(`${runtime()}
      function ${N.enter}(id, args, scope, self) { return ${n.run}(${n.U}[id], args || [], scope || null, self); }
      var ${N.shared} = Object.create(null);\n${access(names2)}\n${rest.join("\n")}`);
  }
  const steps = [];
  const main = c.unit([], body, { steps });
  return fill(`const ${N.step} = (() => {${runtime()}
    const ${N.shared} = Object.create(null);\n${access(steps.map((s) => s.name))}
    const ${unit} = ${n.U}[${main}], ${N.main} = ${frame(`Object.create(${N.shared})`, "undefined")};\n    return () => ${N.exec}(${N.main});\n})();
    ${steps.map((s) => `${s.kind} ${s.name} = ${N.step}();`).join("\n")}\n${N.step}();`);
}
