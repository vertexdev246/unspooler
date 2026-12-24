/**
 * Undoes control-flow flattening in general: a loop around a `switch` whose
 * state variable only ever holds constants is a control-flow graph written
 * down as data. Each state becomes a block, however its number is computed
 * (`s = 4 * 9 + 1`, `s++`, `s = test ? 3 : 8`, `switch (s * 17 % 101)`), and
 * the graph is written back with `if` and `while`.
 */
import { t, programPath } from "./ast.mjs";
import { structure, cleanList, StructureError } from "../vm/structure.mjs";

const MAX_STATES = 4000;

/** the code is not a machine this module understands */
export class NotAMachine extends Error {}
const bail = (why) => { throw new NotAMachine(why); };

const BINARY = {
  "+": (a, b) => a + b, "-": (a, b) => a - b, "*": (a, b) => a * b, "/": (a, b) => a / b, "%": (a, b) => a % b, "**": (a, b) => a ** b,
  "&": (a, b) => a & b, "|": (a, b) => a | b, "^": (a, b) => a ^ b, "<<": (a, b) => a << b, ">>": (a, b) => a >> b, ">>>": (a, b) => a >>> b,
  "<": (a, b) => a < b, "<=": (a, b) => a <= b, ">": (a, b) => a > b, ">=": (a, b) => a >= b,
  "==": (a, b) => a == b, "!=": (a, b) => a != b, "===": (a, b) => a === b, "!==": (a, b) => a !== b, // eslint-disable-line eqeqeq
};
const UNARY = { "-": (a) => -a, "+": (a) => +a, "~": (a) => ~a, "!": (a) => !a };

/** the value of an expression made of literals and the state, or undefined */
export function evaluate(n, name, state) {
  switch (n?.type) {
    case "NumericLiteral": case "StringLiteral": case "BooleanLiteral": return n.value;
    case "NullLiteral": return null;
    case "Identifier": return n.name === name ? state : undefined;
    case "ParenthesizedExpression": return evaluate(n.expression, name, state);
    case "UnaryExpression": {
      const v = UNARY[n.operator] ? evaluate(n.argument, name, state) : undefined;
      return v === undefined ? undefined : UNARY[n.operator](v);
    }
    case "BinaryExpression": {
      const a = evaluate(n.left, name, state), b = a === undefined ? undefined : evaluate(n.right, name, state);
      return b === undefined || !BINARY[n.operator] ? undefined : BINARY[n.operator](a, b);
    }
    default: return undefined;
  }
}

const children = (n, f) => {
  for (const k of t.VISITOR_KEYS[n.type] ?? []) for (const c of [].concat(n[k])) if (c) f(c);
};

const writes = (n, name) => (n.type === "AssignmentExpression" && n.left.type === "Identifier" && n.left.name === name) || (n.type === "UpdateExpression" && n.argument.type === "Identifier" && n.argument.name === name);

/** does a statement set the state, or jump to the dispatcher? */
function touches(node, name) {
  let hit = false;
  const visit = (n, inLoop, inSwitch) => {
    if (hit || t.isFunction(n)) return;
    if (writes(n, name)) return void (hit = true);
    if (n.type === "BreakStatement" && !n.label && !inLoop && !inSwitch) return void (hit = true);
    if (n.type === "ContinueStatement" && !n.label && !inLoop) return void (hit = true);
    inLoop ||= t.isLoop(n);
    inSwitch ||= n.type === "SwitchStatement";
    children(n, (c) => visit(c, inLoop, inSwitch));
  };
  visit(node, false, false);
  return hit;
}

const listOf = (s) => (!s ? [] : s.type === "BlockStatement" ? s.body : [s]);
const isLexical = (s) => (s.type === "VariableDeclaration" && s.kind !== "var") || s.type === "ClassDeclaration";

let blockIds = 0;
/** stands in for code that is not to be looked into */
const mark = (id) => ({ type: "Identifier", name: "@" + id });

/**
 * The statements a machine runs.
 *
 * @param {object} m
 * @param {string} m.name the state variable
 * @param {*} m.start its value on entry
 * @param {object[]} m.body statements of one round, one of them the `switch`
 * @param {?object} m.test condition of the loop
 * @param {?object} m.update what a `for` does after each round
 * @returns {{stmts: object[], states: number, functions: object[]}}
 */
