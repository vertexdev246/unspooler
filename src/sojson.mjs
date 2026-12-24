/**
 * Sojson / jsjiami reversal (sojson.com, jsjiami.com), editions V4 to V7.
 *
 *   V4  ['sojson.v4'].filter.constructor(<char codes joined by letters>)('sojson.v4')
 *       — the whole program as a Function body; the text is plain data.
 *   V5  javascript-obfuscator 0.x string array: `W('0x1f', key)` over an array
 *       rotated by a fixed count, base64 + RC4.
 *   V6  the V5 scheme, plus two array entries that spell the version marker (one
 *       with junk letters mixed in). They are dropped while rotating, and the
 *       index carries a direction-mark prefix: `W('\u202b1f', key)`.
 *   V7  javascript-obfuscator 2.x+: the array sits in a function, and rotation
 *       continues until an arithmetic checksum over decoded entries matches. The
 *       two marker entries of V6 are kept.
 *
 * Nothing in the input is executed. The rotation loops and decoders are
 * recognised by shape and mirrored natively with the constants read from the
 * file. V6 and V7 carry their own proof (marker entries, checksum); every edition
 * is also refused when the decoded text is garbage. What cannot be proven is
 * left alone and reported in ctx.errors.
 *
 * Control-flow storage, flattening and dead branches are the same transforms
 * javascript-obfuscator uses: obfio.mjs undoes them once the strings are back.
 */
import * as t from "@babel/types";
import { atobMirror, rc4Mirror, evalConst, constObjectLookup } from "./obfio.mjs";
import { SOJSON_EDITIONS } from "./detect.mjs";
const require = (await import("module")).createRequire(import.meta.url);
const traverse = require("@babel/traverse").default;
const parser = require("@babel/parser");

const MARKER = /^(?:jsjiami\.com|jsjiami|sojson)\.v\d+$/i;
const isMarker = (n) => t.isStringLiteral(n) && MARKER.test(n.value);
const STD_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/=";

class Shape extends Error {} // the code is not the template we know

/* ---------------------------------------------------------- helpers */
function crawl(ast) {
  let program = null;
  traverse.cache.clear();
  traverse(ast, { Program(p) { p.scope.crawl(); program = p; p.stop(); } });
  return program;
}
const keyOf = (m) => (!m.computed && t.isIdentifier(m.property) ? m.property.name : m.computed && t.isStringLiteral(m.property) ? m.property.value : null);
const isMethodCall = (n, name) => t.isCallExpression(n) && t.isMemberExpression(n.callee) && keyOf(n.callee) === name;
const num = (n) => { const v = n && evalConst(n); return v && typeof v.v === "number" ? v.v : null; };
/** every node of `root`, itself included, without scope machinery */
function* nodes(root) {
  const stack = [root];
  while (stack.length) {
    const n = stack.pop();
    if (!n) continue;
    yield n;
    for (const k of t.VISITOR_KEYS[n.type] || []) {
      const v = n[k];
      if (Array.isArray(v)) stack.push(...v); else if (v) stack.push(v);
    }
  }
}
const some = (root, test) => { for (const n of nodes(root)) if (test(n)) return true; return false; };
/** the string a binding always holds, if it is initialised with one */
function stringInit(scope, name) {
  const init = scope.getBinding(name)?.path.node.init;
  return t.isStringLiteral(init) ? init.value : null;
}
/** ancestor-or-self that sits directly in the block of `scope` */
function statementIn(path, scope) {
  return path.findParent((p) => p.isStatement() && (p.parentPath === scope.path || (p.parentPath.isBlockStatement() && p.parentPath.parentPath === scope.path)));
}

