/**
 * Devirtualizer for switch / handler-table bytecode VMs, js-confuser-vm in
 * particular. Purely static: the input is never executed by the host engine;
 * its VM runtime is partially evaluated by a sandboxed interpreter.
 */
import * as t from "@babel/types";
import { Machine, findDispatchLoop, DecodeError } from "./machine.mjs";
import { Lifter } from "./lift.mjs";
import { LimitError, GuestThrow } from "./interp.mjs";
import * as opt from "./opt.mjs";
import { CodeGen } from "./codegen.mjs";
import { StructureError } from "./structure.mjs";
import { disassemble } from "./disasm.mjs";
import { walk } from "./sym.mjs";

const require = (await import("module")).createRequire(import.meta.url);
const parser = require("@babel/parser");
const babelGenerate = require("@babel/generator").default;

export { Machine, findDispatchLoop };
export { classifyHandlers } from "./classify.mjs";

const parse = (code) =>
  parser.parse(code, { allowReturnOutsideFunction: true, sourceType: "unambiguous", attachComment: false });

/** cheap test for "a VM with a try-guarded switch / handler-table loop" */
export function isJsConfuserVm(code) {
  if (typeof code !== "string" || !/\bcatch\b/.test(code) || !/\bprototype\b|\bdefineProperty\b/.test(code)) return false;
  try {
    return !!findDispatchLoop(parse(code));
  } catch {
    return false;
  }
}

const now = () => (typeof performance !== "undefined" ? performance.now() : Date.now());

/** lift every function reachable from the root, parents before children */
function liftAll(machine) {
  const lifter = new Lifter(machine);
  const byPc = new Map();
  const make = (info, upvars) => {
    const fn = { info, upvars, captured: upvars };
    byPc.set(info.startPc, fn);
    fn.cfg = lifter.lift(info);
    opt.simplifyCfg(fn.cfg);
    opt.minimizeCfg(fn.cfg);
    opt.simplifyCfg(fn.cfg);
    opt.buildVariables(fn);
    const children = [];
    for (const b of fn.cfg.blocks.values()) {
      for (const s of b.stmts) {
        for (const k of ["val", "obj", "key", "fn"]) {
          walkFns(s[k], (e) => children.push(e));
        }
      }
      for (const k of ["val", "c"]) walkFns(b.term[k], (e) => children.push(e));
    }
    for (const c of children) {
      if (!byPc.has(c.info.startPc)) make(c.info, c.captures);
    }
    return fn;
  };
  const root = make(machine.root, []);
  return { root, byPc };
}

function walkFns(e, visit) {
  walk(e, (n) => { if (n.k === "fn") visit(n); });
}

function reachableFns(root) {
  const seen = new Set([root]);
  const work = [root];
  while (work.length) {
    const fn = work.pop();
    const look = (e) => walk(e, (n) => {
      if (n.k === "closure" && !seen.has(n.fn)) { seen.add(n.fn); work.push(n.fn); }
    });
    for (const b of fn.cfg.blocks.values()) {
      for (const s of b.stmts) for (const k of ["val", "obj", "key", "fn"]) look(s[k]);
      for (const k of ["val", "c"]) look(b.term[k]);
    }
  }
  return [...seen];
}

function optimise(root, byPc, machine) {
  const all = [...byPc.values()];
  opt.linkClosures(all, byPc);
  let fns = reachableFns(root);
  for (let round = 0; round < 40; round++) {
    let changed = false;
    changed = opt.removeDead(fns) || changed;
    fns = reachableFns(root);
    changed = opt.propagateConstants(fns, machine) || changed;
    changed = opt.recoverMethodCalls(fns) || changed;
    changed = opt.inlineExpressions(fns) || changed;
    for (const fn of fns) opt.simplifyCfg(fn.cfg);
    changed = opt.recoverConditionals(fns) || changed;
    for (const fn of fns) opt.simplifyCfg(fn.cfg);
    fns = reachableFns(root);
    if (!changed) break;
  }
  for (const fn of fns) opt.makeReducible(fn.cfg);
  // how many assignments each variable has, for declaration style
  const count = new Map();
  for (const fn of fns) for (const b of fn.cfg.blocks.values()) {
    for (const s of b.stmts) if (s.t === "set") count.set(s.dst, (count.get(s.dst) ?? 0) + 1);
  }
  for (const [v, n] of count) v.defs = n;
  return fns;
}