export function runMachine({ name, start, body, test = null, update = null }) {
  const blocks = new Map();
  const dispatch = new Map(); // state -> block
  const pending = [];
  const functions = new Set();
  const hoisted = [];
  const block = () => {
    const b = { id: ++blockIds, stmts: [], term: null, stack: [] };
    blocks.set(b.id, b);
    return b;
  };
  let exit = null;
  const EXIT = mark("exit");
  const leave = () => {
    if (!exit) { exit = block(); exit.term = { t: "ret", val: EXIT }; }
    return exit.id;
  };
  const enter = (state) => {
    if (state === undefined) bail("the next state is not a constant");
    const key = typeof state + state;
    if (!dispatch.has(key)) {
      if (dispatch.size >= MAX_STATES) bail("too many states");
      const b = block();
      dispatch.set(key, b.id);
      pending.push([b, state]);
    }
    return dispatch.get(key);
  };

  /** paths that carry on, merged where they agree about the state */
  const merge = (ends) => {
    if (ends.length < 2) return ends;
    const by = new Map();
    for (const e of ends) (by.get(e.state) ?? by.set(e.state, []).get(e.state)).push(e);
    return [...by].map(([state, list]) => {
      if (list.length === 1) return list[0];
      const b = block();
      for (const e of list) e.b.term = { t: "goto", to: b.id };
      return { b, state };
    });
  };

  const assign = (e, at) => {
    const { b, state } = at;
    if (e.type === "UpdateExpression") return typeof state === "number" ? [{ b, state: e.operator === "++" ? state + 1 : state - 1 }] : bail("unknown state");
    const set = (rhs, b) => {
      if (rhs.type === "ConditionalExpression") {
        const known = evaluate(rhs.test, name, state);
        if (known !== undefined) return set(known ? rhs.consequent : rhs.alternate, b);
        const yes = block(), no = block();
        b.term = { t: "if", c: rhs.test, yes: yes.id, no: no.id };
        return [...set(rhs.consequent, yes), ...set(rhs.alternate, no)];
      }
      let v = evaluate(rhs, name, state);
      if (e.operator !== "=") {
        const op = BINARY[e.operator.slice(0, -1)];
        v = v === undefined || state === undefined || !op ? undefined : op(state, v);
      }
      if (v === undefined) bail("the state is computed at run time");
      return [{ b, state: v }];
    };
    return set(e.right, b);
  };

  /** run `list` from `at`; the paths that get to its end are returned */
  const run = (list, at, jumps) => {
    let ends = [at];
    for (let i = 0; i < list.length && ends.length; i++) {
      const s = list[i];
      if (s.type === "FunctionDeclaration") { functions.add(s); continue; }
      if (s.type === "EmptyStatement") continue;
      const next = [];
      for (const end of merge(ends)) next.push(...step(s, end, jumps, list, i));
      ends = next;
    }
    return ends;
  };

  const step = (s, at, jumps, list, i) => {
    const { b, state } = at;
    switch (s.type) {
      case "ReturnStatement": b.term = { t: "ret", val: s.argument ?? undefined }; return [];
      case "ThrowStatement": b.term = { t: "thr", val: s.argument }; return [];
      case "BreakStatement": if (!s.label) { jumps.break.push(at); return []; } break;
      case "ContinueStatement": if (!s.label) { jumps.continue.push(at); return []; } break;
    }
    if (!touches(s, name)) {
      if (isLexical(s) && list.slice(i + 1).some((x) => x.type === "IfStatement" && touches(x, name))) {
        if (s.type !== "VariableDeclaration" || s.declarations.some((d) => d.id.type !== "Identifier")) bail("a declaration spans several blocks");
        for (const d of s.declarations) {
          hoisted.push(d.id.name);
          b.stmts.push(t.expressionStatement(t.assignmentExpression("=", t.identifier(d.id.name), d.init ?? t.unaryExpression("void", t.numericLiteral(0)))));
        }
      } else b.stmts.push(s);
      return [at];
    }
    if (s.type === "ExpressionStatement") {
      const e = s.expression;
      if (writes(e, name)) return assign(e, at);
      if (e.type === "SequenceExpression") return run(e.expressions.map((x) => t.expressionStatement(x)), at, jumps);
    }
    if (s.type === "BlockStatement") {
      if (s.body.some((x) => isLexical(x))) bail("a declaration spans several blocks");
      return run(s.body, at, jumps);
    }
    if (s.type === "IfStatement") {
      const known = evaluate(s.test, name, state);
      if (known !== undefined) return run(listOf(known ? s.consequent : s.alternate), at, jumps);
      const yes = block(), no = block();
      b.term = { t: "if", c: s.test, yes: yes.id, no: no.id };
      return [...run(listOf(s.consequent), { b: yes, state }, jumps), ...run(listOf(s.alternate), { b: no, state }, jumps)];
    }
    return bail(`the state changes inside a ${s.type}`);
  };

  const round = (b, state) => {
    if (test) {
      const go = evaluate(test, name, state);
      if (go === undefined) bail("the loop does not depend on the state alone");
      if (!go) { b.term = { t: "goto", to: leave() }; return; }
    }
    let ends = [{ b, state }];
    const loop = { break: [], continue: [] };
    for (const s of body) {
      const next = [];
      for (const at of merge(ends)) {
        if (s.type !== "SwitchStatement") { next.push(...run([s], at, loop)); continue; }
        const v = evaluate(s.discriminant, name, at.state);
        if (v === undefined) bail("the switch does not depend on the state alone");
        let hit = -1;
        for (let i = 0; i < s.cases.length && hit < 0; i++) {
          if (!s.cases[i].test) continue;
          const c = evaluate(s.cases[i].test, name, at.state);
          if (c === undefined) bail("a case is not a constant");
          if (c === v) hit = i;
        }
        if (hit < 0) hit = s.cases.findIndex((c) => !c.test);
        if (hit < 0) { next.push(at); continue; }
        const inner = { break: next, continue: loop.continue };
        next.push(...run(s.cases.slice(hit).flatMap((c) => c.consequent), at, inner));
      }
      ends = next;
    }
    for (const at of merge(loop.break)) at.b.term = { t: "goto", to: leave() };
    for (const at of merge([...ends, ...loop.continue])) {
      let state = at.state;
      if (update) {
        if (!writes(update, name)) at.b.stmts.push(t.expressionStatement(update));
        else [{ state }] = assign(update, at);
      }
      at.b.term = { t: "goto", to: enter(state) };
    }
    // functions of a `switch` exist in every state
    for (const s of body) if (s.type === "SwitchStatement") for (const c of s.cases) for (const f of c.consequent) if (f.type === "FunctionDeclaration") functions.add(f);
  };

  const entry = enter(start);
  while (pending.length) round(...pending.pop());

  // blocks that do nothing but go on
  const skip = (id, seen = new Set()) => {
    const b = blocks.get(id);
    if (b.stmts.length || b.term.t !== "goto" || seen.has(id)) return id;
    seen.add(id);
    return skip(b.term.to, seen);
  };
  for (const b of blocks.values()) {
    if (b.term.t === "goto") b.term.to = skip(b.term.to);
    else if (b.term.t === "if") { b.term.yes = skip(b.term.yes); b.term.no = skip(b.term.no); }
  }

  // the statements themselves stay out of the way of the restructuring
  const held = [];
  const uses = new Map();
  const own = (n) => {
    const k = uses.get(n) ?? 0;
    uses.set(n, k + 1);
    if (k && isLexical(n)) bail("a declaration would be repeated");
    return k ? t.cloneNode(n, true) : n;
  };
  let out = structure({ cfg: { blocks, entry: skip(entry) } }, {
    statement: (s) => { held.push(own(s)); return t.expressionStatement(mark(held.length - 1)); },
    expr: (e) => (e === EXIT ? e : own(e)),
  });
  const label = "L" + ++blockIds;
  const each = (list) => {
    for (let i = 0; i < list.length; i++) {
      const s = list[i];
      if (s.type === "ReturnStatement" && s.argument === EXIT) list[i] = t.breakStatement(t.identifier(label));
      else nested(s, each);
    }
    return list;
  };
  if (exit) out = [t.labeledStatement(t.identifier(label), t.blockStatement(each(out)))];
  out = cleanList(cleanList(out));
  const release = (list) => {
    for (let i = 0; i < list.length; i++) {
      const s = list[i];
      const id = s.type === "ExpressionStatement" && s.expression.type === "Identifier" ? s.expression.name : "";
      if (id[0] === "@") list[i] = held[+id.slice(1)];
      else {
        if (s.type === "ForStatement" && !s.init && !s.test && !s.update) list[i] = t.whileStatement(t.booleanLiteral(true), s.body);
        nested(list[i], release);
      }
    }
    return list;
  };
  release(out);
  if (hoisted.length) out.unshift(t.variableDeclaration("let", [...new Set(hoisted)].map((n) => t.variableDeclarator(t.identifier(n)))));
  return { stmts: out, functions: [...functions], states: dispatch.size };
}

