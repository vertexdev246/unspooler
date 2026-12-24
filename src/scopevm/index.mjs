/**
 * Devirtualizer for stack VMs with a scope-object chain (see find.mjs). The
 * bytecode is decoded by the VM's own tables inside the sandbox; what each
 * opcode means is read off its handler, so no opcode list is needed. Names of
 * variables, parameters and functions are stored in the bytecode and survive.
 */
import * as t from "@babel/types";
import { createRequire } from "module";
import { findScopeVm, VmError, visit } from "./find.mjs";
import { withData } from "./data.mjs";
import { Lifter, optimise } from "./lift.mjs";
import { tidy } from "./tidy.mjs";
import { CodeGen } from "../vm/codegen.mjs";
import { StructureError } from "../vm/structure.mjs";
import { walk } from "../vm/sym.mjs";

const require = createRequire(import.meta.url);
const parser = require("@babel/parser");
const babelGenerate = require("@babel/generator").default;
const parse = (code) => parser.parse(code, { allowReturnOutsideFunction: true, allowAwaitOutsideFunction: true, sourceType: "unambiguous", attachComment: false });

const HINTS = [/\bReflect\b/, /\bswitch\b/, /\bcatch\b/, /\+\+/];

function locate(code) {
  if (typeof code !== "string" || !HINTS.every((h) => h.test(code))) return null;
  try {
    const ast = parse(code);
    const vm = findScopeVm(ast);
    return vm && { ast, vm };
  } catch {
    return null;
  }
}

export const isScopeVm = (code) => !!locate(code);

function contains(body, type) {
  let hit = false;
  for (const s of body) visit(s, (n) => {
    if (n.type === type) hit = true;
    return !hit && !/Function|ObjectMethod/.test(n.type);
  });
  return hit;
}

function emit(fns, others) {
  const globals = new Set(["undefined", "arguments", "Object", "NaN", "Infinity"]);
  const reserve = (e) => walk(e, (n) => { if (n.k === "glob") globals.add(n.name); });
  for (const fn of fns) {
    for (const v of fn.scope.names) globals.add(v);
    for (const b of fn.cfg.blocks.values()) {
      for (const s of b.stmts) { if (s.t === "setGlobal") globals.add(s.name); for (const k of ["val", "obj", "key", "fn"]) reserve(s[k]); }
      for (const k of ["val", "c"]) reserve(b.term[k]);
    }
  }
  const body = tidy(new CodeGen(globals).body(fns[0]).body);
  const awaits = contains(body, "AwaitExpression");
  if (!awaits && !others && !contains(body, "ReturnStatement")) return body;
  return [t.expressionStatement(t.callExpression(t.arrowFunctionExpression([], t.blockStatement(body), awaits), []))];
}

const listing = (seen) => [...seen].sort((a, b) => a[0] - b[0]).slice(0, 20000).map(([pc, text]) => `${String(pc).padStart(6)}:  ${text}`).join("\n");

/**
 * @returns {{code: string, notes: string[], stats: object, disassembly: string}}
 * `code` is the input, unchanged, unless the whole program was lifted.
 */
export function devirtualizeScopeVm(code, { QuickJS, debug = false } = {}) {
  const hit = locate(code);
  if (!hit) return { code, notes: [], stats: { ok: false }, disassembly: "" };
  const { ast, vm } = hit;
  let lifter = null;
  try {
    const { statement } = vm;
    const e = statement.type === "ExpressionStatement" ? statement.expression : null;
    if (e?.type !== "CallExpression") throw new VmError("the result of the virtualized program is used by other code");
    const fns = withData(QuickJS, vm, (data) => {
      lifter = new Lifter(vm, data);
      return lifter.program();
    });
    optimise(fns);
    const list = ast.program.body;
    list.splice(list.indexOf(statement), 1, ...emit(fns, list.length > 1));
    const out = babelGenerate(ast, { comments: false, jsescOption: { minimal: true } }).code;
    return {
      code: out,
      notes: [`Devirtualized VM bytecode: ${lifter.seen.size} instructions, ${fns.length - 1} function(s). Names stored in the bytecode were kept.`],
      stats: { ok: true, instructions: lifter.seen.size, functions: fns.length - 1 },
      disassembly: listing(lifter.seen),
    };
  } catch (err) {
    const known = err instanceof VmError || err instanceof StructureError;
    return {
      code,
      notes: [`VM devirtualization failed: ${known ? err.message : "internal error: " + err.message}. The input was left as it is.`],
      stats: { ok: false, ...(debug ? { error: err } : {}) },
      disassembly: lifter ? listing(lifter.seen) : "",
    };
  }
}