/* --------------------------------------------------------------- V4 */
/** text of `String.fromCharCode.apply(null, "118a97q…".split(/[a-zA-Z]{1,}/))` */
function charCodeText(n) {
  if (!isMethodCall(n, "apply") || !t.isMemberExpression(n.callee.object) || keyOf(n.callee.object) !== "fromCharCode") return null;
  const split = n.arguments[1];
  if (n.arguments.length !== 2 || !isMethodCall(split, "split") || !t.isStringLiteral(split.callee.object)) return null;
  const sep = split.arguments[0];
  if (split.arguments.length !== 1 || !t.isRegExpLiteral(sep) || !/^\[a-zA-Z\](?:\{1,\}|\+)$/.test(sep.pattern)) return null;
  const parts = split.callee.object.value.split(/[a-zA-Z]+/);
  return parts.every((x) => /^\d{1,5}$/.test(x)) ? parts.map((x) => String.fromCharCode(Number(x))).join("") : null;
}
function reverseV4(ast, ctx, canRunAtTopLevel) {
  let count = 0;
  traverse(ast, {
    ExpressionStatement(path) {
      const call = path.node.expression;
      // [marker].filter.constructor(TEXT)(marker)
      if (!t.isCallExpression(call) || !call.arguments.every(isMarker)) return;
      const ctor = call.callee;
      if (!isMethodCall(ctor, "constructor") || ctor.arguments.length !== 1) return;
      const method = ctor.callee.object;
      if (!t.isMemberExpression(method) || !t.isArrayExpression(method.object) || !method.object.elements.every(isMarker)) return;
      const text = charCodeText(ctor.arguments[0]);
      if (text === null) return void ctx.errors.push("sojson V4: unknown payload encoding; left as is");
      let body;
      try {
        body = parser.parse(text, { allowReturnOutsideFunction: true, sourceType: "script" }).program;
      } catch (e) {
        return void ctx.errors.push(`sojson V4: the decoded payload does not parse (${e.message})`);
      }
      const comments = path.node.leadingComments;
      const out = path.parentPath.isProgram() && canRunAtTopLevel(text) && !body.directives.length
        ? body.body
        : [t.expressionStatement(t.callExpression(t.functionExpression(null, [], t.blockStatement(body.body, body.directives)), []))];
      if (!out.length) out.push(t.emptyStatement());
      path.node.leadingComments = null;
      if (comments) out[0].leadingComments = [...comments, ...(out[0].leadingComments || [])];
      path.replaceWithMultiple(out);
      path.skip();
      count++;
    },
  });
  return count;
}

/* ------------------------------------------- V5–V7: string tables */
/** literal value list of an array expression built from strings, spreads, `.concat` and IIFEs */
function arrayValues(n, scope) {
  if (t.isArrayExpression(n)) {
    const out = [];
    for (const e of n.elements) {
      if (t.isSpreadElement(e)) {
        const inner = arrayValues(e.argument, scope);
        if (!inner) return null;
        out.push(...inner);
        continue;
      }
      const v = t.isStringLiteral(e) ? e.value : t.isIdentifier(e) ? stringInit(scope, e.name) : null;
      if (v === null) return null;
      out.push(v);
    }
    return out;
  }
  if (isMethodCall(n, "concat") && n.arguments.length === 1) {
    const a = arrayValues(n.callee.object, scope), b = a && arrayValues(n.arguments[0], scope);
    return b && [...a, ...b];
  }
  // (function () { return X; })()
  if (t.isCallExpression(n) && !n.arguments.length && t.isFunction(n.callee) && !n.callee.params.length) {
    const body = n.callee.body;
    if (!t.isBlockStatement(body)) return arrayValues(body, scope);
    if (body.body.length === 1 && t.isReturnStatement(body.body[0])) return arrayValues(body.body[0].argument, scope);
  }
  return null;
}

/** `var A = […]` (V5, V6, some V7) and `function A() { var x = […]; A = function () { return x; }; return A(); }` (V7) */
function findTables(ast) {
  const tables = [];
  traverse(ast, {
    VariableDeclarator(path) {
      if (!t.isIdentifier(path.node.id) || !(t.isArrayExpression(path.node.init) || t.isCallExpression(path.node.init))) return;
      const values = arrayValues(path.node.init, path.scope);
      const binding = values?.length && path.scope.getBinding(path.node.id.name);
      if (binding && !binding.constantViolations.length) tables.push({ name: path.node.id.name, binding, path, values, fn: false });
    },
    FunctionDeclaration(path) {
      const { id, params, body } = path.node;
      const decl = body.body[0];
      if (params.length || !t.isVariableDeclaration(decl) || decl.declarations.length !== 1) return;
      if (!some(body, (n) => t.isAssignmentExpression(n) && t.isIdentifier(n.left, { name: id.name }) && t.isFunction(n.right))) return;
      const values = arrayValues(decl.declarations[0].init, path.scope);
      const binding = values && path.parentPath.scope.getBinding(id.name);
      if (binding?.path.node === path.node) tables.push({ name: id.name, binding, path, values, fn: true });
    },
  });
  return tables;
}

/* ---------------------------------------------------------- decoder */
/**
 * Reads the decoder around `ref` (a use of the table). Returns null when `ref`
 * is not inside one: { binding, path, index: (raw) => number, decode }.
 */
