/**
 * Cheap, exact "can this pass possibly apply?" checks. Each gate is a
 * NECESSARY condition of its pass, so skipping the pass cannot change the
 * output; it only avoids a full Babel scope crawl + traversal (hundreds of ms
 * on a 1 MB program) that would find nothing.
 */
import * as t from "@babel/types";

/** the outer shape lib/cff.mjs machineOf() requires of every state machine */
const isCffCandidate = (n) => n.params.length >= 2 && n.params[1].type === "AssignmentPattern" && n.body.body[0]?.type === "WhileStatement";

export function hasCffCandidate(root) {
  return collectFacts(root).cffMachine;
}

/** one plain walk over the AST collecting everything the gates ask about */
export function collectFacts(root) {
  const VK = t.VISITOR_KEYS;
  const f = {
    strings: new Set(), // identifier names and string values
    setInterval: false,
    selfDefendingRegex: false,
    escapedString: false,
    evalLike: false,
    stringArrayFn: false,
    lazyInit: false,
    cffMachine: false,
    fnNames: new Set(),
    bareVars: new Set(),
    literalCompare: false,
    objectInit: false,
    switch: false,
    nestedBlock: false,
    numericArithmetic: false,
  };
  const isNum = (n) => n.type === "NumericLiteral" || (n.type === "UnaryExpression" && n.operator === "-" && n.argument.type === "NumericLiteral");
  const addString = (s) => {
    f.strings.add(s);
    if (!f.setInterval && s.includes("setInterval")) f.setInterval = true;
    if (!f.selfDefendingRegex && s.includes("(((.+)+)+)+$")) f.selfDefendingRegex = true;
  };
  const stack = [root];
  while (stack.length) {
    const n = stack.pop();
    switch (n.type) {
      case "Identifier":
        addString(n.name);
        break;
      case "StringLiteral":
      case "DirectiveLiteral": {
        addString(n.value);
        const raw = n.extra?.raw;
        if (raw && !f.escapedString && /\\(x[0-9a-fA-F]{2}|u[0-9a-fA-F]{4}|u\{)/.test(raw)) f.escapedString = true;
        break;
      }
      case "TemplateElement":
        addString(n.value.raw);
        break;
      case "CallExpression":
      case "NewExpression":
        if (n.callee.type === "Identifier" && (n.callee.name === "eval" || n.callee.name === "Function")) f.evalLike = true;
        break;
      case "FunctionDeclaration": {
        if (n.id) f.fnNames.add(n.id.name);
        if (isCffCandidate(n)) f.cffMachine = true;
        const first = n.body.body[0];
        if (!n.params.length && n.body.body.length === 3 && first.type === "VariableDeclaration") {
          const init = first.declarations[0]?.init;
          if (init?.type === "ArrayExpression" && init.elements.every((e) => e?.type === "StringLiteral")) f.stringArrayFn = true;
        }
        break;
      }
      case "VariableDeclarator":
        if (!n.init && n.id.type === "Identifier") f.bareVars.add(n.id.name);
        if (n.init?.type === "ObjectExpression") f.objectInit = true;
        break;
      case "IfStatement":
      case "ConditionalExpression": {
        const test = n.test;
        if (test.type === "BinaryExpression" && test.left.type === "StringLiteral" && test.right.type === "StringLiteral") f.literalCompare = true;
        if (n.type === "IfStatement" && test.type === "UnaryExpression" && test.operator === "!" && test.argument.type === "Identifier") f.lazyInit = true;
        break;
      }
      case "SwitchStatement":
        f.switch = true;
        break;
      case "BlockStatement":
      case "Program":
        if (!f.nestedBlock && n.body.some((s) => s.type === "BlockStatement")) f.nestedBlock = true;
        break;
      case "BinaryExpression":
        if (!f.numericArithmetic && (n.operator === "+" || n.operator === "-" || n.operator === "*") && isNum(n.left) && isNum(n.right)) f.numericArithmetic = true;
        break;
    }
    for (const k of VK[n.type] || []) {
      const c = n[k];
      if (!c) continue;
      if (Array.isArray(c)) {
        for (const e of c) if (e) stack.push(e);
      } else stack.push(c);
    }
  }
  return f;
}

const all = (f, names) => names.every((n) => f.strings.has(n));

/** pass name -> { needs(facts, ctx), skipped(ctx) } (skipped mirrors the stats a no-op run records) */
export const GATES = {
  unControlFlowFlattening: { needs: (f) => f.cffMachine },
  unStringEncoding: { needs: (f) => f.escapedString, skipped: (ctx) => (ctx.stats.stringEncoding = { cleared: 0 }) },
  unEvalPack: { needs: (f) => f.evalLike },
  unJsobNameRestore: { needs: (f) => f.strings.has("getOwnPropertyDescriptor") },
  obfioStringArray: { needs: (f) => f.stringArrayFn },
  obfioHelpers: {
    needs: (f) =>
      f.selfDefendingRegex ||
      f.setInterval ||
      all(f, ["console", "log", "warn", "info", "error", "exception", "table", "trace"]) ||
      all(f, ["debugger", "counter", "stateObject"]) ||
      all(f, ["init", "chain", "input"]),
  },
  obfioStructure: {
    needs: (f, ctx) =>
      f.literalCompare || f.objectInit || f.switch || f.nestedBlock ||
      (f.numericArithmetic && (ctx.detected === "javascript-obfuscator" || ctx.detected === "jsdefender")),
  },
  dropRedundantVars: {
    needs: (f) => [...f.bareVars].some((n) => f.fnNames.has(n)),
    skipped: (ctx) => (ctx.stats.redundantVars = { dropped: 0 }),
  },
  unLazyFunctions: { needs: (f) => f.lazyInit, skipped: (ctx) => (ctx.stats.lazyFunctions = { converted: 0 }) },
};