function globalNames(fns) {
  const names = new Set(["undefined", "arguments", "Object", "NaN", "Infinity"]);
  for (const fn of fns) for (const b of fn.cfg.blocks.values()) {
    const look = (e) => walk(e, (n) => { if (n.k === "glob") names.add(n.name); });
    for (const s of b.stmts) {
      if (s.t === "setGlobal") names.add(s.name);
      for (const k of ["val", "obj", "key", "fn"]) look(s[k]);
    }
    for (const k of ["val", "c"]) look(b.term[k]);
  }
  return names;
}

function emit(root, fns) {
  const gen = new CodeGen(globalNames(fns));
  const { body } = gen.body(root);
  const returns = fns.length && hasTopReturn(body);
  const program = returns
    ? t.program([t.expressionStatement(t.callExpression(t.functionExpression(null, [], t.blockStatement(body)), []))])
    : t.program(body);
  return babelGenerate(t.file(program), { comments: false, jsescOption: { minimal: true } }).code;
}

function hasTopReturn(list) {
  const stack = [...list];
  while (stack.length) {
    const n = stack.pop();
    if (!n || typeof n.type !== "string" || /Function/.test(n.type)) continue;
    if (n.type === "ReturnStatement") return true;
    for (const v of Object.values(n)) {
      if (Array.isArray(v)) stack.push(...v);
      else if (v && typeof v.type === "string") stack.push(v);
    }
  }
  return false;
}

/**
 * @returns {{code: string, notes: string[], stats: object, disassembly: string}}
 * `code` is the input, unchanged, when the program could not be fully lifted:
 * partially lifted output would be silently wrong.
 */
export function devirtualize(code, options = {}) {
  const notes = [];
  const stats = { timings: {} };
  const started = now();
  let mark = started;
  const lap = (name) => {
    const n = now();
    stats.timings[name] = +(n - mark).toFixed(1);
    mark = n;
  };
  let machine = null;
  const fail = (err) => {
    const known = err instanceof DecodeError || err instanceof LimitError || err instanceof StructureError || err instanceof GuestThrow || err instanceof RangeError;
    notes.push(`VM devirtualization failed: ${known ? err.message ?? err.value?.message : "internal error: " + err.message}`);
    notes.push(machine?.seen.size ? "Returning the input unchanged; see the disassembly for what was decoded." : "Returning the input unchanged.");
    stats.ok = false;
    stats.limited = err instanceof LimitError;
    if (machine) stats.instructions = machine.seen.size;
    stats.timings.total = +(now() - started).toFixed(1);
    if (options.debug) stats.error = err;
    return { code, notes, stats, disassembly: machine ? disassemble(machine, machine.seen.keys()) : "" };
  };
  try {
    const ast = parse(code);
    lap("parse");
    machine = new Machine(ast, { maxSteps: options.maxSteps ?? 2e8, deadline: options.deadline });
    lap("boot");
    const { root, byPc } = liftAll(machine);
    lap("lift");
    const fns = optimise(root, byPc, machine);
    lap("optimise");
    const out = emit(root, fns);
    lap("emit");
    stats.ok = true;
    stats.instructions = machine.seen.size;
    stats.bytecodeWords = machine.code.length;
    stats.functions = fns.length;
    stats.timings.total = +(now() - started).toFixed(1);
    notes.push(`Devirtualized VM bytecode: ${stats.instructions} instructions, ${stats.functions} function(s). Variable and function names were not stored in the bytecode and are generated.`);
    return { code: out, notes, stats, disassembly: disassemble(machine, machine.seen.keys()) };
  } catch (err) {
    return fail(err);
  }
}