function readDecoder(ref) {
  // the function whose first statement rewrites its index parameter
  let entry = ref.findParent((p) => p.isFunction());
  if (!entry) return null;
  let inner = entry;
  // V7: function W(a, b) { var x = A(); return W = function (i, k) { … }, W(a, b); }
  if (entry.node.id)
    entry.traverse({
      Function(p) {
        if (inner === entry && p.parentPath.isAssignmentExpression() && t.isIdentifier(p.parent.left, { name: entry.node.id.name })) inner = p;
      },
    });
  const [idx, key] = inner.node.params;
  const st = t.isBlockStatement(inner.node.body) && inner.node.body.body[0];
  const first = t.isExpressionStatement(st) ? st.expression : null;
  if (!t.isIdentifier(idx) || !t.isAssignmentExpression(first) || !t.isIdentifier(first.left, { name: idx.name })) return null;
  const isIdx = (n) => t.isIdentifier(n, { name: idx.name });

  let index = null;
  const r = first.right;
  if (first.operator === "-=" && num(r) !== null) index = (v) => v - num(r);
  else if (first.operator === "=" && t.isBinaryExpression(r, { operator: "-" }) && isIdx(r.left) && num(r.right) !== null) index = (v) => v - num(r.right);
  else if (first.operator === "=" && t.isUnaryExpression(r, { operator: "~" }) && t.isUnaryExpression(r.argument, { operator: "~" })) {
    // ~~'0x'.concat(i)  /  ~~'0x'.concat(i.slice(1))
    const c = r.argument.argument;
    if (isMethodCall(c, "concat") && t.isStringLiteral(c.callee.object, { value: "0x" }) && c.arguments.length === 1) {
      const a = c.arguments[0];
      if (isIdx(a)) index = (v) => ~~("0x" + v);
      else if (isMethodCall(a, "slice") && isIdx(a.callee.object) && a.arguments.length === 1 && num(a.arguments[0]) !== null)
        index = (v) => ~~("0x" + String(v).slice(num(a.arguments[0])));
    }
  }
  const encoded = some(inner.node, (n) => t.isIdentifier(n, { name: "decodeURIComponent" }));
  if (!index && !encoded) return null; // an ordinary function
  if (!index) throw new Shape("unknown index arithmetic in the string decoder");

  let decode = (raw) => raw;
  if (!encoded) {
    // plain strings: only `i = i - N; var v = A[i]; return v;`
    const [, decl, ret, ...more] = inner.node.body.body;
    const v = t.isVariableDeclaration(decl) && decl.declarations.length === 1 ? decl.declarations[0] : null;
    if (more.length || !v || !t.isMemberExpression(v.init, { computed: true }) || !isIdx(v.init.property) || !t.isReturnStatement(ret) || !t.isIdentifier(ret.argument, { name: v.id.name })) return null;
  } else {
    let chars = null;
    for (const n of nodes(inner.node)) if (t.isStringLiteral(n) && n.value.length === 65 && new Set(n.value).size === 65 && /^[\w+/=]+$/.test(n.value)) chars = n.value;
    if (!chars) throw new Shape("the string decoder has no base64 alphabet");
    // the standard-alphabet editions go through atob, which drops the padding
    const strip = chars === STD_ALPHABET ? (s) => s.replace(/=+$/, "") : (s) => s;
    const rc4 = some(inner.node, (n) => t.isBinaryExpression(n, { operator: "^" }));
    if (rc4 && (!t.isIdentifier(key) || !some(inner.node, (n) => num(n) === 256))) throw new Shape("unknown cipher in the string decoder");
    decode = rc4 ? (raw, k) => rc4Mirror(strip(raw), String(k), chars) : (raw) => atobMirror(strip(raw), chars);
    decode.keyed = rc4;
    decode.encoded = true;
  }
  const owner = entry.isFunctionDeclaration() ? entry : entry.parentPath.isVariableDeclarator() ? entry.parentPath : null;
  if (!owner || !t.isIdentifier(owner.node.id)) throw new Shape("the string decoder has no name");
  const scope = entry.isFunctionDeclaration() ? entry.parentPath.scope : owner.scope;
  return { binding: scope.getBinding(owner.node.id.name), path: owner, index, decode };
}

