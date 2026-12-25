// The techniques that work out what code does by running or simulating parts of
// it: each on a small made-up case, and on a look-alike it has to leave alone.
import test from "node:test";
import assert from "node:assert/strict";
import { parse, generate } from "../src/unspool/ast.mjs";
import { loadSandbox } from "../src/unspool/sandbox.mjs";
import { foldConstants, inlineProxies, removeDeadBranches, normalizeLiterals } from "../src/unspool/simplify.mjs";
import { unflattenMachines } from "../src/unspool/flow.mjs";
import { inlineEval, foldRandomTests, removeUnusedCalculations, removeIdleStatements } from "../src/unspool/cleanup.mjs";
import { unflattenSwitches } from "../src/unspool/simplify.mjs";
import { inlineDecoders } from "../src/unspool/decoders.mjs";
import { solveFingerprint, freezeOwnText } from "../src/unspool/selftext.mjs";
import { unspool } from "../src/unspool/engine.mjs";
import { settleCaches, inlineBuiltinNames, dropDummyParameters, inlineCallHelpers, removeImpossibleTests, removeIdleTimers } from "../src/unspool/calls.mjs";

const QuickJS = await loadSandbox();
const context = { QuickJS, evidence: true, isMachineName: (n) => n.startsWith("_"), notes: [] };
const squash = (code) => generate(parse(code), { compact: true });

function check(name, technique, before, after = before) {
  test(name, () => {
    const ast = parse(before);
    const result = technique(ast, context);
    assert.equal(generate(ast, { compact: true }), squash(after));
    assert.equal(!!result, before !== after);
  });
}

check("a function's own arguments are not a constant", foldConstants, `function f() { return arguments[0]; }`);
check("text built from RegExp is folded", foldConstants, `use("lengthXy".replace(new RegExp("Xy$"), ""));`, `use("length");`);
check("a regular expression built from text", normalizeLiterals, `x = new RegExp("^a/b$", "g");`, `x = /^a\\/b$/g;`);
check("a broken regular expression still fails at run time", normalizeLiterals, `x = new RegExp("(");`);

check("strings made on first use", settleCaches, `var _a; function f() { return _a || (_a = "length"); }`, `function f() { return "length"; }`);
check("a cache with two values stays", settleCaches, `var _a; function f(x) { return x ? _a || (_a = "p") : _a || (_a = "q"); }`);

check("builtins found by comparing values", inlineBuiltinNames, `var _r = /x/.constructor; new _r("a");`, `new RegExp("a");`);
check("dummy parameters", dropDummyParameters, `function f(a, _b = 7, _c = 8) { return a; }`, `function f(a) { return a; }`);
check("a default that is read stays", dropDummyParameters, `function f(a, _b = 7) { return a + _b; }`);

const CALL = `var _call = function () { var a = []; for (var i = 1; i < arguments.length; i++) a.push(arguments[i]); return Function.prototype.apply.call(arguments[0], undefined, a); };`;
check("a helper that only passes the call on", inlineCallHelpers, `${CALL} _call(send, 1, x);`, `${CALL} send(1, x);`);
check("a method given to it loses its object", inlineCallHelpers, `${CALL} _call(o.send, 1);`, `${CALL} (0, o.send)(1);`);
const METHOD = `var _m = function (o, k) { var f = o[k]; return function () { return f.apply(o, arguments); }; };`;
check("a helper that binds a method", inlineCallHelpers, `${METHOD} _m(list, "push")(1);`, `${METHOD} list["push"](1);`);
check("a helper that calls twice stays", inlineCallHelpers, `var _call = function (f, x) { f(x); return f(x); }; _call(send, 1);`);
check("a helper that adds an argument stays", inlineCallHelpers, `var _call = function (f, x) { return f(x, 0); }; _call(send, 1);`);

check("a number out of reach", removeImpossibleTests, `function f(x) { if (x % 997 === 666251561) a(); }`, `function f(x) { if (false) a(); }`);
check("a number within reach stays", removeImpossibleTests, `function f(x) { if (x % 997 === 996) a(); }`);
check("a value of unknown type stays", removeImpossibleTests, `function f(x) { if (x + 1 === 5) a(); }`);
check("every number a random one can be is tried", foldRandomTests, `var r = Math.random() * 50 | 0; if ((r * r + r) % 2 === 0) a(); else b();`, `var r = Math.random() * 50 | 0; if (true) a(); else b();`);
check("a real coin toss stays", foldRandomTests, `var r = Math.random() * 50 | 0; if (r % 2 === 0) a(); else b();`);

