/**
 * `for…of`, which compilers write out as a record that is one step ahead:
 *
 *   it = list[Symbol.iterator](); n = it.next();
 *   r = { it: it, done: !!n.done, value: n.value };
 *   while (!r.done) { x = r.value; n2 = r.it.next(); r.done = !!n2.done; r.value = n2.value; … }
 */
import * as t from "@babel/types";

const isId = (n, name) => n?.type === "Identifier" && (name === undefined || n.name === name);
const children = (n) => (t.VISITOR_KEYS[n.type] ?? []).flatMap((k) => (Array.isArray(n[k]) ? n[k] : [n[k]])).filter(Boolean);
function walk(n, f) { f(n); for (const c of children(n)) walk(c, f); }

/** `x = E` or `var x = E` */
function assigned(s) {
  if (s?.type === "VariableDeclaration" && s.declarations.length === 1 && isId(s.declarations[0].id) && s.declarations[0].init) return { name: s.declarations[0].id.name, value: s.declarations[0].init, declares: true };
  const e = s?.type === "ExpressionStatement" && s.expression;
  return e?.type === "AssignmentExpression" && e.operator === "=" ? { name: isId(e.left) ? e.left.name : null, target: e.left, value: e.right } : null;
}

const field = (n, key) => n?.type === "MemberExpression" && !n.computed && isId(n.property, key);
const nextOf = (n) => (n?.type === "CallExpression" && !n.arguments.length && field(n.callee, "next") ? n.callee.object : null);
const iterated = (n) => (n?.type === "CallExpression" && !n.arguments.length && n.callee.type === "MemberExpression" && n.callee.computed && field(n.callee.property, "iterator") && isId(n.callee.property.object, "Symbol") ? n.callee.object : null);
const isDone = (n, step) => n?.type === "UnaryExpression" && n.operator === "!" && n.argument.type === "UnaryExpression" && n.argument.operator === "!" && field(n.argument.argument, "done") && isId(n.argument.argument.object, step);
const isValue = (n, step) => field(n, "value") && isId(n.object, step);

function lists(n, f) {
  for (const c of children(n)) lists(c, f);
  if (n.type === "BlockStatement" || n.type === "Program") f(n.body);
  if (n.type === "SwitchCase") f(n.consequent);
}

const isNumber = (n, value) => n?.type === "NumericLiteral" && n.value === value;
const loopOf = (s) => (s?.type === "LabeledStatement" ? s.body : s);
/** `if (T) break;` -> T */
function exitTest(s) {
  const out = s?.type === "IfStatement" && !s.alternate && (s.consequent.type === "BlockStatement" ? s.consequent.body : [s.consequent]);
  return out && out.length === 1 && out[0].type === "BreakStatement" && !out[0].label ? s.test : null;
}

/** the call that lists what `for (k in o)` visits -> `o` */
function keysOf(n) {
  if (n?.type !== "CallExpression" || n.arguments.length !== 1 || n.callee.type !== "FunctionExpression") return null;
  const b = n.callee.body.body;
  return b.length === 3 && b[1].type === "ForInStatement" && b[2].type === "ReturnStatement" && isId(b[2].argument, "k") ? n.arguments[0] : null;
}

const countIn = (n, name) => { let c = 0; walk(n, (x) => { if (isId(x, name)) c++; }); return c; };

/** replace `loop`, whose variable is `name`, and let go of the names only the protocol used */
function finish(ctx, list, at, { source, name, body, dead }) {
  const { root, declared, count, gone } = ctx;
  const loop = loopOf(list[at]);
  // `for (var a of …) { b = a; … }`
  const copy = assigned(body[0]);
  if (copy?.name && isId(copy.value, name) && count(name) === 2 && !copy.declares) { dead.push(name); name = copy.name; body = body.slice(1); }
  const own = declared.has(name) && !outside(root, loop, name, declared.get(name));
  if (own) gone.add(name);
  for (const x of dead) gone.add(x);
  // functions made in the loop each see their own round's value
  let shared = false;
  walk(loop, (n) => { if (t.isFunction(n) && countIn(n, name)) shared = true; });
  const left = own ? t.variableDeclaration(shared ? "let" : "var", [t.variableDeclarator(t.identifier(name))]) : t.identifier(name);
  const keys = keysOf(source);
  const made = keys ? t.forInStatement(left, keys, t.blockStatement(body)) : t.forOfStatement(left, source, t.blockStatement(body));
  if (list[at].type === "LabeledStatement") list[at].body = made; else list[at] = made;
}