/** Maps callee bindings (decoder, `var w = W`, `function w(a, b) { return W(a - 1, b); }`) to argument mappers. */
function makeResolver(decoder) {
  const cache = new Map();
  const used = new Set(); // alias / wrapper nodes: machinery to remove afterwards
  const resolve = (b, depth = 0) => {
    if (!b || depth > 20) return null;
    if (b === decoder.binding) return (args) => args;
    if (cache.has(b)) return cache.get(b);
    cache.set(b, null);
    if (b.constantViolations.length) return null;
    let out = null;
    const init = b.path.isVariableDeclarator() ? b.path.node.init : null;
    if (t.isIdentifier(init)) out = resolve(b.path.scope.getBinding(init.name), depth + 1);
    else {
      const fp = b.path.isFunctionDeclaration() ? b.path : t.isFunction(init) ? b.path.get("init") : null;
      const fn = fp?.node;
      const body = fn && t.isBlockStatement(fn.body) ? fn.body.body : [];
      const call = body.length === 1 && t.isReturnStatement(body[0]) ? body[0].argument : null;
      if (t.isCallExpression(call) && t.isIdentifier(call.callee) && fn.params.every((p) => t.isIdentifier(p))) {
        const next = resolve(fp.scope.getBinding(call.callee.name), depth + 1);
        if (next)
          out = (args) => {
            const env = new Map(fn.params.map((p, i) => [p.name, args[i]]));
            const vals = call.arguments.map((a) => evalConst(a, env));
            return vals.every(Boolean) ? next(vals.map((v) => v.v)) : null;
          };
      }
    }
    if (out) used.add(b.path.node);
    cache.set(b, out);
    return out;
  };
  return { resolve, used };
}

/* --------------------------------------------------------- rotation */
/** constant held by `name` inside the rotation code: IIFE argument, or literal initialiser, then `x = x >> k` */
function rotationConst(path, name) {
  const b = path.scope.getBinding(name);
  if (!b) return null;
  let v = null;
  if (b.kind === "param") {
    const fn = b.scope.path;
    const call = fn.parentPath;
    const arg = call.isCallExpression() && fn.key === "callee" ? call.node.arguments[fn.node.params.findIndex((p) => t.isIdentifier(p, { name }))] : null;
    if (!arg) return null;
    v = t.isIdentifier(arg) ? rotationConst(call, arg.name) : num(arg);
  } else if (b.path.isVariableDeclarator()) v = num(b.path.node.init);
  if (v === null) return null;
  for (const w of b.constantViolations) {
    if (w.isUpdateExpression()) continue; // the loop counter itself
    const n = w.node;
    if (!t.isAssignmentExpression(n, { operator: "=" }) || !t.isBinaryExpression(n.right, { operator: ">>" }) || !t.isIdentifier(n.right.left, { name }) || num(n.right.right) === null) return null;
    v >>= num(n.right.right);
  }
  return v;
}
const stripper = (root) => {
  for (const n of nodes(root)) if (isMethodCall(n, "replace") && t.isRegExpLiteral(n.arguments[0]) && /^\[[A-Za-z=]+\]$/.test(n.arguments[0].pattern) && n.arguments[1]?.value === "") return new RegExp(n.arguments[0].pattern, "g");
  return null;
};

/** while (--n) { A.push(A.shift()); }   with n incremented once before the call */
function rotateV5(values, args, stmt) {
  const n = num(args[1]);
  if (args.length !== 2 || n === null || n < 0) throw new Shape("V5 rotation count is not a constant");
  const loops = [...nodes(stmt.node)].filter((x) => t.isWhileStatement(x) && t.isUpdateExpression(x.test, { operator: "--", prefix: true }) &&
    t.isBlockStatement(x.body) && x.body.body.length === 1 && isMethodCall(x.body.body[0].expression, "push") && isMethodCall(x.body.body[0].expression.arguments[0], "shift"));
  const incs = [...nodes(stmt.node)].filter((x) => t.isUpdateExpression(x, { operator: "++", prefix: true }));
  if (loops.length !== 1 || incs.length !== 1) throw new Shape("unknown V5 rotation loop");
  const k = n % values.length;
  return [...values.slice(k), ...values.slice(0, k)];
}

/** V6: as V5, but the loop first drops the two marker entries */
function rotateV6(values, args, stmt) {
  const count = num(args[1]), packed = num(args[2]);
  const strip = stripper(stmt.node);
  const shifts = [...nodes(stmt.node)].filter((x) => t.isAssignmentExpression(x) && t.isBinaryExpression(x.right, { operator: ">>" }));
  const incs = [...nodes(stmt.node)].filter((x) => t.isUpdateExpression(x, { operator: "++", prefix: true }));
  if (count === null || packed === null || !strip || shifts.length !== 1 || incs.length !== 1) throw new Shape("unknown V6 rotation loop");
  const arr = values.slice();
  let want = packed >> num(shifts[0].right.right), junk = null, left = count + 1;
  if (want >= left) throw new Shape("V6 rotation count does not match its check value");
  while (--left) {
    const x = arr.shift();
    if (want === left) { want = x; junk = arr.pop(); }
    else if (want && junk?.replace(strip, "") === want) arr.push(x);
  }
  if (junk === null || junk.replace(strip, "") !== want || !MARKER.test(want)) throw new Shape("V6 marker entries do not match");
  arr.push(arr.shift());
  return arr;
}