check("timers that run nothing", removeIdleTimers, `(function (t) { if (t && t.unref) t.unref(); })(setInterval(function () {}, 100)); go();`, `go();`);
check("timers that run something stay", removeIdleTimers, `setInterval(function () { tick(); }, 100);`);
check("eval of a statement", inlineEval, `eval("debugger");`, `debugger;`);
check("eval that declares something stays", inlineEval, `eval("var a = 1");`);

check("a dead branch with its own variables", removeDeadBranches, `if (false) { var a = 1; f(a); } g();`, `g();`);
check("a variable declared in a dead branch but used outside", removeDeadBranches, `if (false) { var a = 1; } a = 2; g(a);`);
check("a constant table read from functions above it", inlineProxies, `function f() { return _t[1]; } const _t = ["a", "b"]; f();`, `function f() { return "b"; } f();`);
check("a var table read too early stays", inlineProxies, `f(_t[1]); var _t = ["a", "b"];`);
check("a throw that an empty catch swallows", removeUnusedCalculations, `(function () { try { var _a = 1; if (_a < 1) throw new Error("x"); } catch (_e) {} })(); go();`, `go();`);

check("a state machine with a loop in it", unflattenMachines,
  `function f(n) { var s = 3, i; while (true) { switch (s) { case 3: i = 0; s = 9; break; case 9: s = i < n ? 5 : 1; break; case 5: use(i); i++; s = 9; break; case 1: return i; } } }`,
  `function f(n) { var i; i = 0; while (i < n) { use(i); i++; } return i; }`);
check("a switch on a value from outside stays", unflattenMachines, `function f(s) { while (true) { switch (s) { case 1: s = next(); break; case 2: return; } } }`);

check("a list of steps is walked", unflattenSwitches,
  `function f() { var o = ["2", "0", "1"], i = 0; while (i < o.length) { switch (o[i++]) { case "0": b(); break; case "1": c(); break; case "2": a(); break; } } }`,
  `function f() { a(); b(); c(); }`);
check("a list that is changed on the way stays", unflattenSwitches,
  `function f() { var o = ["2", "0"], i = 0; while (i < o.length) { switch (o[i++]) { case "0": b(o); break; case "2": a(); break; } } }`);

check("statements nobody would notice", removeIdleStatements, `[3, 1].sort(); Date.now(); go();`, `go();`);
check("a statement that may do something stays", removeIdleStatements, `list.sort(); get.value; go();`);

const DECODE = (key) => `function _d(a) { var s = ""; for (var i = 0; i < a.length; i++) s += String.fromCharCode(a[i] ^ ${key}); return s; }`;
check("a decoder that looks at the machine to no effect", inlineDecoders, `${DECODE("(typeof navigator === \"undefined\" ? 1 : 1)")} use(_d([105, 104]));`, `use("hi");`);
check("a decoder whose key depends on the machine stays", inlineDecoders, `${DECODE("(navigator.hardwareConcurrency === 7 ? 1 : 2)")} use(_d([105, 104]));`);

test("a function's own text becomes a constant", () => {
  const r = freezeOwnText(`function key() { return 12345; } console.log(key.toString().length);`, { QuickJS });
  assert.match(r.code, /"function key\(\) \{ return 12345; \}"\.length/);
  assert.equal(freezeOwnText(`var list = [1, 2, 3]; console.log(list.toString());`, { QuickJS }), null);
});

test("the machine a program was built for is found", () => {
  const print = `function print() { return [screen.width, screen.height, navigator.language, navigator.hardwareConcurrency, devicePixelRatio].join("|").length * 7 + navigator.hardwareConcurrency; }`;
  const guard = (cores) => `${print.replace("screen.width, screen.height, ", "typeof screen === 'undefined' ? 0 : screen.width, typeof screen === 'undefined' ? 0 : screen.height, ")} if (print() !== ${cores}) throw new Error("wrong machine"); console.log("ok");`;
  // 0|0|en-US|12| has 13 characters
  const r = solveFingerprint(guard(13 * 7 + 12), { QuickJS });
  assert.ok(r);
  assert.match(r.code, /if \(103 !== 103\)/);
  assert.equal(solveFingerprint(guard(-1), { QuickJS }), null);
});

test("a program that prints one of its functions is left alone", async () => {
  const code = `function greet(name) { return "hi " + name; }\nconsole.log(greet.toString());`;
  const r = await unspool(code);
  assert.deepEqual(r.steps, []);
  assert.match(r.code, /greet\.toString\(\)/);
});