/** nothing between the set-up and the loop can tell that the set-up moved */
const quiet = (stmts) => stmts.every((s) => { const a = assigned(s); return a?.name && !/Call|New|Await|Assignment|Update/.test(kinds(a.value)); });

/** the protocol as the language defines it: `for (;;) { r = it.next(); if (r.done) break; x = r.value; … }` */
function plainIteration(ctx, list, i) {
  const { count } = ctx;
  const it = assigned(list[i]);
  const source = it?.name && iterated(it.value);
  if (!source) return;
  const at = list.findIndex((s, j) => j > i && loopOf(s).type === "ForStatement");
  if (at < 0) return;
  const between = list.slice(i + 1, at);
  const nextAt = between.findIndex((s) => { const a = assigned(s); return a?.name && field(a.value, "next") && isId(a.value.object, it.name); });
  const next = nextAt < 0 ? null : assigned(between[nextAt]);
  if (!quiet(between)) return;
  const loop = loopOf(list[at]);
  if (loop.init || loop.test || loop.update || loop.body.type !== "BlockStatement") return;
  const body = loop.body.body;
  const step = assigned(body[0]);
  const c = step?.value;
  if (!step?.name || c.type !== "CallExpression" || c.callee.type !== "MemberExpression") return;
  const viaCall = next && field(c.callee, "call") && isId(c.callee.object, next.name) && c.arguments.length === 1 && isId(c.arguments[0], it.name);
  if (!viaCall && !isId(nextOf(c), it.name)) return;
  const test = exitTest(body[1]);
  if (!field(test, "done") || !isId(test.object, step.name)) return;
  const x = assigned(body[2]);
  if (!x?.name || x.declares || !isValue(x.value, step.name) || count(step.name) !== 3 || (next && count(next.name) !== (viaCall ? 2 : 1))) return;
  // leaving early: `c = it.return; if (c != null) c.call(it);`
  const closing = [];
  lists(loop, (l) => l.forEach((s, j) => {
    const a = assigned(s), g = l[j + 1];
    if (!a?.name || !field(a.value, "return") || !isId(a.value.object, it.name) || g?.type !== "IfStatement" || g.alternate) return;
    const inner = g.consequent.type === "BlockStatement" ? g.consequent.body : [g.consequent];
    const call = inner.length === 1 && inner[0].type === "ExpressionStatement" && inner[0].expression;
    if (!(g.test.type === "BinaryExpression" && g.test.operator === "!=" && isId(g.test.left, a.name) && g.test.right.type === "NullLiteral")) return;
    if (!call || call.type !== "CallExpression" || !field(call.callee, "call") || !isId(call.callee.object, a.name) || !isId(call.arguments[0], it.name)) return;
    closing.push({ l, s, name: a.name });
  }));
  if (count(it.name) !== 2 + (next ? 1 : 0) + 2 * closing.length) return;
  for (const { l, s } of closing) l.splice(l.indexOf(s), 2);
  const dead = [it.name, step.name, ...(next ? [next.name] : []), ...closing.map((q) => q.name)];
  finish(ctx, list, at, { source, name: x.name, body: body.slice(3), dead });
  if (next) list.splice(i + 1 + nextAt, 1);
  list.splice(i, 1);
}