/** V7: rotate until the checksum expression over decoded entries equals the target */
function rotateV7(values, stmt, decoder, resolver) {
  const strip = stripper(stmt.node);
  let loop = null, expr = null, limit = null, D = null, B = null;
  stmt.traverse({
    "WhileStatement|ForStatement"(p) {
      // while (!![] && --D + B)
      for (const n of nodes(p.node.test))
        if (t.isBinaryExpression(n, { operator: "+" }) && t.isUpdateExpression(n.left, { operator: "--", prefix: true }) && t.isIdentifier(n.left.argument) && t.isIdentifier(n.right))
          loop = p, D = n.left.argument.name, B = n.right.name;
    },
  });
  if (!loop || !strip) throw new Shape("unknown V7 rotation loop");
  loop.get("body").traverse({
    AssignmentExpression(p) { if (!expr && some(p.node.right, (n) => t.isIdentifier(n, { name: "parseInt" }))) expr = p.get("right"); },
    BinaryExpression(p) {
      const { operator: o, left, right } = p.node;
      if (o === "<=" && t.isIdentifier(right, { name: D })) limit = left;
      if (o === ">=" && t.isIdentifier(left, { name: D })) limit = right;
    },
  });
  if (!expr || !limit) throw new Shape("unknown V7 rotation loop");
  let left = rotationConst(loop, D);
  const target = rotationConst(loop, B);
  const markers = t.isIdentifier(limit) ? rotationConst(loop, limit.name) : num(limit);
  if ([left, target, markers].includes(null)) throw new Shape("V7 rotation constants are not readable");

  const arr = values.slice();
  const memo = new Map();
  const lookup = constObjectLookup(expr.scope);
  const ev = (n) => {
    if (t.isCallExpression(n) && t.isIdentifier(n.callee, { name: "parseInt" })) return parseInt(ev(n.arguments[0]));
    if (t.isCallExpression(n) && t.isIdentifier(n.callee)) {
      const map = resolver.resolve(expr.scope.getBinding(n.callee.name));
      const vals = n.arguments.map((a) => evalConst(a, new Map(), lookup));
      const args = map && vals.every(Boolean) && map(vals.map((v) => v.v));
      if (!args) throw new Shape("V7 checksum calls something other than the string decoder");
      const raw = arr[decoder.index(args[0])];
      const id = args[1] + "\0" + raw;
      if (!memo.has(id)) {
        let v = NaN; // undecodable at this rotation: the original throws and rotates on
        try { v = decoder.decode(raw, args[1]); } catch { /* keep NaN */ }
        memo.set(id, v);
      }
      return memo.get(id);
    }
    if (t.isUnaryExpression(n) && (n.operator === "-" || n.operator === "+")) return n.operator === "-" ? -ev(n.argument) : +ev(n.argument);
    if (t.isParenthesizedExpression(n)) return ev(n.expression);
    if (t.isBinaryExpression(n)) {
      const a = ev(n.left), b = ev(n.right);
      const v = evalConst(t.binaryExpression(n.operator, t.identifier("a"), t.identifier("b")), new Map([["a", a], ["b", b]]));
      if (v) return v.v;
    }
    const v = evalConst(n);
    if (!v) throw new Shape("unknown V7 checksum expression");
    return v.v;
  };
  let want = 0, junk;
  for (let guard = values.length * 2 + 16; guard > 0 && --left + target; guard--) {
    const sum = markers <= left ? null : ev(expr.node);
    const x = arr.shift();
    if (sum === null) {
      if (!want) want = x; else if (junk === undefined) junk = x;
      continue;
    }
    if (junk === undefined || want !== junk.replace(strip, "") || !MARKER.test(want)) throw new Shape("V7 marker entries do not match");
    if (sum === target) return arr.unshift(x), arr;
    arr.push(x);
  }
  throw new Shape("no rotation satisfies the V7 checksum");
}

