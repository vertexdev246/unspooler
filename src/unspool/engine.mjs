/**
 * The unspooling loop: look at what the program does and how it is built, apply
 * one technique, check the result (it parses, it changed, it was not seen
 * before, it still behaves the same) and start over until nothing applies.
 * Every accepted step is recorded with the evidence that triggered it.
 */
import * as t from "@babel/types";
import { deobfuscate, renameCode, looksNatural, parse, generate } from "../deobf.mjs";
import { detectObfuscator } from "../detect.mjs";
import { devirtualizeScopeVm } from "../scopevm/index.mjs";
import { devirtualizeStackVm, devirtualizeDeep } from "../pe/index.mjs";
import { unwrapEncoding } from "../extra/encodings.mjs";
import { loadSandbox, sameBehaviour } from "./sandbox.mjs";
import { unwrapFunctions } from "./unwrap.mjs";
import { unpackDynamic, execute, mayGenerateCode } from "./unpack.mjs";
import { freezeOwnText, solveFingerprint } from "./selftext.mjs";
import { removeGuards } from "./guards.mjs";
import { inlineDecoders } from "./decoders.mjs";
import { foldConstants, inlineProxies, removeDeadBranches, unflattenSwitches, removeAntiDebug, normalizeLiterals } from "./simplify.mjs";
import { unflattenMachines } from "./flow.mjs";
import { splitDispatchers, splitScopeArrays, inlineObjectMakers } from "./dispatch.mjs";
import { inlineEval, usesDirectEval, undoMixedArithmetic, removeUnusedCalculations, removeIdleStatements, splitFunctionTables, inlineBoundBuiltins, removeSelfChecks, removeIdentityCalls, foldRandomTests, joinDeclarations, tidyLeftovers } from "./cleanup.mjs";
import { settleCaches, inlineBuiltinNames, dropDummyParameters, inlineCallHelpers, removeImpossibleTests, removeIdleTimers } from "./calls.mjs";

// absent until / unless the VM devirtualizer is part of the build
const vmModule = await import("../vm/index.mjs").catch(() => null);

export const LIMITS = { iterations: 40, inputBytes: 20 * 1024 * 1024, outputBytes: 40 * 1024 * 1024, timeMs: 90_000, vmTimeMs: 20_000, legacyRuns: 3 };

const PASS_TITLES = {
  unPack: "Unpack Function() packer", unStringEncoding: "Decode escaped strings", unEvalPack: "Decode eval / Function payload",
  unGnirts: "Fold gnirts string builders", unJsobNameRestore: "Restore original function names", splitVarDecls: "Split joined declarations",
  splitSequences: "Split comma sequences", obfioStringArray: "Decode the rotated string array", obfioHelpers: "Remove self-defending helpers",
  obfioStructure: "Undo object storage, dead code and block flattening", unAstScrambler: "Undo AST scrambler", unMinify: "Un-minify",
  unMovedDeclarations: "Restore moved declarations", functionExpressionsToDeclarations: "Restore function declarations",
  unLazyFunctions: "Restore lazily defined functions", unControlFlowFlattening: "Unflatten control-flow state machines",
  unDuplicateLiteralsRemoval: "Inline the shared literal pool", unVariableMasking: "Unmask variables", unStringConcealing: "Reveal concealed strings",
  unMachinery: "Remove obfuscator runtime", unCalculator: "Inline calculator helpers", unStringSplitting: "Join split strings",
  unGlobalConcealing: "Reveal concealed globals", unOpaquePredicates: "Remove opaque predicates", unFlatten: "Undo function flattening",
  unDeadCode: "Remove dead code", unDispatcher: "Undo the function dispatcher", unJsVirtualizer: "Lift js-virtualizer bytecode",
  unParameterPacking: "Restore packed parameters", gc: "Remove unused obfuscator code", dropWriteOnlyLocals: "Drop write-only locals",
};

/** names a tool is likely to have produced, as opposed to ones a person wrote */
export const isMachineName = (name) => /^_0x|^__p_|^[_$]+[\w$]{0,3}$/.test(name) || name.length <= 2 || !looksNatural(name);