/** a list of keys with a position: `for (;;) { if (r.at >= r.keys.length) break; x = r.keys[r.at++]; … }`, one operation at a time */
function keyRecord(ctx, list, i) {
  const { count } = ctx;
  const rec = assigned(list[i]);
  const props = rec?.name && rec.value.type === "ObjectExpression" && rec.value.properties;
  if (!props || props.length !== 2 || !props.every((p) => p.type === "ObjectProperty" && isId(p.key))) return;
  const kList = props.find((p) => keysOf(p.value)), kAt = props.find((p) => isNumber(p.value, 0));
  if (!kList || !kAt) return;
  const loop = loopOf(list[i + 1]);
  if (loop?.type !== "ForStatement" || loop.init || loop.test || loop.update || loop.body.type !== "BlockStatement") return;
  let body = loop.body.body;
  const dead = [rec.name];
  // the record may be copied at the start of a round and back at the end
  let name = rec.name;
  let uses = 1;
  const copy = assigned(body[0]), back = assigned(body.at(-1));
  if (copy?.name && isId(copy.value, rec.name)) {
    if (!(back?.name === rec.name && isId(back.value, copy.name)) || count(rec.name) !== 3 || jumps(loop.body)) return;
    name = copy.name;
    uses = 2;
    dead.push(name);
    body = body.slice(1, -1);
  }
  const of = (n, k) => field(n, k.key.name) && isId(n.object, name);
  const test = exitTest(body[0]);
  if (!(test?.type === "BinaryExpression" && test.operator === ">=" && of(test.left, kAt) && field(test.right, "length") && of(test.right.object, kList))) return;
  const [keys, pos, move, x] = body.slice(1, 5).map(assigned);
  if (!keys?.name || !of(keys.value, kList) || !pos?.name || !of(pos.value, kAt) || !x?.name || x.declares) return;
  const number = (n) => (n?.type === "UnaryExpression" && n.operator === "+" ? n.argument : n);
  if (!of(move?.target, kAt) || !(move.value.type === "BinaryExpression" && move.value.operator === "+" && isId(number(move.value.left), pos.name) && isNumber(move.value.right, 1))) return;
  if (!(x.value.type === "MemberExpression" && x.value.computed && isId(x.value.object, keys.name) && isId(number(x.value.property), pos.name))) return;
  if (count(keys.name) !== 2 || count(pos.name) !== 3 || count(name) !== uses + 5) return;
  finish(ctx, list, i + 1, { source: kList.value, name: x.name, body: body.slice(5), dead: [...dead, keys.name, pos.name] });
  list.splice(i, 1);
}

/** does `continue` appear in here? */
function jumps(n) { return /ContinueStatement/.test(kinds(n)); }

