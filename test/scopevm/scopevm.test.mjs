// Lifting the scope-chain stack VM: the one real sample, and self-built ones.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { devirtualizeScopeVm, isScopeVm } from "../../src/scopevm/index.mjs";
import { loadSandbox } from "../../src/unspool/sandbox.mjs";
import { unspool } from "../../src/unspool/engine.mjs";
import { build } from "./build.mjs";
import { PROGRAMS } from "./programs.mjs";

const QuickJS = await loadSandbox();
const sample = fs.readFileSync(new URL("./fixtures/add.obf.js", import.meta.url), "utf8");

/** only ever given programs from this directory */
async function output(code) {
  const lines = [];
  await vm.runInNewContext(code, { console: { log: (...a) => lines.push(a.map(String).join(" ")) } }, { timeout: 5000 });
  await new Promise((r) => setTimeout(r, 20));
  return lines.join("\n");
}

test("the reported sample comes back as its source", async () => {
  const r = await unspool(sample);
  assert.equal(r.code.trim(), "function add(a, b) {\n  return a + b;\n}\nadd(2, 3);");
  assert.equal(r.steps[0].technique, "vm");
  assert.equal(r.trace, null);
  assert.match(r.disassembly, /3:  s0 = s0 \+ s1/);
});

for (const [name, source] of Object.entries(PROGRAMS)) {
  test(`self-built: ${name}`, async () => {
    const expected = await output(`(async()=>{${source}})()`);
    assert.ok(expected);
    for (let seed = 1; seed <= 6; seed++) {
      const code = build(source, seed);
      assert.equal(await output(code), expected, "the test build itself is wrong");
      const r = devirtualizeScopeVm(code, { QuickJS });
      assert.ok(r.stats.ok, r.notes.join());
      assert.equal(await output(r.code), expected, r.code);
      assert.doesNotMatch(r.code, /switch|__ti|Reflect/);
    }
  });
}

test("a handler that is not understood leaves the input alone and says why", async () => {
  for (const GETP of ["z.push(mystery(z));break;", "z.length=0;g.x=z;break;", "p=q();break;", "for(const x of z)q();break;"]) {
    const code = build(PROGRAMS.objects, 3, { GETP });
    assert.ok(isScopeVm(code));
    const r = devirtualizeScopeVm(code, { QuickJS });
    assert.equal(r.stats.ok, false);
    assert.equal(r.code, code);
    assert.match(r.notes[0], /^VM devirtualization failed: (?!internal)/);
  }
  const whole = await unspool(build(PROGRAMS.objects, 3, { GETP: "z.push(mystery(z));break;" }));
  assert.ok(whole.notes.some((n) => n.startsWith("VM devirtualization failed")));
});

test("other statements in the file are kept", async () => {
  const code = `console.log("before");\n${build(PROGRAMS.logic, 5)};\nvar out = "after";`;
  const r = devirtualizeScopeVm(code, { QuickJS });
  assert.ok(r.stats.ok, r.notes.join());
  assert.match(r.code, /before[\s\S]*pick[\s\S]*after/);
});

test("ordinary code is not mistaken for this VM", () => {
  for (const code of ["", "var x = 1;", "(((", "function f(){try{Reflect.apply(g,null,[]);switch(1){case 1:}}catch(e){}}"]) assert.equal(isScopeVm(code), false);
});