/* ------------------------------------------------------- one table */
/** `stmt` holds only the rotation call and bookkeeping on the table / marker variables */
function isRotationOnly(stmt, table, call, resolver) {
  const { node, scope } = stmt;
  // the version marker, or its shadow `_0xod0_ = ['\u202e_0xod0']`
  const isMarkerVar = (name) => {
    const init = scope.getBinding(name)?.path.node.init;
    return isMarker(init) || (t.isArrayExpression(init) && init.elements.length === 1 && t.isStringLiteral(init.elements[0]) && isMarker(scope.getBinding(init.elements[0].value.slice(1))?.path.node.init));
  };
  const ok = (n) => {
    if (n === call || t.isIdentifier(n, { name: table.name })) return true;
    if (t.isSequenceExpression(n)) return n.expressions.every(ok);
    if (t.isLogicalExpression(n, { operator: "&&" })) return ok(n.left) && ok(n.right);
    // version_ = A   /   version_ = W(0xd0, key)   /   _0xod0_ = A.length ^ 339
    if (!t.isAssignmentExpression(n) || !t.isIdentifier(n.left) || !isMarkerVar(n.left.name)) return false;
    if (t.isCallExpression(n.right)) return t.isIdentifier(n.right.callee) && !!resolver.resolve(scope.getBinding(n.right.callee.name)) && n.right.arguments.every((a) => t.isLiteral(a));
    return [...nodes(n.right)].every((x) => t.isIdentifier(x, { name: table.name }) || t.isLiteral(x) || t.isBinaryExpression(x) || (t.isMemberExpression(x) && keyOf(x) === "length") || t.isIdentifier(x, { name: "length" }));
  };
  if (t.isExpressionStatement(node)) return ok(node.expression);
  return t.isIfStatement(node) && !node.alternate && ok(node.test) &&
    (t.isBlockStatement(node.consequent) ? node.consequent.body : [node.consequent]).every((s) => t.isExpressionStatement(s) && ok(s.expression));
}

function reverseTable(table, isSojson) {
  const decoders = [], elsewhere = [];
  for (const ref of table.binding.referencePaths) {
    if (table.fn && ref.isDescendant(table.path)) continue;
    const fn = ref.findParent((p) => p.isFunction());
    // `A()`, `A[i]` or `var x = A`
    const isRead = ref.key === "callee" || ref.key === "init" || (ref.key === "object" && ref.parent.computed);
    const d = isRead && fn ? readDecoder(ref) : null;
    if (d) decoders.push(d); else elsewhere.push(ref);
  }
  if (!decoders.length) return null; // some ordinary array
  if (decoders.length > 1) throw new Shape("more than one decoder reads the string table");
  const [decoder] = decoders;
  if (!isSojson && !decoder.decode.encoded) return null;
  const resolver = makeResolver(decoder);

  let values = table.values, scheme = null, rotation = null;
  if (elsewhere.length) {
    const stmts = new Set(elsewhere.map((r) => statementIn(r, table.binding.scope)));
    rotation = [...stmts][0];
    if (stmts.size !== 1 || !rotation) throw new Shape("the string table is used outside its decoder and rotation");
    // the outermost call in the statement is the rotation IIFE
    let call = null;
    rotation.traverse({ CallExpression(p) { if (!call && t.isFunction(p.node.callee)) call = p.node; p.skip(); }, Function(p) { p.skip(); } });
    if (!call || !isRotationOnly(rotation, table, call, resolver)) throw new Shape("the rotation statement does something else as well");
    if (some(rotation.node, (n) => t.isIdentifier(n, { name: "parseInt" }))) scheme = "V7", values = rotateV7(values, rotation, decoder, resolver);
    else if (call.arguments.length === 3) scheme = "V6", values = rotateV6(values, call.arguments, rotation);
    else scheme = "V5", values = rotateV5(values, call.arguments, rotation);
  }

  /* decode every call */
  const sites = [], keys = new Map();
  let failed = 0, garbled = 0;
  const visit = (cp) => {
    const { callee, arguments: argv } = cp.node;
    if (!t.isIdentifier(callee)) return;
    const map = resolver.resolve(cp.scope.getBinding(callee.name));
    if (!map || cp.isDescendant(decoder.path) || (rotation && cp.isDescendant(rotation))) return;
    if (resolver.used.has(cp.findParent((p) => p.isFunction() && (resolver.used.has(p.node) || resolver.used.has(p.parent)))?.node)) return; // inside a wrapper
    const lookup = constObjectLookup(cp.scope);
    const vals = argv.map((a) => evalConst(a, new Map(), lookup));
    const args = vals.every(Boolean) ? map(vals.map((v) => v.v)) : null;
    const i = args ? decoder.index(args[0]) : NaN;
    const raw = values[i];
    if (raw === undefined) return void failed++;
    if (decoder.decode.keyed) {
      // the original caches per index, whatever key comes later
      if (keys.has(i) && keys.get(i) !== args[1]) return void failed++;
      keys.set(i, args[1]);
    }
    try {
      const v = decoder.decode(raw, args[1]);
      if (/[\0-\x08\x0e-\x1a\x1c-\x1f\x7f-\x9f\ufffd]/.test(v)) garbled++;
      sites.push([cp, v]);
    } catch { failed++; }
  };
  table.binding.scope.path.traverse({ CallExpression: visit });
  // a wrong rotation or cipher turns nearly everything into control characters
  if (garbled * 10 > sites.length || failed > sites.length) throw new Shape("the decoded strings are garbage (altered template?)");
  for (const [cp, v] of sites) cp.replaceWith(t.stringLiteral(v));
  return { scheme, sites: sites.length, failed, rotation, decoder, table, aliases: resolver.used };
}

