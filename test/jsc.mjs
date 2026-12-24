// Compile programs to V8 bytecode with this node, decompile, run both, compare stdout.
import assert from "node:assert/strict";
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
};

const run = (src) => {
  const out = [];
  new Function("console", "require", "module", "exports", src)({ log: (...a) => out.push(JSON.stringify(a)) }, null, {}, {});
  return out.join("\n");
};

for (const [name, src] of Object.entries(PROGRAMS)) {
  const jsc = new vm.Script(`(function (exports, require, module, __filename, __dirname) { ${src}\n})`).createCachedData();
  const [file] = analyzeBinary(new Uint8Array(jsc), `${name}.jsc`).files;
  assert.equal(file.error, undefined, name);
  assert.equal(run(file.code), run(src), `${name}:\n${file.code}`);
}
console.log(`jsc: ok (${Object.keys(PROGRAMS).length} programs)`);