const OBFUSCATION_EVIDENCE = /_0x[0-9a-f]{3}|\\x[0-9a-fA-F]{2}|!!\[\]|!\[\]|\(\s*!\s*\+|String\s*\.\s*fromCharCode|\batob\s*\(|["'`]\)?\.split\(["'`]\)\.reverse\(/;

function hash(s) {
  let a = 0x811c9dc5, b = 0x1000193;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193);
    b = Math.imul(b ^ c, 0x85ebca6b);
  }
  return `${s.length}:${a >>> 0}:${b >>> 0}`;
}

/**
 * Did a rewrite drop everything a program was seen doing? Weaker than
 * sameBehaviour on purpose: the exact passes may remove self-defence and
 * console blockers, which does change what the sandbox records.
 */
function losesProgram(before, runAfter) {
  if (!before.ok || !before.events.length) return false;
  const after = new Set(runAfter().events);
  return !before.events.some((e) => after.has(e));
}

/** what an interpreter does for itself: watchdog timers, and exporting itself at the end */
const RUNTIME_TIMER = /^set(Timeout|Interval)\(fn\b/;
const RUNTIME_EXPORT = "module.exports = [function]";

/**
 * The events of an interpreter's run that the lifted program no longer has,
 * or null if they are not all the interpreter's own.
 */
function runtimeEvents(before, after) {
  const dropped = [];
  let i = 0;
  before.forEach((e, at) => {
    if (e === after[i]) i++;
    else dropped.push(at === before.length - 1 && e === RUNTIME_EXPORT ? e : RUNTIME_TIMER.test(e) ? e : null);
  });
  return i === after.length && !dropped.includes(null) ? dropped : null;
}

/** the text in its usual layout, without the empty statements a removal may leave */
function clean(code) {
  const ast = parse(code);
  t.traverseFast(ast, (n) => {
    for (const list of [n.type === "Program" || n.type === "BlockStatement" ? n.body : null, n.type === "SwitchCase" ? n.consequent : null]) {
      if (list?.some((s) => s.type === "EmptyStatement")) list.splice(0, list.length, ...list.filter((s) => s.type !== "EmptyStatement"));
    }
  });
  return generate(ast);
}

/**
 * @returns {Promise<{code:string, steps:object[], trace:?object, disassembly:?string, notes:string[], errors:string[], stats:object}>}
 */
export async function unspool(input, options = {}) {
  const started = Date.now();
  const limits = { ...LIMITS, ...options.limits };
  if (input.length > limits.inputBytes) throw new Error(`input is larger than ${limits.inputBytes >> 20} MB`);
  const steps = [];
  const notes = [];
  let errors = [];
  let stats = {};
  let disassembly = null;
  let vmFailure = null;
  let vmGaveUp = false; // hit its limit once; later iterations would only hit it again
  let scopeVmFailure = null;
  let stackVmFailure = null;
  let stackVmTime = limits.vmTimeMs; // what all attempts together may take
  let deepVmTime = limits.vmTimeMs;
  let stuck = false; // no technique applies any more
  const QuickJS = await loadSandbox();
  const onStep = options.onStep || (() => {});

  const runs = new Map(); // hash -> sandbox report, so "before" is never re-run
  const run = (code) => {
    const key = hash(code);
    if (!runs.has(key)) runs.set(key, execute(QuickJS, code));
    return runs.get(key);
  };

  let code = input;
  const seen = new Set([hash(code)]);
  let detected = null;
  let virtualized = null; // js-virtualizer functions still needing a VM file
  let recovered = false; // the program came out of an encoding, so its names are original
  let legacyRuns = 0;
  let legacyDirty = true;
  const record = (title, technique, why, before, after) => {
    const step = { title, technique, why, beforeSize: before.length, afterSize: after.length, code: after };
    steps.push(step);
    onStep(step, steps.length - 1);
  };
  const accept = (next) => {
    const key = hash(next);
    if (seen.has(key) || next.length > limits.outputBytes) return false;
    seen.add(key);
    return true;
  };

  /** take over a lifted program, if it still does what the interpreter did */
  const adopt = (r) => {
    const before = run(code);
    const after = run(r.code);
    // a run that was cut short can only vouch for what it got to do
    const cut = before.timedOut || !!before.error;
    const dropped = after.timedOut && !before.timedOut ? null : runtimeEvents(before.events, cut ? after.events.slice(0, before.events.length) : after.events);
    if (r.stats.doubtful && (cut || !dropped || !after.events.length)) return false; // an ordinary loop
    if (!dropped) {
      stackVmFailure ||= ["VM devirtualization: the lifted program behaved differently in the sandbox and was discarded"];
      stackVmTime = 0;
      return false;
    }
    if (!accept(r.code)) return false;
    record("Devirtualize bytecode", "vm", `an interpreter was found and run symbolically over its bytecode, which leaves the program it was running${cut || !before.events.length ? "" : "; behaviour unchanged in the sandbox"}`, code, r.code);
    code = r.code;
    notes.push(...r.notes);
    if (cut || !before.events.length) notes.push("the original showed too little in the sandbox to verify the lifted program against it");
    if (dropped.some((e) => e.startsWith("module"))) notes.push("the interpreter's own `module.exports` was dropped with it");
    if (dropped.some((e) => e.startsWith("set"))) notes.push("the interpreter's own timers, which watch for debuggers, were dropped with it");
    stackVmFailure = null;
    legacyDirty = true;
    // functions that were compiled one by one may come up one by one, and
    // the names around them are still the obfuscator's
    if (!r.stats.inline) { recovered = true; stackVmTime = 0; }
    return true;
  };

  // before anything is reformatted: does the program look at its own text?
  // (a machine that can be lifted as it is may keep its checks to itself)
  const liftable = () => { try { return devirtualizeScopeVm(input, { QuickJS }).stats.ok; } catch { return false; } };
  for (const look of options.selfText === false || liftable() ? [] : [solveFingerprint, freezeOwnText]) {
    let r = null;
    try {
      r = look(code, { QuickJS });
    } catch {
      // not JavaScript yet
    }
    if (r && accept(r.code)) {
      record(r.title, "self-text", r.why, code, r.code);
      code = r.code;
    }
  }

  for (let iteration = 0; iteration < limits.iterations; iteration++) {
    if (Date.now() - started > limits.timeMs) {
      notes.push(`stopped after ${Math.round(limits.timeMs / 1000)} s; the result is partial`);
      break;
    }

    // 0. text-level encodings, which may not even be JavaScript yet
    const wrapped = unwrapEncoding(code);
    if (wrapped && accept(wrapped.code)) {
      record(`Decode ${wrapped.technique}`, "encoding", wrapped.why, code, wrapped.code);
      code = wrapped.code;
      recovered = legacyDirty = true;
      continue;
    }

    let ast = null;
    try {
      ast = parse(code);
    } catch (e) {
      if (!steps.length) {
        // some whole-program encoders are not parseable by Babel; the known
        // decoders below still get a chance
        errors.push(`parse: ${e.message}`);
      } else break;
    }
    detected ||= detectObfuscator(code).best?.id ?? null;

    // 1. virtual machine: recover the program from its bytecode
    if (ast) {
      const r = devirtualizeScopeVm(code, { QuickJS });
      if (r.stats.ok && accept(r.code)) {
        record("Devirtualize bytecode", "vm", `a stack machine that runs ${r.stats.instructions} bytecode instructions was found; what each opcode does was read from its handler and the bytecode was lifted back to JavaScript`, code, r.code);
        code = r.code;
        disassembly ||= r.disassembly;
        notes.push(...r.notes);
        scopeVmFailure = null;
        recovered = legacyDirty = true; // names are stored in the bytecode
        continue;
      }
      // later iterations see a rewritten interpreter, so the first reason counts
      if (r.notes.length && !r.stats.ok) {
        scopeVmFailure ||= r.notes;
        disassembly ||= r.disassembly || null;
      }
    }

    // any other interpreter: specialize it to its bytecode
    const tryStackVm = (time) => {
      const from = Date.now();
      const r = devirtualizeStackVm(code, { deadline: Math.min(started + limits.timeMs, from + time) });
      const took = Date.now() - from;
      stackVmTime -= took;
      if (r.stats.ok && r.code !== code) return adopt(r);
      slow = took >= time;
      if (r.notes.length && (!slow || stackVmTime <= 0)) stackVmFailure ||= r.notes;
      return false;
    };
    // what takes that long is more likely to be a case for the next one
    let slow = false;
    const willDive = (iteration === 0 || stuck) && !recovered && deepVmTime > 0;
    if (ast && stackVmTime > 0 && tryStackVm(willDive ? Math.min(stackVmTime, limits.vmTimeMs / 5) : stackVmTime)) continue;
    // at the start, and once more when nothing else gets any further
    if (ast && willDive) {
      const from = Date.now();
      const r = devirtualizeDeep(code, { deadline: Math.min(started + limits.timeMs, from + deepVmTime) });
      deepVmTime -= Date.now() - from;
      if (r.stats.ok && r.code !== code && adopt(r)) continue;
    }
    if (ast && slow && stackVmTime > 0 && tryStackVm(stackVmTime)) continue;
    if (stuck) break;

    // js-confuser's register machine, which has a lifter of its own
    if (vmModule && ast && !vmGaveUp && vmModule.isJsConfuserVm(code)) {
      try {
        const r = vmModule.devirtualize(code, { rename: false, deadline: Math.min(started + limits.timeMs, Date.now() + limits.vmTimeMs) });
        vmGaveUp = !!r.stats?.limited;
        const lifted = r.code && r.code !== code;
        // a failure is only worth reporting if nothing else explains the code
        if (lifted) notes.push(...(r.notes || []));
        else vmFailure = r.notes || [];
        if (lifted) disassembly ||= r.disassembly || null;
        if (lifted && accept(r.code)) {
          record("Devirtualize bytecode", "vm", `a bytecode interpreter with its own instruction set was found${r.stats ? ` (${Object.entries(r.stats).filter(([, v]) => typeof v === "number").map(([k, v]) => `${k} ${v}`).join(", ")})` : ""}; the bytecode was lifted back to JavaScript`, code, r.code);
          code = r.code;
          legacyDirty = true;
          continue;
        }
      } catch (e) {
        errors.push(`vm: ${e.message}`);
      }
    }

    // 2. the exact, tool-specific reversal passes
    if (legacyDirty && legacyRuns < limits.legacyRuns) {
      legacyRuns++;
      legacyDirty = false;
      let passes = [];
      const reverse = (extra) => {
        passes = [];
        return deobfuscate(code, {
          rename: false,
          companions: options.companions,
          onPass: (name, did, snapshot) => passes.push({ name, did, code: snapshot() }),
          ...extra,
        });
      };
      try {
        let r = reverse();
        if (r.code !== code && losesProgram(run(code), () => run(r.code))) {
          r = reverse({ keepCalls: true });
          if (losesProgram(run(code), () => run(r.code))) {
            notes.push("known-obfuscator passes: a rewrite removed what the program does in the sandbox and was discarded");
            passes = [];
            r = { code, errors: r.errors, stats: {}, virtualized: r.virtualized };
          }
        }
        errors = r.errors;
        virtualized = r.virtualized ?? null;
        for (const [k, v] of Object.entries(r.stats || {})) stats[k] = v;
        if (/^(jsfuck|packer|jjencode|aaencode|jfogs)$/.test(Object.keys(r.stats || {})[0] || "")) recovered = true;
        if (r.code !== code && accept(r.code)) {
          let previous = code;
          for (const p of passes) {
            record(PASS_TITLES[p.name] || p.name, p.name, `pattern recognised by the ${p.name} pass (${p.did})`, previous, p.code);
            previous = p.code;
          }
          if (!passes.length && recovered) record("Decode whole-program encoding", "decode", "the entire input is one encoded string", code, r.code);
          const reformattedOnly = !passes.length && !recovered;
          code = r.code;
          if (!reformattedOnly) continue;
          try {
            ast = parse(code);
          } catch {
            break;
          }
        }
      } catch (e) {
        if (!ast) throw e;
        errors.push(`known-obfuscator passes: ${e.message}`);
      }
    }
    if (!ast) break;

    // 3. code generated at run time
    if (mayGenerateCode(code)) {
      const r = unpackDynamic(code, { QuickJS, run });
      if (r && accept(r.code)) {
        record(r.title, "dynamic-unpack", r.why, code, r.code);
        code = r.code;
        legacyDirty = true;
        legacyRuns = Math.min(legacyRuns, limits.legacyRuns - 1);
        continue;
      }
    }

    // 4. generic, behaviour-preserving techniques
    const evidence = !!detected || steps.length > 0 || OBFUSCATION_EVIDENCE.test(code);
    const context = { QuickJS, evidence, isMachineName, notes, run };
    const techniques = [
      ["unwrap-functions", /=>/, (a) => unwrapFunctions(a, { deadline: started + limits.timeMs })],
      ["inline-eval", /\beval\s*\(\s*["'`]/, inlineEval],
      ["dispatcher", /\bswitch\b/, splitDispatchers],
      ["scope-arrays", /=\s*\[\s*\]/, splitScopeArrays],
      ["object-makers", /\[\s*\d+\s*,/, inlineObjectMakers],
      ["constant-folding", /["'`\d[\]]/, foldConstants],
      ["first-use-values", /\|\|\s*\(/, settleCaches],
      ["builtins", /=\s*(\/|[A-Z]\w+[.[])/, inlineBuiltinNames],
      ["impossible-tests", /[!=]==?/, removeImpossibleTests],
      ["dead-code", /\bif\b|\?|&&|\|\||\bwhile\b|\breturn\b|\bbreak\b|\bcontinue\b|\bthrow\b/, removeDeadBranches],
      ["string-decoder", /[\w$\]]\s*\(\s*(-\s*)?[\d"'!)]/, inlineDecoders],
      ["proxy-inlining", /./, inlineProxies],
      ["dummy-parameters", /=/, dropDummyParameters],
      ["call-wrappers", /\(/, inlineCallHelpers],
      ["control-flow", /\bswitch\b/, unflattenSwitches],
      ["control-flow", /\bswitch\b/, unflattenMachines],
      ["arithmetic", /[&|]/, undoMixedArithmetic],
      ["dead-code", /\brandom\b/, foldRandomTests],
      ["function-table", /\[\s*function\b/, splitFunctionTables],
      ["bound-builtins", /\bbind\b/, inlineBoundBuiltins],
      ["identity-calls", /\(\s*[\w$\u0080-\uffff]+\s*\(\s*[[{]/, removeIdentityCalls],
      ["unused-code", /./, removeUnusedCalculations],
      ["idle-code", /./, removeIdleStatements],
      ["anti-debug", /debugger/, removeAntiDebug],
      ["literals", /\\[xu]|\bnew RegExp\b|\[\s*["']|0[xXbBoO][0-9a-fA-F]/, normalizeLiterals],
      ["declarations", /\b(var|let)\s+[\w$]+\s*[,;]/, joinDeclarations],
      ["tidy", /./, tidyLeftovers],
    ];
    let progressed = false;
    // timers and warnings show in the sandbox, so this is not compared there
    const cleared = /\b(now|navigator|toString|getTime|setInterval|setTimeout|debugger)\b/.test(code) ? removeSelfChecks(ast, context) ?? removeIdleTimers(ast, context) ?? removeGuards(ast, context) : null;
    if (cleared) {
      const next = clean(generate(ast));
      if (accept(next)) {
        record(cleared.title, "anti-debug", cleared.why, code, next);
        code = next;
        continue;
      }
      ast = parse(code);
    }
    for (const [technique, hint, apply] of techniques) {
      if (!hint.test(code)) continue;
      let result;
      let next;
      try {
        result = apply(ast, context);
        if (!result) continue;
        next = clean(generate(ast));
      } catch (e) {
        errors.push(`${technique}: ${e.message}`);
        ast = parse(code);
        continue;
      }
      let verified = false;
      if (next !== code) {
        const before = run(code);
        if (!before.timedOut && before.error?.name !== "SyntaxError") {
          if (!sameBehaviour(before, run(next))) {
            notes.push(`${technique}: a rewrite changed the program's behaviour in the sandbox and was discarded`);
            ast = parse(code);
            continue;
          }
          verified = true;
        }
      }
      if (next === code || !accept(next)) {
        ast = parse(code);
        continue;
      }
      record(result.title, technique, result.why + (verified ? "; behaviour unchanged in the sandbox" : ""), code, next);
      code = next;
      progressed = true;
      if (technique === "string-decoder" || technique === "control-flow" || technique === "proxy-inlining") legacyDirty = true;
      break;
    }
    if (!progressed && !(legacyDirty && legacyRuns < limits.legacyRuns && steps.length)) stuck = true;
  }

  // a program may well print one of its functions; that alone is no obfuscation
  if (steps[0]?.technique === "self-text" && steps.every((s) => s.technique === "self-text" || s.technique === "gc")) return unspool(input, { ...options, selfText: false });

  // readable names last, so every step before it can be compared by name
  let rename = recovered ? options.rename === true : options.rename !== false;
  let final = code;
  try {
    if (rename && /\beval\s*\(|\bwith\s*\(/.test(code) && usesDirectEval(parse(code))) {
      rename = false;
      notes.push("names were kept, because `eval` may look variables up by name");
    }
    if (rename) {
      const r = renameCode(code, detected);
      final = r.code;
      if (r.renamed) record("Rename identifiers", "rename", `${r.renamed} machine-generated name(s)`, code, final);
    } else final = clean(code);
  } catch (e) {
    if (!steps.length && errors.some((x) => x.startsWith("parse:"))) throw new Error(errors[0].slice(7));
    errors.push(`rename: ${e.message}`);
  }
  // some programs stop working as soon as their text looks any different
  if (final !== code) {
    const before = run(code);
    if (before.events.length && !before.timedOut && !before.error) {
      const after = run(final);
      if (after.timedOut || after.error) {
        if (steps.at(-1)?.technique === "rename") steps.pop();
        final = code;
        notes.push("the program checks its own text and stops when it is changed, so its layout and names were left as they are");
      }
    }
  }

  // what static reversal could not explain, show by observation
  const residual = [];
  const bare = final.replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, "");
  if (/\beval\s*\(|\bFunction\s*\(\s*[^)\s]/.test(bare)) residual.push("code is still generated at run time");
  if (/_0x[0-9a-f]{3}/.test(bare)) residual.push("obfuscated names remain");
  if (/\b(while|for)\s*\([^)]*\)\s*\{?\s*switch\s*\(/.test(bare)) residual.push("a dispatcher loop remains");
  if (!steps.some((s) => s.technique !== "rename") && detected) residual.push(`${detected} was detected but nothing could be reversed statically`);
  if (vmFailure && !steps.some((s) => s.technique !== "rename")) {
    residual.push("a virtual machine could not be lifted");
    notes.push(...vmFailure);
  }
  if (scopeVmFailure) {
    residual.push("a virtual machine could not be lifted");
    notes.push(...scopeVmFailure);
  } else if (stackVmFailure && (detected || steps.length)) {
    residual.push("a virtual machine could not be lifted");
    notes.push(...stackVmFailure);
  }
  let trace = null;
  if (options.trace === true || (options.trace !== false && residual.length)) {
    const r = run(input);
    trace = { reason: residual.join("; ") || "requested", events: r.events, ok: r.ok, timedOut: r.timedOut, error: r.error?.message ?? null, generated: r.captures.slice(0, 20).map((c) => ({ kind: c.kind, code: c.code.slice(0, 20000) })) };
  }

  return { code: final, virtualized, steps, trace, disassembly, notes: [...new Set(notes)], errors, stats, detected, timeMs: Date.now() - started };
}