/* --------------------------------------------------------- clean-up */
/** remove declarations in `wanted` (nodes) that nothing outside themselves refers to */
function removeUnreferenced(ast, wanted) {
  for (let again = true; again;) {
    again = false;
    crawl(ast);
    traverse(ast, {
      "FunctionDeclaration|VariableDeclarator"(path) {
        if (!wanted.has(path.node)) return;
        const scope = path.isFunctionDeclaration() ? path.parentPath.scope : path.scope;
        const b = scope.getBinding(path.node.id.name);
        if (!b || [...b.referencePaths, ...b.constantViolations].some((r) => r.node !== path.node && !r.isDescendant(path))) return;
        path.remove();
        again = true;
      },
    });
  }
}

/**
 * V5/V6 self-defence: `var S = once(this, function () { … 'indеxOf' … }); S();`
 * It tests its own source text and recurses forever once the file has been
 * reformatted, so readable output cannot run with it.
 */
const isSelfDefence = (fn) => t.isFunction(fn) && ["dev", "window", "\\w+ *\\(\\) *{\\w+ *['|\"].+['|\"];? *}", "(\\\\[x|u](\\w){2,4})+"].every((s) => some(fn, (n) => t.isStringLiteral(n, { value: s })));
/** `var once = function () { var first = true; return function (ctx, fn) { … fn.apply(ctx, arguments) … }; }();` */
const isOnceFactory = (n) => t.isCallExpression(n) && !n.arguments.length && t.isFunction(n.callee) && t.isBlockStatement(n.callee.body) && n.callee.body.body.length === 2 &&
  t.isVariableDeclaration(n.callee.body.body[0]) && t.isReturnStatement(n.callee.body.body[1]) && t.isFunction(n.callee.body.body[1].argument) &&
  n.callee.body.body[1].argument.params.length === 2 && some(n, (x) => isMethodCall(x, "apply"));

/** Trailing `(function (w, v, al) { al = 'al'; try { al += 'ert'; v = encode_version; … w[al]('删除' + …) … } })(window)` */
const isVersionCheck = (n, markerNames) => t.isCallExpression(n) && t.isFunction(n.callee) && n.callee.params.length === 3 &&
  (!n.arguments.length || (n.arguments.length === 1 && t.isIdentifier(n.arguments[0], { name: "window" }))) && some(n.callee, (x) => t.isStringLiteral(x, { value: "al" })) &&
  n.callee.body.body.some((s) => isVersionTry(s, markerNames));
const isVersionTry = (s, markerNames) => t.isTryStatement(s) && some(s, (x) => t.isStringLiteral(x) && x.value.startsWith("删除")) &&
  some(s, (x) => t.isAssignmentExpression(x, { operator: "=" }) && t.isIdentifier(x.right) && markerNames.has(x.right.name));
/** the IIFE can also start a debugger trap: that part stays (see cleanObfioHelpers) */
function dropVersionCheck(path, markerNames) {
  const { body } = path.node.expression.callee;
  body.body = body.body.filter((s) => !isVersionTry(s, markerNames) && !(t.isExpressionStatement(s) && t.isAssignmentExpression(s.expression) && t.isStringLiteral(s.expression.right, { value: "al" })));
  // left-over storage objects do nothing on their own
  if (body.body.every((s) => t.isEmptyStatement(s) || (t.isVariableDeclaration(s) && s.declarations.every((d) => t.isObjectExpression(d.init) && d.init.properties.every((p) => t.isObjectProperty(p) && !p.computed && (t.isFunctionExpression(p.value) || t.isLiteral(p.value))))))) path.remove();
}

