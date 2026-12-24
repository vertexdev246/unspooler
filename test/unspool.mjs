// The unspooler end to end: obfuscate, unspool, and check in the sandbox that
// the result still does exactly what the original program did.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { unspool } from "../src/unspool/engine.mjs";
import { deobfuscate } from "../src/deobf.mjs";
import { loadSandbox, runSandbox } from "../src/unspool/sandbox.mjs";
import { siteSamples } from "./samples/load.mjs";

const require = createRequire(import.meta.url);
const JavaScriptObfuscator = require("javascript-obfuscator");
const JsConfuser = require("js-confuser");

const QuickJS = await loadSandbox();
const behaviour = (code) => {
  const r = runSandbox(QuickJS, code, { timeoutMs: 10_000 });
  assert.ok(r.ok, `sandbox: ${r.error?.message}`);
  return r.events;
};
let count = 0;
async function check(name, input, { expect, output = [], absent = [], steps = [] } = {}) {
  const r = await unspool(input);
  const want = expect ?? behaviour(input);
  assert.deepEqual(behaviour(r.code), want, `${name}: behaviour changed\n${r.code}`);
  for (const s of output) assert.ok(r.code.includes(s), `${name}: expected ${s} in\n${r.code}`);
  for (const s of absent) assert.ok(!r.code.includes(s), `${name}: did not expect ${s} in\n${r.code}`);
  for (const s of steps) assert.ok(r.steps.some((x) => x.technique === s), `${name}: no ${s} step (${r.steps.map((x) => x.technique)})`);
  for (const step of r.steps) assert.ok(step.title && step.why && typeof step.code === "string", `${name}: incomplete step`);
  count++;
  return r;
}

/* ---- the sandbox has no way out ---- */
{
  const r = runSandbox(QuickJS, `console.log(typeof std, typeof os, typeof print, typeof require("fs").readFileSync)`);
  assert.deepEqual(r.events, ['require("fs")', 'console.log("undefined", "undefined", "undefined", "function")']);
  assert.equal(runSandbox(QuickJS, "for(;;);", { timeoutMs: 200 }).timedOut, true);
  assert.equal(runSandbox(QuickJS, "function f(){f()} f()").timedOut, true);
  assert.equal(runSandbox(QuickJS, "var a=[];for(;;)a.push('x'.repeat(1e6)+a.length)", { memoryBytes: 32 << 20 }).timedOut, true);
  assert.deepEqual(behaviour("console.log(atob(btoa('ok')))"), ['console.log("ok")']); // still alive afterwards
}

/* ---- hand-written obfuscations no tool-specific pass knows ---- */
await check(
  "custom decoder + rotator + state machine",
  `var _tbl = ["bG9nZ2Vk", "aW4=", "aGVsbG8="];
   (function (a, n) { while (--n) a.push(a.shift()); })(_tbl, 3);
   function qz(i, k) { var s = atob(_tbl[i]), o = ""; for (var j = 0; j < s.length; j++) o += String.fromCharCode(s.charCodeAt(j) ^ k); return o; }
   var st = 3;
   while (st !== 0) { switch (st) { case 3: console.log(qz(0, 0)); st = 1; break;
     case 1: console.log(qz(1, 0), [72,105].map(function(c){return String.fromCharCode(c)}).join("")); st = 2; break;
     case 2: if ("a" === "b") { console.log("dead"); } debugger; st = 0; break; } }`,
  { output: ['console.log("hello")', 'console.log("logged", "Hi")'], absent: ["switch", "_tbl", "debugger", "dead"], steps: ["string-decoder", "control-flow", "anti-debug"] },
);
await check(
  "XOR string + direct eval",
  `var k = 7; var p = "\\x64\\x68\\x69\\x74\\x68\\x6b\\x62\\x29\\x6b\\x68\\x60\\x2f\\x20\\x72\\x69\\x77\\x66\\x64\\x6c\\x62\\x63\\x20\\x2e";
   var q = ""; for (var i = 0; i < p.length; i++) q += String.fromCharCode(p.charCodeAt(i) ^ k); eval(q);`,
  { output: ['console.log("unpacked")'], absent: ["eval", "charCodeAt"], steps: ["dynamic-unpack"] },
);
await check("Function constructor reached through an array", `[]["filter"]["constructor"]("console.log(\\"from brackets\\")")()`, { output: ['console.log("from brackets")'], steps: ["dynamic-unpack"] });
await check(
  "unknown packer ending in setTimeout(string)",
  `(function(d){var r="";var b=atob(d);for(var i=0;i<b.length;i++){r+=String.fromCharCode(b.charCodeAt(i)^23)}setTimeout(r,10)})("${Buffer.from([...Buffer.from('console.log("secret", 42);')].map((b) => b ^ 23)).toString("base64")}");`,
  { output: ['console.log("secret", 42)'], absent: ["atob"], steps: ["dynamic-unpack"] },
);
await check(
  "katakana-named encoder with an indirect eval",
  `ア=[${[...'console.log("kana")'].map((c) => c.charCodeAt(0) + 7)}];イ="";for(ウ=0;ウ<ア.length;ウ++)イ+=String.fromCharCode(ア[ウ]-7);this["ev"+"al"](イ);`,
  { output: ['console.log("kana")'], absent: ["ア"] },
);
await check("two eval layers", `eval(atob("${Buffer.from('eval("console.log(\'deep\')")').toString("base64")}"))`, { output: ["console.log('deep')".replaceAll("'", '"')], absent: ["eval"] });
await check("binary text around an eval wrapper", [...'eval("console.log(1)");'].map((c) => c.charCodeAt(0).toString(2).padStart(8, "0")).join(" "), { expect: ["console.log(1)"], steps: ["encoding"] });