/** the statement lists directly inside a statement made by `structure` */
function nested(s, f) {
  switch (s?.type) {
    case "BlockStatement": f(s.body); break;
    case "IfStatement":
      nested(s.consequent, f);
      nested(s.alternate, f);
      break;
    case "LabeledStatement": case "WhileStatement": case "ForStatement": nested(s.body, f); break;
  }
}

/** the last constant given to the variable before `list[at]`, if nothing in between uses it */
function initial(list, at, binding, loop) {
  const name = binding.identifier.name;
  const outside = binding.constantViolations.filter((p) => !p.find((q) => q.node === loop));
  const decl = binding.path;
  if (outside.length === 0) {
    if (!decl.isVariableDeclarator() || !decl.node.init) return null;
    const value = evaluate(decl.node.init, null);
    // the declaration has to be passed on the way here, every time
    if (value === undefined || !list.includes(decl.parent) || list.indexOf(decl.parent) > at) return null;
    return { value, remove: [decl] };
  }
  if (outside.length !== 1) return null;
  const [w] = outside;
  if (!w.isAssignmentExpression({ operator: "=" }) || !w.parentPath.isExpressionStatement()) return null;
  const k = list.indexOf(w.parent);
  if (k < 0 || k > at) return null;
  const value = evaluate(w.node.right, null);
  if (value === undefined || (decl.isVariableDeclarator() && decl.node.init && list.indexOf(decl.parent) > k)) return null;
  if (w.node.left.name !== name) return null;
  return { value, remove: [w.parentPath, decl] };
}

