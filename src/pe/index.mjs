/**
 * Devirtualizer for interpreters that keep their operands on a stack, whatever
 * their opcodes, encoding or names: the runtime is specialized to its bytecode
 * (see lift.mjs) and what remains is the program.
 */
import * as t from "@babel/types";
import { createRequire } from "module";
import { findLoops } from "./find.mjs";
import { Lifter } from "./lift.mjs";
import { PeError } from "./eval.mjs";
import { polish } from "./polish.mjs";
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
  if (typeof code !== "string" || !HINTS.every((h) => h.test(code))) return null;
  try {
    const ast = parse(code);
    const sites = findLoops(ast).filter((s) => s.guard).slice(0, 3);
    return sites.length ? { ast, sites } : null;
  } catch {
    return null;
  }
}

/**
 * @returns {{code: string, notes: string[], stats: object}}
 * `code` is the input, unchanged, unless the whole program was lifted;
 * `stats.doubtful` asks for proof that what was lifted is the program.
 */
export function devirtualizeStackVm(code, { deadline = Date.now() + 30_000, debug = false } = {}) {
  const hit = locate(code);
  if (!hit) return { code, notes: [], stats: { ok: false } };
  let failure = null, small = null;
  for (const site of hit.sites) {
    try {
      const lifter = new Lifter(hit.ast, site, { deadline });
      const fns = lifter.program();
      const body = polish(fns);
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
  const known = failure instanceof PeError || failure instanceof StructureError;
  return { code, notes: [`VM devirtualization failed: ${known ? failure.message : "internal error: " + failure.message}.`], stats: { ok: false } };
}
