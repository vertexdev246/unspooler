/**
 * Static unpacking of webpack, browserify (also Parcel 1) and esbuild bundles.
 * The input is only parsed, never executed.
 *
 * unpackBundle(code) -> { type, modules: [{ id, code, deps? }], entry } or null
 *
 * `entry` is the id of the start module, or null for chunks that have none.
 * Every module body is returned as plain statements whose wrapper parameters
 * are renamed to module / exports / require (__webpack_require__ for webpack)
 * where that cannot capture or shadow another name.
 */
import { parse, generate, traverse } from "../deobf.mjs";

const isNode = (v) => v !== null && typeof v === "object" && typeof v.type === "string";
const SKIP = new Set(["loc", "leadingComments", "trailingComments", "innerComments", "extra"]);

/** every node under `root` (iterative, so deeply chained minified code is fine) */
function walk(root, visit) {
  const stack = [[root, null]];
  while (stack.length) {
    const [node, parent] = stack.pop();
    visit(node, parent);
    for (const key in node) {
      if (SKIP.has(key)) continue;
      const v = node[key];
      if (Array.isArray(v)) {
        for (let i = v.length - 1; i >= 0; i--) if (isNode(v[i])) stack.push([v[i], node]);
      } else if (isNode(v)) stack.push([v, node]);
    }
  }
}

const isFn = (n) => n && (n.type === "FunctionExpression" || n.type === "ArrowFunctionExpression" || n.type === "ObjectMethod" || n.type === "FunctionDeclaration");
const isId = (n, name) => n?.type === "Identifier" && (name === undefined || n.name === name);
const literalKey = (n) => (n.type === "StringLiteral" || n.type === "NumericLiteral" ? String(n.value) : n.type === "Identifier" ? n.name : n.type === "TemplateLiteral" && !n.expressions.length ? n.quasis[0].value.cooked : null);

/**
 * `{id: fn, ...}` / `[fn, , fn]` / `Array(n).concat([...])` -> [[id, fn]], or
 * null unless every member is a module function.
 */
function moduleTable(node) {
  if (!node) return null;
  const out = [];
  if (node.type === "ObjectExpression") {
    for (const p of node.properties) {
      if (p.type === "SpreadElement" || p.computed) return null;
      const id = literalKey(p.key);
      const fn = p.type === "ObjectMethod" ? p : p.value;
      if (id === null || !isFn(fn) || fn.params.length > 3) return null;
      out.push([id, fn]);
    }
  } else if (node.type === "ArrayExpression") {
    for (let i = 0; i < node.elements.length; i++) {
      const fn = node.elements[i];
      if (fn === null) continue;
      if (!isFn(fn) || fn.params.length > 3) return null;
      out.push([String(i), fn]);
    }
  } else if (node.type === "CallExpression" && node.callee.type === "MemberExpression" && isId(node.callee.property, "concat") && node.callee.object.type === "CallExpression" && isId(node.callee.object.callee, "Array") && node.callee.object.arguments[0]?.type === "NumericLiteral") {
    const base = node.callee.object.arguments[0].value;
    const rest = moduleTable(node.arguments[0]);
    if (!rest) return null;
    for (const [id, fn] of rest) out.push([String(base + Number(id)), fn]);
  } else return null;
  return out.length ? out : null;
}

const bodyStatements = (fn) =>
  fn.body.type === "BlockStatement" ? [...(fn.body.directives || []).map((d) => ({ type: "ExpressionStatement", expression: { type: "StringLiteral", value: d.value.value } })), ...fn.body.body] : [{ type: "ExpressionStatement", expression: fn.body }];

/** webpack's development builds wrap each module in eval("source") */
function expandEval(statements) {
  return statements.flatMap((s) => {
    const e = s.type === "ExpressionStatement" ? s.expression : null;
    if (e?.type !== "CallExpression" || !isId(e.callee, "eval") || e.arguments.length !== 1) return [s];
    const arg = e.arguments[0];
    const text = arg.type === "StringLiteral" ? arg.value : arg.type === "TemplateLiteral" && !arg.expressions.length ? arg.quasis[0].value.cooked : null;
    if (text === null) return [s];
    try {
      const { body } = parse(text).program;
      // newer webpack puts the whole module in one block
      return body.length === 1 && body[0].type === "BlockStatement" ? body[0].body : body;
    } catch {
      return [s];
    }
  });
}