/** take a statement or a declarator out of the program, wherever its list is now */
function drop(p, list) {
  if (p.isVariableDeclarator()) {
    const d = p.parent;
    d.declarations = d.declarations.filter((x) => x !== p.node);
    if (d.declarations.length) return;
    p = p.parentPath;
  }
  for (const l of [list, p.container]) if (Array.isArray(l) && l.includes(p.node)) l.splice(l.indexOf(p.node), 1);
}

/** one round over the program: machines that are not part of each other */
function sweep(ast, seen) {
  const count = { machines: 0, states: 0 };
  programPath(ast, true).traverse({
    "WhileStatement|ForStatement"(p) {
      const loop = p.node;
      const body = listOf(loop.body);
      if (seen.has(loop) || !Array.isArray(p.container) || loop.init || body.filter((s) => s.type === "SwitchStatement").length !== 1) return;
      const sw = body.find((s) => s.type === "SwitchStatement");
      let name = null, several = false;
      t.traverseFast(sw.discriminant, (n) => {
        if (n.type !== "Identifier") return;
        if (name && name !== n.name) several = true;
        name = n.name;
      });
      const binding = !several && name ? p.scope.getBinding(name) : null;
      if (!binding || binding.kind === "param") return;
      const inLoop = (q) => !!q.find((x) => x.node === loop);
      if (binding.referencePaths.some((r) => !inLoop(r))) return;
      const own = p.getFunctionParent();
      if ([...binding.referencePaths, ...binding.constantViolations].some((r) => r.getFunctionParent() !== own)) return;
      const from = initial(p.container, p.key, binding, loop);
      if (!from) return;
      let result;
      try {
        // names the switch declares must not clash with those around it
        const scope = scopeOf(p, sw);
        for (const n of Object.keys(scope?.bindings ?? {})) if (scope.parent.hasBinding(n)) scope.rename(n);
        result = runMachine({ name, start: from.value, body, test: loop.test, update: loop.update });
        for (const s of result.stmts) t.traverseFast(s, (n) => { if (n.type === "Identifier" && n.name === name) bail("the state is used as a value"); });
      } catch (e) {
        if (!(e instanceof NotAMachine) && !(e instanceof StructureError)) throw e;
        seen.add(loop); // nothing will change about it
        return;
      }
      const list = p.container;
      list.splice(list.indexOf(loop), 1, ...result.functions, ...result.stmts);
      for (const q of from.remove) drop(q, list);
      count.machines++;
      count.states += result.states;
      p.skip();
      // the paths of this list are out of date now
      p.parentPath.stop();
    },
  });
  return count;
}

function scopeOf(p, sw) {
  let scope = null;
  p.traverse({ SwitchStatement(q) { if (q.node === sw) { scope = q.scope; q.stop(); } } });
  return scope?.block === sw ? scope : null;
}

/** every machine in the program */
export function unflattenMachines(ast, { evidence } = {}) {
  if (!evidence) return null;
  let machines = 0, states = 0;
  const seen = new Set();
  for (let round = 0; round < 200; round++) {
    const c = sweep(ast, seen);
    if (!c.machines) break;
    machines += c.machines;
    states += c.states;
  }
  return machines ? { title: "Rebuild flattened control flow", why: `${machines} dispatcher loop(s) with ${states} states whose transitions are all constants` } : null;
}
