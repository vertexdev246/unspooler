/**
 * Dynamic unpacking: whatever the wrapper does to build its payload (packer,
 * JSFuck-style alphabet, emoji / kaomoji encoder, custom cipher ...), in the
 * end it hands source text to eval, Function or a timer. Run it in the sandbox,
 * catch that text, and keep it only if running the payload alone behaves like
 * running the whole wrapper.
 */
import { t, parse, generate, traverse, programPath } from "./ast.mjs";
import { canRunAtTopLevel } from "../deobf.mjs";
import { runSandbox, sameBehaviour } from "./sandbox.mjs";

const TRIVIAL = /^\s*(return\s+this|debugger|while\s*\(\s*true\s*\)\s*\{\s*\})?\s*;?\s*$/;
/** could this program generate code at run time at all? */
export const mayGenerateCode = (code) =>
  GENERATORS.test(code.replace(HARMLESS, ""));
// eval, Function, reaching Function through `.constructor` (not a class's own
// `constructor() {}`), timers that may get a string, JSFuck-style `[][...]`
const GENERATORS = /\beval\b|\bFunction\b(?!\s*\.\s*prototype)|\.\s*constructor\b|["']constructor["']|set(Timeout|Interval)\s*\(\s*(?!function\b|async\b|\()|\[\s*\]\s*\[|!\s*\+\s*\[|[^\x00-\x7f]\s*=|\$\s*=\s*~/;
// the fixed debugger-trap / global-lookup strings never hide a payload
const HARMLESS = /(\.\s*constructor|\bFunction)\s*\(\s*(["'])(debugger|while \(true\) \{\}|return this)\2\s*\)/g;

/** hook direct eval calls without turning them into indirect ones */
export function instrument(code) {
  if (!/\beval\s*\(/.test(code)) return { code, hookEval: true };
  let ast;
  try {
    ast = parse(code);
  } catch {
    return { code, hookEval: true };
  }
  let direct = 0;
  traverse(ast, {
    CallExpression(p) {
      const { callee, arguments: args } = p.node;
      if (!t.isIdentifier(callee, { name: "eval" }) || !args.length || t.isSpreadElement(args[0]) || p.scope.getBinding("eval")) return;
      direct++;
      args[0] = t.callExpression(t.identifier("__unspoolCapture"), [args[0]]);
      p.skip();
    },
  });
  return direct ? { code: generate(ast), hookEval: false } : { code, hookEval: true };
}

export function execute(QuickJS, code) {
  const i = instrument(code);
  return runSandbox(QuickJS, i.code, { hookEval: i.hookEval });
}

function payloadSource(capture) {
  if (capture.params.length || TRIVIAL.test(capture.code)) return null;
  if (capture.kind === "Function" && !canRunAtTopLevel(capture.code)) {
    const wrapped = `(function () {\n${capture.code}\n})();`;
    return parses(wrapped) ? wrapped : null;
  }
  return parses(capture.code) ? capture.code : null;
}

function parses(code) {
  try {
    parse(code);
    return true;
  } catch {
    return false;
  }
}

export function unpackDynamic(code, { QuickJS, run }) {
  const before = run(code);
  if (!before.captures.length) return null;
  const outer = programPath(parse(code));
  const statements = outer.get("body");
  const declared = new Set(Object.keys(outer.scope.bindings));
  // ... including globals the wrapper creates by plain assignment
  outer.traverse({
    AssignmentExpression(p) {
      const { left } = p.node;
      if (t.isIdentifier(left) && !p.scope.getBinding(left.name)) declared.add(left.name);
    },
  });
  // declarations nothing refers to are the program's own, not the wrapper's
  const kept = statements.filter((s) => {
    const names = Object.keys(s.getBindingIdentifiers?.() ?? {});
    return (s.isFunctionDeclaration() || s.isVariableDeclaration()) && names.length && names.every((n) => outer.scope.getBinding(n)?.referencePaths.length === 0 && outer.scope.getBinding(n)?.constantViolations.length === 0);
  });
  const active = statements.filter((s) => !s.isFunctionDeclaration() && !s.isVariableDeclaration() && !s.isEmptyStatement());
  const isWrapper = active.length <= 1;

  for (const capture of before.captures.slice(0, 8)) {
    const payload = payloadSource(capture);
    if (!payload || payload.length < 8) continue;
    const inner = programPath(parse(payload));
    // a payload that reads the wrapper's variables cannot stand alone
    if (Object.keys(inner.scope.globals ?? {}).some((n) => declared.has(n))) continue;
    const result = [...kept.map((s) => generate(s.node)), payload].join("\n");
    if (result === code) continue;
    const after = run(result);
    const verifiable = !before.timedOut && !after.timedOut;
    if (verifiable) {
      if (!sameBehaviour(before, after)) continue;
      if (Object.keys(before.globals).some((g) => !(g in after.globals) && !declared.has(g))) continue;
      if (!before.events.length && !isWrapper) continue;
    } else if (!isWrapper) continue;
    const how = capture.kind === "eval" ? "eval" : capture.kind === "Function" ? "the Function constructor" : capture.kind + "(string)";
    return {
      code: generate(parse(result)),
      title: `Unpack code generated at run time`,
      why: `the program built ${capture.code.length.toLocaleString("en-US")} characters of source and passed them to ${how}; ${verifiable ? "running that payload alone behaves identically" : "the program is a single wrapper statement (behaviour could not be compared)"}`,
    };
  }
  return null;
}
