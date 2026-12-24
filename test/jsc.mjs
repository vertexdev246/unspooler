// Compile programs to V8 bytecode with this node, decompile, run both, compare stdout.
// Only the programs written below are ever executed.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import v8 from "node:v8";
import vm from "node:vm";
import { analyzeBinary } from "../src/binary/index.mjs";

v8.setFlagsFromString("--no-lazy");
v8.setFlagsFromString("--no-flush-bytecode");

// the address table is per V8 build; tools/calibrate-jsc.cjs adds one
if (!process.versions.v8.startsWith("12.4.254.21-node")) {
  console.log(`jsc: skipped (no table shipped for V8 ${process.versions.v8})`);
  process.exit(0);
}

const PROGRAMS = {
  arith: "let a=5,b=7; console.log(a+b, a*b, b-a, b%a, a**2, b/2, a<<3, -a, !a, typeof a);",
  strings: "const s=\"hello world\"; console.log(s.toUpperCase(), s.slice(1,4), s.split(\" \").join(\"-\"), `len=${s.length}`);",
  funcs: "function fib(n){ return n<2?n:fib(n-1)+fib(n-2) } const sq=x=>x*x; console.log(fib(12), sq(9), [1,2,3].map(sq));",
  loops: "let t=0; for(let i=0;i<10;i++){ if(i%2) continue; if(i>7) break; t+=i } let j=0; while(j<5){j++} do{t++}while(t<20); console.log(t,j);",
  switches: "function d(n){ switch(n){ case 0: return \"z\"; case 1: case 2: return \"low\"; default: return \"hi\" } } console.log([0,1,2,9].map(d));",
  trycatch: "function f(x){ try{ if(x) throw new Error(\"boom\"+x); return \"ok\" }catch(e){ return e.message }finally{ console.log(\"fin\") } } console.log(f(0), f(1));",
  classes: "class A{ constructor(n){this.n=n} hi(){return \"hi \"+this.n} static make(){return new A(\"s\")} } class B extends A{ hi(){return super.hi()+\"!\"} } console.log(new B(\"x\").hi(), A.make().hi());",
  closures: "function counter(){ let c=0; return { inc(){ return ++c }, get v(){ return c } } } const k=counter(); k.inc(); k.inc(); console.log(k.v);",
  forof: "const o={a:1,b:2}; for(const k in o) console.log(k,o[k]); for(const v of [3,4]) console.log(v);",
  generators: [
    "function* g(){ try { const x = yield 1; console.log(\"got\", x); yield 2; } finally { console.log(\"cleanup\"); } }",
    "let it = g(); console.log(it.next(), it.next(\"a\"), it.next(), it.next());",
    "it = g(); it.next(); console.log(it.return(5)); console.log(it.next());",
    "it = g(); it.next(); try { it.throw(new Error(\"x\")) } catch (e) { console.log(e.message) }",
    "function* h(){ try { yield 1; yield 2 } finally { yield 3; console.log(\"after\") } }",
    "it = h(); console.log(it.next(), it.return(9), it.next(), it.next());",
    "function* inner(){ try { const a = yield \"i1\"; console.log(\"inner got\", a); yield \"i2\"; return \"ret\" } finally { console.log(\"inner done\") } }",
    "function* outer(){ const r = yield* inner(); console.log(r); yield* [7, 8]; }",
    "console.log([...outer()]); it = outer(); it.next(); console.log(it.next(\"Z\")); console.log(it.return(1));",
    "it = outer(); it.next(); try { it.throw(new Error(\"boom\")) } catch (e) { console.log(e.message) }",
    "function* gf(){ for (const q of [1,2,3]) yield q; for (const k in {a:1,b:2}) yield k }",
    "console.log(Array.from(gf())); for (const v of gf()) { if (v === 2) break; console.log(v) }",
  ].join("\n"),
  asyncGenerators: [
    "const w = (v) => Promise.resolve(v);",
    "async function* g(){ try { const x = yield w(1); console.log(\"got\", x); yield 2; yield* [w(3), 4]; yield* h(); return 9 } finally { console.log(\"fin\") } }",
    "async function* h(){ const s = yield \"h1\"; console.log(\"h got\", s); yield await w(\"h2\") }",
    "(async () => { const it = g(); for (let i = 0; i < 9; i++) console.log(await it.next(\"n\" + i));",
    "  const j = g(); await j.next(); console.log(await j.return(w(7)));",
    "  for await (const v of g()) { console.log(v); if (v === 3) break }",
    "  try { for await (const v of [w(1), Promise.reject(new Error(\"rej\"))]) console.log(v) } catch (e) { console.log(e.message) }",
    "})();",
  ].join("\n"),
  destructuring: [
    "const [a, , b = 5, ...c] = [1, 2, undefined, 4, 5]; console.log(a, b, c);",
    "const [[d, e = \"e\"] = [], { f, ...g } = { f: 1, h: 2 }] = [[9]]; console.log(d, e, f, g);",
    "let x = 1, y = 2; [x, y] = [y, x]; console.log(x, y);",
    "const o = {}; [o.p, o[\"q r\"]] = \"hi\"; console.log(o);",
    "try { const [z] = 5 } catch (er) { console.log(er.constructor.name) }",
    "try { const { z } = null } catch (er) { console.log(er.constructor.name) }",
    "const it = { [Symbol.iterator]() { let i = 0; return { next: () => (console.log(\"next\", i), { value: i++, done: i > 4 }), return() { console.log(\"closed\"); return {} } } } };",
    "const [p, q] = it; console.log(p, q);",
    "function k([a1, b1] = [3, 4], { c1 } = { c1: a1 }) { return a1 + b1 + c1 } console.log(k(), k([1, 1]), k.length);",
  ].join("\n"),
  spreadNew: [
    "function f(...a){ return a } const arr=[1,2,3];",
    "console.log(f(...arr), f(0, ...arr, 4), Math.max(...arr, 10), new Date(...[2020, 1, 1]).getFullYear(), new Array(...arr, ...arr));",
    "class C { constructor(...a){ this.a = a } m(...b){ return [this.a, b] } } console.log(new C(...arr, 4).m(...arr), new C(1, ...arr, 2));",
    "const o = { a: 1, get g() { return \"G\" }, set s(v) { console.log(\"set\", v) } }; const p = { ...o, b: 2, __proto__: { z: 1 } }; console.log(p, p.z); o.s = 3;",
    "console.log([...\"abc\", , 5], [...new Set([1, 1, 2])], { ...\"hi\" }, { ...null });",
    "const s = Symbol(\"s\"); console.log({ [s]: 1, [1 + 1]: \"two\", [\"__proto__\"]: 3, f() {}, [\"x\" + \"y\"]: () => {}, *gg() {}, async hh() {} });",
  ].join("\n"),
  labels: [
    "outer: for (let i = 0; i < 4; i++) { inner: for (let j = 0; j < 4; j++) { if (j === 2) continue outer; if (i === 2) break outer; if (j === 1) continue inner; console.log(i, j) } }",
    "block: { if (1 + 1 === 2) break block; console.log(\"no\") }",
    "let n = 0; a: while (true) { b: do { n++; if (n > 5) break a; if (n % 2) break b; console.log(\"even\", n) } while (false) }",
    "function sw(v) { let r = []; l: for (const x of v) { switch (x) { case \"a\": r.push(1); break; case \"b\": continue l; case \"c\": break l; case 3: r.push(3); case 4: r.push(4); break; default: r.push(0) } r.push(\"|\") } return r }",
    "console.log(sw([\"a\", \"b\", 3, 4, \"z\", \"c\", \"a\"]));",
    "for (var i = 0; i < 3; i++) { try { try { if (i === 1) continue; if (i === 2) break; console.log(\"body\", i) } finally { console.log(\"fin\", i) } } catch (e) {} }",
    "function fr() { for (const x of [1, 2]) { try { return \"r\" + x } finally { console.log(\"f\", x) } } } console.log(fr());",
    "function ff() { try { return 1 } finally { return 2 } } console.log(ff());",
    "console.log(((a) => a > 1 ? a > 2 ? \"big\" : \"mid\" : \"small\")(2), null ?? \"d\", 0 || \"e\", 1 && \"f\"); let z; z ||= 4; z &&= z + 1; z ??= 9; console.log(z);",
  ].join("\n"),
  loopClosures: [
    "const fs = []; for (let i = 0; i < 3; i++) { for (let j = 0; j < 2; j++) { let k = i * 10 + j; fs.push(() => [i, j, k++]) } }",
    "console.log(fs.map((f) => f()), fs.map((f) => f()));",
    "const gs = []; for (const x of [1, 2, 3]) { const y = x * 2; gs.push(function () { return x + y }) } console.log(gs.map((g) => g()));",
    "const hs = []; let m = 0; while (m < 3) { let n = m++; hs.push({ get n() { return n }, inc() { n += 10 } }) } hs.forEach((h) => h.inc()); console.log(hs.map((h) => h.n));",
    "function mk() { let a = 1; return { f() { let b = 2; return function () { let c = 3; return () => ++a + ++b + ++c } } } } const q = mk().f()(); console.log(q(), q());",
    "const cs = []; for (let i = 0; i < 2; i++) { class K { static v = i; get w() { return i } } cs.push(K) } console.log(cs.map((K) => [K.v, new K().w, K.name]));",
    "let memo = function fib(n) { return n < 2 ? n : memo(n - 1) + memo(n - 2) }; console.log(memo(15));",
    "function re() { return re.count-- > 0 ? re() : \"done\" } re.count = 3; console.log(re());",
    "try { tdz(); let v = 1; function tdz() { return v } } catch (e) { console.log(e.constructor.name, e.message) }",
    "console.log(this === module.exports, typeof undefinedThing, (function () { return typeof this })(), (function () { \"use strict\"; return typeof this })());",
  ].join("\n"),
  classes2: [
    "class A { #x = 1; #y; static #c = 0; static { this.d = 4 } #m(a) { return a + this.#x } get #g() { return this.#x * 2 } set #g(v) { this.#x = v }",
    "  t() { this.#g = 5; this.#x += 1; this.#x++; return [this.#m(1), this.#g, #x in this, #x in {}, A.#c++, A.#sm()] } static #sm() { return A.#c + 10 }",
    "  static has(o) { try { return o.#x } catch (e) { return e.constructor.name } } }",
    "console.log(new A().t(), A.d, A.has({}), A.has(new A()));",
    "class B extends Array { sum() { return this.reduce((a, b) => a + b, 0) } static of3() { return super.of(1, 2, 3) } } console.log(B.of3().sum(), new B(1, 2));",
    "class P { constructor() { this.n = \"P\" } who() { return \"P:\" + this.n } static s() { return \"Ps\" } get g() { return \"Pg\" } }",
    "class Q extends P { x = this.n + \"!\"; constructor() { const f = () => super(); f(); this.y = () => super.who() } who() { return \"Q>\" + super.who() + super.g } static s() { return \"Q\" + super.s() } }",
    "const q = new Q(); console.log(q.x, q.y(), q.who(), Q.s(), q, Q, String(Q.prototype.who.name));",
    "const obj = { __proto__: { hi() { return \"proto\" } }, hi() { return \"own \" + super.hi() } }; console.log(obj.hi());",
    "const E = class extends Error {}; const F = class Named {}; console.log(E.name, F.name, new E(\"m\").message, (class {}).name);",
    "function N() { return new.target ? \"new\" : \"call\" } console.log(N(), String(new N()), Reflect.construct(N, []));",
  ].join("\n"),
  misc: [
    "const tag = (s, ...v) => [s, s.raw, v]; const f = () => tag`a${1}\\n`; console.log(f(), f()[0] === f()[0]);",
    "let i = 5; console.log(i++, ++i, i--, --i, i); let big = 10n; big++; console.log(big, -big, big ** 3n, ~big); let s = \"5\"; s++; console.log(s);",
    "const o = { n: 1 }; o.n++; o.n += 2; o[\"n\"]--; console.log(o, delete o.n, o);",
    "console.log([1.5, , -0, NaN, Infinity], [null, undefined, true, false], { a: null, b: [null, [1.5, 2]], 3: \"x\" });",
    "console.log(void 0, typeof null, \"a\" in { a: 1 }, [] instanceof Array, 2 ** -1, -(2 ** 2), (-8) % 3, 1 / -0, +\"12\", -\"3\", `${1}${\"2\"}`, /a\\/b+/gi.source);",
    "const { a, ...rest } = { a: 1, b: 2, c: 3 }; console.log(a, rest, arguments.length);",
    "console.log([3, 1, 2].sort((x, y) => x - y), String(123456789012345678901234567890n), 0.1 + 0.2);",
    "const dbl = function (x) { return x * 2 }; const arrow = (x) => x; console.log(dbl.name, arrow.name, dbl, [() => 1], { k: function () {} });",
  ].join("\n"),
};