const print = (statements) => generate({ type: "File", program: { type: "Program", sourceType: "script", body: expandEval(statements), directives: [] } });

/** rename the wrapper parameters of the module functions, where safe */
function renameParams(ast, fns, names) {
  // the scope crawl is the slow part, so skip it when the names are already right
  const wanted = new Set(fns.filter((fn) => fn.params.some((p, i) => names[i] && isId(p) && p.name !== names[i])));
  if (!wanted.size) return;
  const visit = (path) => {
    if (!wanted.has(path.node)) return;
    path.node.params.forEach((param, i) => {
      const to = names[i];
      if (!to || !isId(param) || param.name === to) return;
      // taken: any use of the target name inside the module
      let taken = false;
      walk(path.node, (n) => {
        if (isId(n, to)) taken = true;
      });
      if (!taken) path.scope.rename(param.name, to);
    });
  };
  try {
    traverse(ast, { Function: visit });
  } catch {
    // bundles with duplicate declarations have no consistent scope; keep names
  }
}

const WEBPACK_PARAMS = ["module", "exports", "__webpack_require__"];
const CJS_PARAMS = ["require", "module", "exports"];

// ------------------------------------------------------------- browserify

/** {1: [function, {"./dep": 2}], ...}, {cache}, [entries] */
/**
 * Obfuscators hoist object literals into variables: the object a name stands
 * for, when exactly one declaration in the file could be meant.
 */
function hoisted(nodes, node) {
  if (!isId(node)) return { node };
  const found = nodes.declarators.filter((d) => isId(d.id, node.name));
  return found.length === 1 && found[0].init?.type === "ObjectExpression" ? { node: found[0].init, declarator: found[0] } : { node };
}

function browserify(ast, nodes) {
  for (const call of nodes.calls) {
    const [table, cache, entries] = call.arguments;
    if (table?.type !== "ObjectExpression" || cache?.type !== "ObjectExpression" || entries?.type !== "ArrayExpression" || !table.properties.length) continue;
    const found = [];
    for (const p of table.properties) {
      const id = p.type === "ObjectProperty" && !p.computed ? literalKey(p.key) : null;
      const [fn, wrapped] = p.value?.type === "ArrayExpression" ? p.value.elements : [];
      const deps = hoisted(nodes, wrapped).node;
      if (id === null || !isFn(fn) || deps?.type !== "ObjectExpression") break;
      const map = {};
      for (const d of deps.properties) {
        const name = literalKey(d.key);
        if (name !== null) map[name] = d.value.type === "NumericLiteral" || d.value.type === "StringLiteral" ? String(d.value.value) : null;
      }
      found.push({ id, fn, deps: map });
    }
    if (found.length !== table.properties.length) continue;
    renameParams(ast, found.map((m) => m.fn), CJS_PARAMS);
    const ids = entries.elements.map((e) => e && literalKey(e)).filter((e) => e !== null);
    return {
      type: "browserify",
      modules: found.map((m) => ({ id: m.id, code: print(bodyStatements(m.fn)), deps: m.deps })),
      entry: ids.at(-1) ?? null,
    };
  }
  return null;
}

// ---------------------------------------------------------------- webpack

/** how a function uses `x[id](module, module.exports, require)` -> x */
function requiredTable(fn) {
  let name = null;
  walk(fn.body, (n) => {
    if (name || n.type !== "CallExpression") return;
    let target = n.callee;
    let args = n.arguments;
    if (target.type === "MemberExpression" && !target.computed && isId(target.property, "call")) {
      target = target.object;
      args = args.slice(1);
    }
    if (target.type !== "MemberExpression" || !target.computed || !isId(target.object) || !isId(target.property, fn.params[0]?.name)) return;
    // module, module.exports, require
    if (args.length === 3 && args[1].type === "MemberExpression" && (args[1].property.name === "exports" || args[1].property.value === "exports")) name = target.object.name;
  });
  return name;
}

/** ids written as `require(require.s = 3)` or `require(3)` */
function startIds(statements, requireName) {
  const marked = [];
  const plain = [];
  for (const s of statements) {
    walk(s, (n) => {
      if (n.type === "AssignmentExpression" && n.left.type === "MemberExpression" && isId(n.left.object, requireName) && isId(n.left.property, "s")) {
        const id = literalKey(n.right);
        if (id !== null && n.right.type !== "Identifier") marked.push(id);
      } else if (n.type === "CallExpression" && isId(n.callee, requireName) && n.arguments.length === 1 && /Literal$/.test(n.arguments[0].type)) {
        const id = literalKey(n.arguments[0]);
        if (id !== null) plain.push(id);
      }
    });
  }
  return marked.length ? marked : plain;
}