/** Runs every round: some guards only become recognisable once storage objects are inlined. */
function cleanHelpers(ast) {
  let removed = 0;
  const factories = new Set(), markerNames = new Set(["encode_version"]);
  crawl(ast);
  traverse(ast, {
    VariableDeclarator(p) {
      if (isMarker(p.node.init) && t.isIdentifier(p.node.id)) markerNames.add(p.node.id.name);
      if (isOnceFactory(p.node.init)) factories.add(p.node);
    },
    AssignmentExpression(p) { if (isMarker(p.node.right) && t.isIdentifier(p.node.left)) markerNames.add(p.node.left.name); },
  });
  traverse(ast, {
    VariableDeclarator(p) {
      const { id, init } = p.node;
      if (!t.isIdentifier(id) || !t.isCallExpression(init) || init.arguments.length !== 2 || !t.isThisExpression(init.arguments[0]) || !isSelfDefence(init.arguments[1])) return;
      const b = p.scope.getBinding(id.name);
      const uses = b?.referencePaths.filter((r) => !r.isDescendant(p)) ?? [];
      if (uses.length !== 1 || b.constantViolations.length) return;
      const call = uses[0].parentPath;
      if (!call.isCallExpression() || uses[0].key !== "callee" || !call.parentPath.isExpressionStatement()) return;
      call.parentPath.remove();
      p.remove();
      removed++;
    },
    ExpressionStatement(p) { if (isVersionCheck(p.node.expression, markerNames)) dropVersionCheck(p, markerNames), removed++; },
  });
  if (removed) removeUnreferenced(ast, factories);

  // version markers nothing reads any more
  const program = crawl(ast);
  for (const name of markerNames) {
    const b = program.scope.getBinding(name);
    if (b ? b.referencePaths.length : some(ast.program, (n) => t.isIdentifier(n, { name }) && !isMarkerWrite(ast, n))) continue;
    traverse(ast, {
      ExpressionStatement(p) { if (t.isAssignmentExpression(p.node.expression) && t.isIdentifier(p.node.expression.left, { name }) && isMarker(p.node.expression.right)) p.remove(); },
      VariableDeclarator(p) {
        if (!p.parentPath.parentPath.isProgram()) return;
        const { id, init } = p.node;
        // the marker itself, or its shadow `_0xod0_ = ['\u202e_0xod0']`
        if (t.isIdentifier(id, { name }) && isMarker(init)) p.remove();
        else if (t.isIdentifier(id, { name: name + "_" }) && t.isArrayExpression(init) && !p.scope.getBinding(id.name)?.referencePaths.length) p.remove();
      },
    });
  }
  return removed;
}
const isMarkerWrite = (ast, id) => some(ast.program, (n) => t.isAssignmentExpression(n) && n.left === id && isMarker(n.right));

/* ------------------------------------------------------------- pass */
const reversed = new WeakSet(); // programs something was found in (the pass runs once per round)
export function reverseSojson(ast, ctx, canRunAtTopLevel) {
  const stats = { strings: 0, helpers: 0, payloads: reverseV4(ast, ctx, canRunAtTopLevel), schemes: [] };
  if (stats.payloads) reversed.add(ast), stats.schemes.push("V4");
  for (let i = 0; i < 16; i++) {
    crawl(ast);
    let done = null;
    for (const table of findTables(ast)) {
      try {
        done = reverseTable(table, ctx.detected === "sojson");
      } catch (e) {
        if (!(e instanceof Shape)) throw e;
        if (ctx.detected === "sojson") ctx.errors.push(`sojson: ${e.message}; strings left encoded`);
      }
      if (done) break;
    }
    if (!done) break;
    reversed.add(ast);
    stats.strings += done.sites;
    if (done.scheme && !stats.schemes.includes(done.scheme)) stats.schemes.push(done.scheme);
    if (done.failed) {
      ctx.errors.push(`sojson: ${done.failed} string call(s) left (not constant)`);
      break; // the machinery is still needed
    }
    // the file's header comment usually hangs on the first machinery statement
    const program = ast.program;
    const header = program.body[0]?.leadingComments;
    const { rotation, decoder, table: tb } = done;
    const label = tb.name;
    rotation?.remove();
    const names = new Set([decoder.path.node, tb.path.node, ...done.aliases]);
    // `msbck = '__0xe5943'`: the table's own name as a string
    traverse(ast, { VariableDeclarator(p) { if (t.isStringLiteral(p.node.init, { value: label })) names.add(p.node); } });
    removeUnreferenced(ast, names);
    if (header && program.body[0] && !program.body[0].leadingComments?.length) program.body[0].leadingComments = header;
  }
  if (ctx.detected === "sojson" || stats.strings) stats.helpers = cleanHelpers(ast);
  if (ctx.detected === "sojson" && !reversed.has(ast) && !ctx.errors.length) ctx.errors.push(`sojson: found a version marker but no ${SOJSON_EDITIONS.join(" / ")} string table or payload (another edition, altered code, or string encryption was off)`);
  if (stats.strings || stats.payloads || stats.helpers) ctx.stats.sojson = stats;
}
