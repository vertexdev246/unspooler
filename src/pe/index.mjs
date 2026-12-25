/**
 * Devirtualizer for interpreters that keep their operands on a stack, whatever
 * their opcodes, encoding or names: the runtime is specialized to its bytecode
 * (see lift.mjs) and what remains is the program.
 */
import * as t from "@babel/types";
import { createRequire } from "module";
import { findLoops } from "./find.mjs";
import { Lifter } from "./lift.mjs";
import { NestedLifter } from "./nested.mjs";
import { dropTwins, dropWatchdogs } from "./watch.mjs";
import { dropBoxes } from "./boxes.mjs";
import { measureStacks } from "./depth.mjs";
import { PeError } from "./eval.mjs";
import { findEntries, findInlineEntries, entryProgram, rebuild } from "./entries.mjs";
import { findSteps, declareSteps } from "./steps.mjs";
import { polish, polishFunction } from "./polish.mjs";
import { StructureError } from "../vm/structure.mjs";

const require = createRequire(import.meta.url);
const parser = require("@babel/parser");
const babelGenerate = require("@babel/generator").default;
const parse = (code) => parser.parse(code, { allowReturnOutsideFunction: true, allowAwaitOutsideFunction: true, sourceType: "unambiguous", attachComment: false });

/** bytecode, a loop and some way to handle exceptions */
const HINTS = [/\bcatch\b/, /\b(while|for)\b/, /\bpush\b/, /["'`][A-Za-z0-9+/=_$]{60,}["'`]/];

/** fewer steps than this may just as well be a decoder's loop */
const SMALLEST = 12;
/** reasons that only say there was no interpreter to begin with */
const NOT_STARTED = new Set(["the VM was never started", "the dispatch loop is not inside a function"]);

function locate(code) {
  if (typeof code !== "string") return null;
  const whole = HINTS.every((h) => h.test(code));
  // an interpreter that is called with each function's code does without the rest
  if (!whole && !/\bswitch\b/.test(code)) return null;
  try {
    const ast = parse(code);
    const all = findLoops(ast);
    const inline = all.length ? findInlineEntries(ast, all) : null;
    if (inline) return { ast, sites: all, inline };
    const sites = whole ? all.filter((s) => s.guard) : [];
    return sites.length ? { ast, sites } : null;
  } catch {
    return null;
  }
}

const explain = (err) => (err instanceof PeError || err instanceof StructureError ? err.message : "internal error: " + err.message);

/** files in which each function was compiled separately */
function byFunction(code, split, sites, { deadline, debug }) {
  const lifted = new Map();
  let states = 0, failure = null;
  const names = [...split.names.values()];
  for (const entry of split.entries) {
    const ast = entryProgram(split, entry);
    // a runtime may have several loops, for plain and for async functions, say
    for (const site of [...sites].slice(0, 12)) {
      try {
        const lifter = new Lifter(ast, site, { deadline, outer: entry.names ?? split.names });
        const fns = lifter.program();
        lifted.set(entry.fn, polishFunction(fns, entry.names ? [...entry.names.values()] : names));
        states += lifter.states;
        sites.unshift(...sites.splice(sites.indexOf(site), 1));
        break;
      } catch (err) {
        if (!failure || NOT_STARTED.has(failure.message)) failure = err;
        if (debug) console.error(err.stack?.split("\n").slice(0, 8).join("\n"));
      }
    }
  }
  if (!lifted.size) return { code, notes: [`VM devirtualization failed: ${explain(failure)}.`], stats: { ok: false } };
  const whole = lifted.size === split.entries.length;
  const all = parse(code).program;
  const program = rebuild(split, lifted) ?? split.whole ?? { ...all, body: [...split.runtime, ...all.body.slice(split.runtime.length, all.body.length - split.rest.length), ...split.rest] };
  const notes = [`Devirtualized VM bytecode: ${states} blocks, ${lifted.size} of ${split.entries.length} function(s).`];
  if (!whole) notes.push(`Some functions are still bytecode: ${explain(failure)}.`);
  return {
    code: babelGenerate(program, { comments: false, jsescOption: { minimal: true } }).code,
    notes, stats: { ok: true, doubtful: false, functions: lifted.size, partial: !whole, inline: !!split.whole },
  };
}

/**
 * @returns {{code: string, notes: string[], stats: object}}
 * `code` is the input, unchanged, unless the whole program was lifted;
 * `stats.doubtful` asks for proof that what was lifted is the program.
 */
export function devirtualizeStackVm(code, { deadline = Date.now() + 30_000, debug = false } = {}) {
  const hit = locate(code);
  if (!hit) return { code, notes: [], stats: { ok: false } };
  const split = hit.inline ?? findEntries(hit.ast);
  if (split) return byFunction(code, split, hit.sites, { deadline, debug });
  const steps = findSteps(hit.ast);
  let failure = null, small = null;
  for (const site of hit.sites.slice(0, 3)) {
    try {
      const lifter = new Lifter(steps?.ast ?? hit.ast, site, { deadline, steps: steps?.list });
      const fns = lifter.program();
      const names = steps ? steps.list.flatMap((s) => s.name ?? []) : [];
      const body = steps ? declareSteps(polish(fns, names), steps.list) : polish(fns);
      const out = babelGenerate(t.program(body), { comments: false, jsescOption: { minimal: true } }).code;
      const doubtful = lifter.states < SMALLEST;
      const result = {
        code: out,
        notes: [`Devirtualized VM bytecode: ${lifter.states} blocks, ${fns.length - 1} function(s).`],
        stats: { ok: true, doubtful, functions: fns.length - 1 },
      };
      if (!doubtful) return result;
      small ??= result;
    } catch (err) {
      if (!failure || NOT_STARTED.has(failure.message)) failure = err;
      if (debug) console.error(err.stack?.split("\n").slice(0, 8).join("\n"));
    }
  }
  if (small) return small;
  if (NOT_STARTED.has(failure.message)) return { code, notes: [], stats: { ok: false } };
  return { code, notes: [`VM devirtualization failed: ${explain(failure)}.`], stats: { ok: false } };
}

/** loops that do as much as `site` does: the same interpreter, for callbacks or async functions */
const copiesOf = (site, sites) => sites.filter((s) => s !== site && s.covers === site.covers && s.score > site.score * 0.8 && s.score * 0.8 < site.score);

/**
 * The same for interpreters that call themselves, keep their variables in
 * objects of their own or spread their instructions over functions. What comes
 * out rests on more guesses, so it always asks for proof.
 */
export function devirtualizeDeep(code, { deadline = Date.now() + 40_000, debug = false } = {}) {
  const none = { code, notes: [], stats: { ok: false } };
  if (typeof code !== "string" || !/\b(while|for)\b/.test(code)) return none;
  let failure = null, ast, sites;
  try {
    ast = parse(code);
    t.traverseFast(ast, (n) => {
      if (n.type === "DoWhileStatement" && t.isLiteral(n.test) && n.test.value) n.type = "WhileStatement";
    });
    sites = findLoops(ast, { deep: true });
    if (sites.length) { dropTwins(ast); dropWatchdogs(ast); dropBoxes(ast); measureStacks(ast); }
  } catch {
    return none;
  }
  for (const site of sites.slice(0, 3)) {
    try {
      const lifter = new NestedLifter(ast, { ...site, copies: copiesOf(site, sites) }, { source: code, deadline, literal: true });
      const fns = lifter.program();
      if (lifter.states < SMALLEST) continue;
      const body = polish(fns, [], true);
      // a script has nothing left to do that could wait for its last value
      const last = body.at(-1);
      if (t.isExpressionStatement(last) && t.isAwaitExpression(last.expression)) last.expression = last.expression.argument;
      return {
        code: babelGenerate(t.program(body), { comments: false, jsescOption: { minimal: true } }).code,
        notes: [`Devirtualized VM bytecode: ${lifter.states} blocks, ${fns.length - 1} function(s).`],
        stats: { ok: true, doubtful: true, functions: fns.length - 1 },
      };
    } catch (err) {
      if (!failure || NOT_STARTED.has(failure.message)) failure = err;
      if (debug) console.error(err.stack?.split("\n").slice(0, 8).join("\n"));
    }
  }
  if (!failure || NOT_STARTED.has(failure.message)) return none;
  return { ...none, notes: [`VM devirtualization failed: ${explain(failure)}.`] };
}