/** rename free-standing uses of the bootstrap's require function */
function renameRequire(ast, requireFn) {
  const from = requireFn.id.name;
  if (from === "__webpack_require__") return from;
  let taken = false;
  walk(ast.program, (n) => {
    if (isId(n, "__webpack_require__")) taken = true;
  });
  if (taken) return from;
  try {
    traverse(ast, {
      Scopable(path) {
        const binding = path.scope.getOwnBinding(from);
        if (binding?.path.node === requireFn) {
          path.scope.rename(from, "__webpack_require__");
          path.stop();
        }
      },
    });
  } catch {
    return from;
  }
  return requireFn.id.name;
}

/** webpack 4 and older: bootstrap function called with the module table */
function webpackClassic(ast, nodes) {
  for (const call of nodes.calls) {
    if (!isFn(call.callee) || call.callee.params.length < 1 || call.callee.body.type !== "BlockStatement") continue;
    const table = moduleTable(call.arguments[0]);
    const empty = call.arguments[0]?.type === "ArrayExpression" && !call.arguments[0].elements.length;
    if (!table && !empty) continue;
    const param = call.callee.params[0].name;
    let requireFn = null;
    walk(call.callee, (n) => {
      if (!requireFn && n.type === "FunctionDeclaration" && n.params.length === 1 && requiredTable(n) === param) requireFn = n;
    });
    if (!requireFn || !table) continue;
    const bootstrap = call.callee.body.body.filter((s) => s !== requireFn);
    const entry = startIds(bootstrap, requireFn.id.name).at(-1) ?? null;
    // before the modules get a parameter of that name
    renameRequire(ast, requireFn);
    renameParams(ast, table.map(([, fn]) => fn), WEBPACK_PARAMS);
    return {
      type: "webpack",
      modules: table.map(([id, fn]) => ({ id, code: print(bodyStatements(fn)) })),
      entry,
    };
  }
  return null;
}

/** webpack 5: `var modules = {...}; function require(id) {...}; <entry>` */
function webpackModern(ast, nodes) {
  for (const requireFn of nodes.functions) {
    if (requireFn.type !== "FunctionDeclaration" || requireFn.params.length !== 1) continue;
    const tableName = requiredTable(requireFn);
    if (!tableName) continue;
    let tableDecl = null;
    let table = null;
    for (const d of nodes.declarators) {
      if (!isId(d.id, tableName)) continue;
      table = moduleTable(d.init);
      if (table) {
        tableDecl = d;
        break;
      }
    }
    // the statement list holding the require function also holds the entry
    const block = nodes.parents.get(requireFn)?.body;
    if (!Array.isArray(block)) continue;
    const at = block.indexOf(requireFn);
    let requireName = requireFn.id.name;
    const runtime = (s) => {
      if (s === requireFn) return true;
      if (s.type === "VariableDeclaration") return s.declarations.every((d) => d === tableDecl || (isId(d.id) && (!d.init || (d.init.type === "ObjectExpression" && !d.init.properties.length))));
      // require.d = ..., (() => { require.r = ... })()
      let touches = false;
      let calls = false;
      walk(s, (n) => {
        if (n.type === "AssignmentExpression" && n.left.type === "MemberExpression" && isId(n.left.object, requireName) && !isId(n.left.property, "s")) touches = true;
        if (n.type === "CallExpression" && isId(n.callee, requireName)) calls = true;
      });
      return touches && !calls;
    };
    let entryStatements = block.slice(at + 1).filter((s) => !runtime(s));
    // the declarator may share its statement with entry-level variables
    entryStatements = entryStatements.map((s) => (s.type === "VariableDeclaration" ? { ...s, declarations: s.declarations.filter((d) => d !== tableDecl) } : s));
    if (!table && !entryStatements.length) continue;
    if (!table && !nodes.declarators.some((d) => isId(d.id, tableName))) continue;
    requireName = renameRequire(ast, requireFn);
    renameParams(ast, (table || []).map(([, fn]) => fn), WEBPACK_PARAMS);
    const modules = (table || []).map(([id, fn]) => ({ id, code: print(bodyStatements(fn)) }));
    const ids = startIds(entryStatements, requireName);
    let entry = null;
    // an entry that is just require(id) names a table module; otherwise it is inline
    const onlyStarts = entryStatements.every((s) => s.type === "ReturnStatement" || isStarter(s, requireName));
    if (onlyStarts && ids.length) entry = ids.at(-1);
    else if (entryStatements.length) {
      // unwrap the usual `(() => { ... })()` around the inline entry
      const inner = entryStatements.flatMap((s) => {
        const e = s.type === "ExpressionStatement" ? s.expression : null;
        const c = e?.type === "UnaryExpression" ? e.argument : e;
        return c?.type === "CallExpression" && isFn(c.callee) && !c.callee.params.length && !c.arguments.length && c.callee.body.type === "BlockStatement" ? c.callee.body.body : [s];
      });
      const kept = inner.filter((s) => !(s.type === "VariableDeclaration" && !s.declarations.length) && !(s.type === "VariableDeclaration" && s.declarations.every((d) => isId(d.id, "__webpack_exports__"))));
      entry = "entry";
      modules.push({ id: entry, code: print(kept) });
    }
    if (!modules.length) continue;
    return { type: "webpack", modules, entry };
  }
  return null;
}