/* ---- things that must be left alone ---- */
{
  const readable = `const DAY = 60 * 60 * 24;\nfunction square(value) {\n  return value * value;\n}\nfunction greet(name) {\n  return "Hello, " + name;\n}\nconsole.log(square(3), greet("you"), DAY);`;
  const r = await check("readable program", readable, { output: ["square(3)", "60 * 60 * 24", 'greet("you")'] });
  assert.equal(r.steps.length, 0, "readable code must produce no steps");
  await check("stateful function is not folded", `var n = 0; function _0x1() { return "" + [n++]["0"]; } console.log(_0x1(), _0x1());`);
  await check("eval that is not a wrapper stays", `console.log("before"); eval("console.log('after')");`);
  const incomplete = await unspool(`var f = new Function("x", "return x * 2"); console.log(f(4));`);
  assert.deepEqual(incomplete.trace.events, ["console.log(8)"], "behaviour trace when static reversal is incomplete");
}

/* ---- real obfuscators ---- */
const PROGRAM = `function fib(n){ return n<2?n:fib(n-1)+fib(n-2) } const names=["alpha","beta","gamma"]; class A{ constructor(x){this.x=x} hi(){return "hi "+this.x} }
var t=0; for(let i=0;i<10;i++){ if(i%3===0) continue; t+=i*2 } console.log(fib(10), names.map(n=>n.toUpperCase()).join("-"), new A("bob").hi(), t, 60*60*24);`;
const expected = behaviour(PROGRAM);
const OBFIO = {
  default: {},
  high: { controlFlowFlattening: true, controlFlowFlatteningThreshold: 1, deadCodeInjection: true, stringArray: true, stringArrayEncoding: ["rc4"], stringArrayThreshold: 1, splitStrings: true, transformObjectKeys: true, numbersToExpressions: true, selfDefending: true },
  base64: { stringArrayEncoding: ["base64"], stringArrayThreshold: 1 },
  debugProtection: { debugProtection: true },
};
for (const [name, options] of Object.entries(OBFIO)) {
  await check(`javascript-obfuscator ${name}`, JavaScriptObfuscator.obfuscate(PROGRAM, { seed: 5, ...options }).getObfuscatedCode(), { expect: expected, output: ["fib("] });
}
for (const preset of ["low", "medium", "high"]) {
  const r = await JsConfuser.obfuscate(PROGRAM, { target: "node", preset });
  await check(`js-confuser ${preset}`, r.code ?? r, { expect: expected });
}
/* ---- the bundled examples come out as they did before the engine ---- */
for (const name of ["js-confuser-low", "javascript-obfuscator", "jsfuck", "packer", "jjencode"]) {
  const sample = siteSamples[name];
  const r = await unspool(sample.code);
  assert.equal(r.code, deobfuscate(sample.code, { rename: true }).code, `example ${name}`);
  count++;
}
console.log(`unspool: ok (${count} programs)`);