export function restoreForOf(root) {
  const uses = new Map();
  walk(root, (n) => { if (isId(n)) uses.set(n.name, (uses.get(n.name) ?? 0) + 1); });
  const declared = new Map();
  walk(root, (n) => { if (n.type === "VariableDeclarator" && !n.init && isId(n.id)) declared.set(n.id.name, n); });
  /** mentions other than a declaration without a value */
  const count = (name) => uses.get(name) - (declared.has(name) ? 1 : 0);
  const gone = new Set();

  lists(root, (list) => {
    const ctx = { root, declared, count, gone };
    for (let i = 0; i + 1 < list.length; i++) {
      plainIteration(ctx, list, i);
      keyRecord(ctx, list, i);
      const it = assigned(list[i]);
      const source = it?.name && iterated(it.value);
      if (!source) continue;
      const step = assigned(list[i + 1]);
      if (!step?.name || !isId(nextOf(step.value), it.name)) continue;
      const rec = assigned(list[i + 2]);
      if (!rec?.name || rec.value.type !== "ObjectExpression" || rec.value.properties.length !== 3) continue;
      const key = (test) => rec.value.properties.find((p) => p.type === "ObjectProperty" && !p.computed && isId(p.key) && test(p.value))?.key.name;
      const kIt = key((v) => isId(v, it.name)), kDone = key((v) => isDone(v, step.name)), kValue = key((v) => isValue(v, step.name));
      if (!kIt || !kDone || !kValue || count(it.name) !== 3 || count(step.name) !== 3 || count(rec.name) !== 6) continue;
      const of = (n, k) => field(n, k) && isId(n.object, rec.name);
      const at = list.findIndex((s, j) => j > i + 2 && /^(For|While)Statement$/.test((s.type === "LabeledStatement" ? s.body : s).type));
      if (at < 0 || !list.slice(i + 3, at).every((s) => { const a = assigned(s); return a?.name && !/Call|New|Await|Assignment|Update/.test(kinds(a.value)); })) continue;
      const loop = list[at].type === "LabeledStatement" ? list[at].body : list[at];
      if (loop.type !== "WhileStatement" && (loop.init || loop.test || loop.update) || loop.body.type !== "BlockStatement") continue;
      const body = loop.body.body;
      let from = 0;
      if (loop.type === "WhileStatement") {
        if (!(loop.test.type === "UnaryExpression" && loop.test.operator === "!" && of(loop.test.argument, kDone))) continue;
      } else {
        const s = body[0];
        const out = s?.type === "IfStatement" && !s.alternate && of(s.test, kDone) && (s.consequent.type === "BlockStatement" ? s.consequent.body : [s.consequent]);
        if (!out || out.length !== 1 || out[0].type !== "BreakStatement" || out[0].label) continue;
        from = 1;
      }
      const [w, n, d, v] = body.slice(from, from + 4).map(assigned);
      if (!w?.name || !of(w.value, kValue) || !n?.name || !of(nextOf(n.value), kIt) || count(n.name) !== 3) continue;
      if (!of(d?.target, kDone) || !isDone(d.value, n.name) || !of(v?.target, kValue) || !isValue(v.value, n.name)) continue;
      const own = w.declares || declared.has(w.name) && !outside(root, loop, w.name, declared.get(w.name));
      if (own) gone.add(w.name);
      for (const x of [it, step, rec, n]) gone.add(x.name);
      // functions made in the loop each see their own round's value
  let shared = false;
  walk(loop, (n) => { if (t.isFunction(n) && countIn(n, name)) shared = true; });
  const left = own ? t.variableDeclaration(shared ? "let" : "var", [t.variableDeclarator(t.identifier(w.name))]) : t.identifier(w.name);
      const made = t.forOfStatement(left, source, t.blockStatement(body.slice(from + 4)));
      if (list[at].type === "LabeledStatement") list[at].body = made; else list[at] = made;
      list.splice(i, 3);
    }
  });
  if (!gone.size) return;
  lists(root, (list) => {
    for (let i = 0; i < list.length; i++) {
      const s = list[i];
      if (s.type !== "VariableDeclaration") continue;
      s.declarations = s.declarations.filter((d) => d.init || !isId(d.id) || !gone.has(d.id.name) || d !== declared.get(d.id.name));
      if (!s.declarations.length) list.splice(i--, 1);
    }
  });
}

function kinds(n) { const out = []; walk(n, (x) => out.push(x.type)); return out.join(); }

/** is `name` mentioned anywhere but in `loop`? */
function outside(root, loop, name, declaration) {
  let hit = false;
  const visit = (n) => {
    if (n === loop || n === declaration || hit) return;
    if (isId(n, name)) { hit = true; return; }
    children(n).forEach(visit);
  };
  visit(root);
  return hit;
}

/**
 * `L: { for (;;) { …break L… break; } …return x; }`: what follows the loop
 * moves to the one `break` that leads there, so that the loop has one way out.
 */
export function foldExits(root) {
  lists(root, (list) => {
    list.forEach((s, i) => {
      if (s.type !== "LabeledStatement" || s.body.type !== "BlockStatement") return;
      const [loop, ...tail] = s.body.body;
      if (!loop || !/^(For|While|ForOf)Statement$/.test(loop.type) || loop.test || !tail.length || !/^(Return|Throw)Statement$/.test(tail.at(-1).type)) return;
      const plain = [], labelled = [];
      let other = false;
      const visit = (n, inner, holder) => {
        if (n.type === "BreakStatement") {
          if (n.label ? n.label.name === s.label.name : !inner) (n.label ? labelled : plain).push({ n, inner, holder });
          return;
        }
        if (t.isFunction(n)) return;
        const deeper = inner || (n !== loop && /^(For|ForIn|ForOf|While|DoWhile|Switch)Statement$/.test(n.type));
        for (const c of children(n)) visit(c, deeper, n);
      };
      visit(loop, false, s);
      for (const x of tail) walk(x, (n) => { if (n.type === "BreakStatement") other = true; });
      if (other || plain.length !== 1 || !labelled.length || labelled.some((b) => b.inner) || plain[0].holder.type !== "BlockStatement") return;
      const { n, holder } = plain[0];
      holder.body.splice(holder.body.indexOf(n), 1, ...tail);
      for (const b of labelled) b.n.label = null;
      list[i] = loop;
    });
  });
}