/** require(1) / var x = require(1) / module.exports = require(1) */
function isStarter(s, requireName) {
  const isCall = (e) => {
    if (e?.type === "AssignmentExpression") return isCall(e.right);
    if (e?.type === "SequenceExpression") return e.expressions.every(isCall);
    return e?.type === "CallExpression" && isId(e.callee, requireName) && e.arguments.length === 1;
  };
  if (s.type === "ExpressionStatement") return isCall(s.expression);
  if (s.type === "VariableDeclaration") return s.declarations.every((d) => !d.init || isCall(d.init) || (d.init.type === "ObjectExpression" && !d.init.properties.length));
  return false;
}

/** JSONP / CommonJS chunks: modules only, no bootstrap */
function webpackChunk(ast, nodes) {
  let node = null;
  for (const call of nodes.calls) {
    const { callee, arguments: args } = call;
    const text = callee.type === "MemberExpression" && isId(callee.property, "push") ? generate(callee.object) : "";
    if (/webpack(Chunk|Jsonp)/i.test(text) && args[0]?.type === "ArrayExpression") node = args[0].elements[1];
    else if (isId(callee) && /webpackJsonp|webpackChunk/i.test(callee.name) && args[0]?.type === "ArrayExpression") node = args[1];
    if (node) break;
  }
  if (!node) {
    for (const s of ast.program.body) {
      const e = s.type === "ExpressionStatement" ? s.expression : null;
      if (e?.type === "AssignmentExpression" && e.left.type === "MemberExpression" && isId(e.left.object, "exports") && isId(e.left.property, "modules") && ast.program.body.some((o) => /^exports\.ids?\s*=/.test(o.type === "ExpressionStatement" ? generate(o) : ""))) node = e.right;
    }
  }
  const table = moduleTable(node);
  if (!table) return null;
  renameParams(ast, table.map(([, fn]) => fn), WEBPACK_PARAMS);
  return { type: "webpack-chunk", modules: table.map(([id, fn]) => ({ id, code: print(bodyStatements(fn)) })), entry: null };
}

// ---------------------------------------------------------------- esbuild

/** is `fn` esbuild's lazy wrapper helper: (cb, mod) => () => (... cb ...) */
function lazyHelper(init) {
  if (!isFn(init) || init.params.length > 3 || !init.params.length) return null;
  let inner = init.body;
  if (inner.type === "BlockStatement") {
    const ret = inner.body.find((s) => s.type === "ReturnStatement");
    inner = ret?.argument;
  }
  if (!isFn(inner) || inner.params.length) return null;
  const cb = init.params[0]?.name;
  let exportsShape = false;
  let usesCb = false;
  walk(inner, (n) => {
    if (n.type === "ObjectProperty" && literalKey(n.key) === "exports") exportsShape = true;
    if (isId(n, cb)) usesCb = true;
  });
  if (!usesCb) return null;
  return exportsShape ? "cjs" : "esm";
}