const wrap = (src) => `(function (exports, require, module, __filename, __dirname) { ${src}\n})`;
// a fresh process, so asynchronous programs run to completion
const run = (src) => {
  const script = `const m = { exports: {} }; (0, eval)(${JSON.stringify(wrap(src))}).call(m.exports, m.exports, require, m, "p.js", ".");`;
  const r = spawnSync(process.execPath, ["-e", script], { encoding: "utf8", timeout: 20_000 });
  return { ok: r.status === 0, out: r.stdout, err: r.stderr };
};

let count = 0;
const check = (name, src) => {
  const want = run(src);
  assert.ok(want.ok && want.out, `${name}: the original does not run: ${want.err}`);
  const jsc = new vm.Script(wrap(src)).createCachedData();
  const [file] = analyzeBinary(new Uint8Array(jsc), `${name}.jsc`).files;
  assert.equal(file.error, undefined, name);
  const got = run(file.code);
  assert.deepEqual([got.ok, got.out], [true, want.out], `${name}: ${got.err.slice(0, 2000)}\n${file.code}`);
  count++;
};

for (const [name, src] of Object.entries(PROGRAMS)) check(name, src);

// the same programs after javascript-obfuscator: flattened control flow, encoded strings
const Obfuscator = createRequire(import.meta.url)("javascript-obfuscator");
for (const name of ["funcs", "switches", "trycatch", "classes", "generators", "loopClosures"]) {
  const options = { seed: 7, controlFlowFlattening: true, controlFlowFlatteningThreshold: 1, deadCodeInjection: true, stringArrayEncoding: ["rc4"], numbersToExpressions: true, splitStrings: true };
  check(`obfuscated ${name}`, Obfuscator.obfuscate(PROGRAMS[name], options).getObfuscatedCode());
}

// long straight-line code must neither overflow the stack nor nest without bound
const many = (n, f) => Array.from({ length: n }, (_, i) => f(i)).join("\n");
check("manyIfs", `function g(a){ let s=0; ${many(1500, (i) => `if(a>${i}) s+=${i};`)} return s } console.log(g(100))`);
check("manyElseIfs", `function g(a){ ${many(1500, (i) => `if(a===${i}) return "v${i}"; else`)} return "no" } console.log(g(1499))`);
check("manyLoops", `function g(){ let s=0; ${many(1000, () => "for(let i=0;i<2;i++) s+=i;")} return s } console.log(g())`);

// a plain script (no module wrapper) keeps its top-level declarations
{
  const src = "function f(a){ return a+1 } var v = 2; let l = 3; console.log(f(v), l)";
  const [file] = analyzeBinary(new Uint8Array(new vm.Script(src).createCachedData()), "plain.jsc").files;
  assert.deepEqual([run(file.code).out], ["3 3\n"], file.code);
  count++;
}
console.log(`jsc: ok (${count} programs)`);
