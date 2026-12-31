/**
 * Guards: parts of a program that watch over it (is a debugger open, were
 * builtins replaced, how long did this take) and have nothing to do with what
 * it is for. They are told apart from the program by leaving them out: if all
 * the sandbox then misses is timers, probes and network pings, and the rest of
 * the program shares nothing with them but alarm flags, they were guards.
 */
import { t, generate, programPath } from "./ast.mjs";

/** what a guard is interested in; without any of this it is not one */
const WATCHES = /\bdebugger\b|native code|\bouterWidth\b|\bperformance\b|\bDate\s*\.\s*now\b|\bgetTime\b|\bcurrentScript\b|\bdevtools?\b|\bwebdriver\b|\bprototype\s*\.\s*(call|apply|toString)\b|\b[!=]==?\s*\d{4,}/i;
/** what the sandbox sees of a guard at work */
const TRACES = /^(set(Timeout|Interval)\(fn\b|console\.(log|debug|dir|table|clear|warn|error)\((\{\}|\[function\]|\{"\w+":\[(function|host)\]\})?\)$)/;
const PINGS = /^(fetch(\(|\()|new XMLHttpRequest|XMLHttpRequest\.|console\.\w+\((\{.*\}|\[\w+\])\)$)/;

const literal = (n) => t.isBooleanLiteral(n) || t.isNumericLiteral(n) || t.isNullLiteral(n) || (t.isUnaryExpression(n, { operator: "!" }) && t.isNumericLiteral(n.argument));

/** the function of `(function () { … })();`, or null */
function calledOnce(p) {
  if (!p.isExpressionStatement()) return null;
  let e = p.get("expression");
  if (e.isUnaryExpression()) e = e.get("argument");
  if (!e.isCallExpression() || e.node.arguments.length) return null;
  const f = e.get("callee");
  return f.isFunction() && !f.node.params.length && !f.node.generator ? f : null;
}

/** is every event of `after` also in `before`, in that order? returns what is missing */
function missing(before, after) {
  const gone = [];
  let i = 0;
  for (const e of before) {
    if (e === after[i]) i++;
    else gone.push(e);
  }
  return i === after.length ? gone : null;
}

/** outer variables a guard writes: only constants, and nobody else writes them */
function alarms(p, f) {
  const flags = new Map();
  let ok = true;
  f.traverse({
    "AssignmentExpression|UpdateExpression"(q) {
      const target = q.node.left ?? q.node.argument;
      for (const name of Object.keys(t.getBindingIdentifiers(target, false, true))) {
        const b = q.scope.getBinding(name);
        if (b && b.path.findParent((x) => x === f)) continue;
        const plain = b && t.isIdentifier(target) && q.isAssignmentExpression({ operator: "=" }) && literal(q.node.right);
        if (plain && b.path.isVariableDeclarator() && literal(b.path.node.init) && b.constantViolations.every((w) => w.findParent((x) => x === p))) flags.set(b, b.path.node.init);
        else (ok = false), q.stop();
      }
      // changing something the program can see
      if (t.isMemberExpression(target)) {
        let o = target;
        while (t.isMemberExpression(o)) o = o.object;
        const b = t.isIdentifier(o) ? q.scope.getBinding(o.name) : null;
        if (b && !b.path.findParent((x) => x === f)) (ok = false), q.stop();
      }
    },
  });
  return ok ? flags : null;
}

export function removeGuards(ast, { evidence, run, notes }) {
  if (!evidence) return null;
  const code = generate(ast);
  if (!WATCHES.test(code)) return null;
  const root = programPath(ast, true);
  const found = [];
  root.traverse({
    ExpressionStatement(p) {
      const f = calledOnce(p);
      if (!f || !Array.isArray(p.container) || p.container.length < 2 || !WATCHES.test(generate(p.node, { comments: false }))) return;
      const flags = alarms(p, f);
      if (flags) found.push({ p, flags });
      p.skip();
    },
  });
  if (!found.length) return null;
  let before = run(code);
  if (before.timedOut || before.error?.name === "SyntaxError") return null;
  let count = 0;
  const pings = [];
  for (const { p, flags } of found.slice(0, 12)) {
    const { node } = p;
    const at = p.container.indexOf(node);
    const list = p.container;
    if (at < 0) continue;
    const traps = (generate(node, { comments: false }).match(/\bdebugger\b/g) || []).length;
    const undo = [];
    list[at] = t.emptyStatement();
    undo.push(() => (list[at] = node));
    for (const [b, value] of flags)
      for (const ref of b.referencePaths) {
        if (ref.findParent((x) => x === p)) continue;
        const { container, key, node: old, parent } = ref;
        if (t.isObjectProperty(parent, { shorthand: true })) parent.shorthand = false;
        container[key] = t.cloneNode(value);
        undo.push(() => (container[key] = old));
      }
    const after = run(generate(ast));
    const gone = after.timedOut || (after.error && !before.error) ? null : missing(before.events, after.events);
    if (!gone || !gone.every((e) => TRACES.test(e) || (traps > 2 && PINGS.test(e)))) {
      undo.reverse().forEach((f) => f());
      continue;
    }
    pings.push(...gone.filter((e) => /^(fetch|new XML)/.test(e)));
    before = after;
    count++;
  }
  if (!count) return null;
  if (pings.length) notes.push(`a guard that was removed also contacted ${[...new Set(pings)].slice(0, 3).join(", ")}`);
  return { title: "Remove guards", why: `${count} part(s) of the program only watch for debuggers, replaced builtins or lost time; without them it does the same in the sandbox` };
}