function esbuild(ast, nodes) {
  const body = ast.program.body.length === 1 ? unwrapIife(ast.program.body[0]) || ast.program.body : ast.program.body;
  const helpers = new Map();
  for (const s of body) {
    if (s.type !== "VariableDeclaration") continue;
    for (const d of s.declarations) {
      if (!isId(d.id)) continue;
      const kind = d.id.name === "__commonJS" ? "cjs" : d.id.name === "__esm" ? "esm" : lazyHelper(d.init);
      if (kind) helpers.set(d.id.name, kind);
    }
  }
  if (!helpers.size) return null;
  const found = [];
  const rest = [];
  const ids = new Set();
  const consumed = new Set(); // tables that only fed a wrapper
  const moduleOf = (d) => {
    const call = d.init;
    const kind = call?.type === "CallExpression" && isId(call.callee) ? helpers.get(call.callee.name) : null;
    if (!kind || !isId(d.id)) return null;
    const { node: arg, declarator } = hoisted(nodes, call.arguments[0]);
    let fn = null;
    let id = null;
    if (isFn(arg)) [fn, id] = [arg, d.id.name.replace(/^(require|init)_/, "")];
    else if (arg?.type === "ObjectExpression" && arg.properties.length === 1) {
      const p = arg.properties[0];
      fn = p.type === "ObjectMethod" ? p : p.value;
      id = literalKey(p.key);
    }
    if (!isFn(fn) || id === null) return null;
    if (ids.has(id)) id = `${id}#${d.id.name}`;
    ids.add(id);
    if (declarator) consumed.add(declarator);
    return { id, fn, kind, binding: d.id.name };
  };
  for (const s of body) {
    if (s.type !== "VariableDeclaration") {
      rest.push(s);
      continue;
    }
    const left = [];
    for (const d of s.declarations) {
      const m = moduleOf(d);
      if (m) found.push(m);
      else if (!(isId(d.id) && (helpers.has(d.id.name) || /^__(create|defProp|getOwnPropDesc|getOwnPropNames|getProtoOf|hasOwnProp|export|copyProps|toESM|toCommonJS|require|esm|commonJS)$/.test(d.id.name)))) left.push(d);
    }
    if (left.length) rest.push({ ...s, declarations: left });
  }
  if (!found.length) return null;
  const own = rest.flatMap((s) => {
    if (s.type !== "VariableDeclaration") return [s];
    const declarations = s.declarations.filter((d) => !consumed.has(d));
    return declarations.length ? [{ ...s, declarations }] : [];
  });
  renameParams(ast, found.filter((m) => m.kind === "cjs").map((m) => m.fn), ["exports", "module"]);
  // binding: the name other modules use to load this one
  const modules = found.map((m) => ({ id: m.id, code: print(bodyStatements(m.fn)), binding: m.binding }));
  const entry = own.length ? "entry" : null;
  if (entry) modules.push({ id: entry, code: print(own) });
  return { type: "esbuild", modules, entry };
}

/** the statements of `(() => { ... })();`, or null */
function unwrapIife(statement) {
  let e = statement.type === "ExpressionStatement" ? statement.expression : null;
  if (e?.type === "UnaryExpression") e = e.argument;
  if (e?.type !== "CallExpression" || e.arguments.length || !isFn(e.callee) || e.callee.params.length || e.callee.body.type !== "BlockStatement") return null;
  return e.callee.body.body;
}

// ------------------------------------------------------------------------

export function unpackBundle(code) {
  // cheap rejection: every supported format has one of these shapes
  if (typeof code !== "string" || !/exports|webpack|__esm|\.call\(|\{\}\s*,\s*\[/.test(code)) return null;
  let ast;
  try {
    ast = parse(code);
  } catch {
    return null;
  }
  const nodes = { calls: [], functions: [], declarators: [], parents: new Map() };
  walk(ast.program, (n, parent) => {
    if (n.type === "CallExpression") nodes.calls.push(n);
    else if (n.type === "VariableDeclarator") nodes.declarators.push(n);
    else if (n.type === "FunctionDeclaration") {
      nodes.functions.push(n);
      nodes.parents.set(n, parent);
    }
  });
  // one at a time: each may rename parameters only once it has matched
  return browserify(ast, nodes) || webpackClassic(ast, nodes) || webpackModern(ast, nodes) || webpackChunk(ast, nodes) || esbuild(ast, nodes);
}
