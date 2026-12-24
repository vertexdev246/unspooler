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

export function restoreForOf(root) {
  const uses = new Map();
  walk(root, (n) => { if (isId(n)) uses.set(n.name, (uses.get(n.name) ?? 0) + 1); });
  const declared = new Map();
  walk(root, (n) => { if (n.type === "VariableDeclarator" && !n.init && isId(n.id)) declared.set(n.id.name, n); });
  /** mentions other than a declaration without a value */
  const count = (name) => uses.get(name) - (declared.has(name) ? 1 : 0);
  const gone = new Set();

  lists(root, (list) => {
    for (let i = 0; i + 1 < list.length; i++) {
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
      const left = own ? t.variableDeclaration("var", [t.variableDeclarator(t.identifier(w.name))]) : t.identifier(w.name);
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

