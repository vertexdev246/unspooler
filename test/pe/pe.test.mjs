// Lifting stack VMs by specializing them to their bytecode, and undoing
// function wrappers: self-built inputs, and one script through real tools.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { devirtualizeStackVm, devirtualizeDeep } from "../../src/pe/index.mjs";
import { unspool } from "../../src/unspool/engine.mjs";
import { build } from "./build.mjs";
import { PROGRAMS } from "./programs.mjs";

/** only ever given files from this directory, and what became of them */
function output(code, browser = false) {
  const lines = [];
  const context = { console: { log: (...a) => lines.push(a.map(String).join(" ")) }, atob, btoa, TextDecoder, TextEncoder, setTimeout: () => 0, setInterval: () => 0, clearTimeout() {}, clearInterval() {} };
  if (browser) context.window = context.global = context.self = context, context.process = {};
  vm.runInNewContext(code, context, { timeout: 5000 });
  return lines.join("\n");
}

for (const [name, source] of Object.entries(PROGRAMS)) for (const mode of ["whole", "functions", "steps"]) {
  test(`self-built: ${name}, ${mode}`, () => {
    const expected = output(source);
    assert.ok(expected);
    for (let seed = 1; seed <= 4; seed++) {
      const code = build(source, seed, { mode });
      assert.equal(output(code), expected, "the test build itself is wrong");
      const r = devirtualizeStackVm(code);
      assert.ok(r.stats.ok, `${r.notes.join()} (seed ${seed})`);
      assert.equal(output(r.code), expected, r.code);
      assert.doesNotMatch(r.code, /atob|\bswitch\b|getPrototypeOf|Symbol/, r.code);
    }
  });
}

test("loops and declarations come back as they were written", () => {
  const { code } = devirtualizeStackVm(build(PROGRAMS.control, 3, { mode: "functions" }));
  assert.match(code, /function pick\(p0\s*, p1\)/);
  assert.match(code, /for \(var \w+ of p0\)/);
  assert.match(devirtualizeStackVm(build(PROGRAMS.objects, 3)).code, /for \(var \w+ in \w+\)/);
  assert.match(devirtualizeStackVm(build("const list = [1, 2]; let n = list.length; console.log(n + 1);", 2, { mode: "steps" })).code, /const list = \[1, 2\];\s*let n = list\.length;/);
});

test("two variables that look alike are not mixed up", () => {
  // the first round of the loop is a copy of its own, with its own error variable
  const { code } = devirtualizeStackVm(build(PROGRAMS.errors, 1));
  assert.match(output(code), /^no 2\|ok 1\|ok 3/);
});

const source = fs.readFileSync(new URL("./fixtures/source.js", import.meta.url), "utf8");
for (const file of ["afterpack-light", "afterpack-extreme", "estrogen-vm", "jscvm-low", "jscvm-high", "webfuscator-max"]) {
  test(`one script through ${file}`, async () => {
    const r = await unspool(fs.readFileSync(new URL(`./fixtures/${file}.js`, import.meta.url), "utf8"));
    assert.deepEqual(r.errors, []);
    assert.equal(output(r.code), output(source));
    assert.ok(r.code.length < source.length * 2, `${r.code.length} characters`);
    for (const s of ["pepper-2024", "charCodeAt", "Clock is odd"]) assert.ok(r.code.includes(s), `${s} is missing in\n${r.code}`);
  });
}

test("ordinary code is left alone", async () => {
  const r = await unspool(source);
  assert.ok(!r.steps.some((s) => /bytecode|wrapper/i.test(s.title)), r.steps.map((s) => s.title).join());
  assert.equal(output(r.code), output(source));
});

// interpreters that call themselves
for (const name of ["cy-jsvmp", "vmx", "twisted", "faceless-jsvmp", "obfuscatejs-low", "obfuscatejs-paranoid", "tsvmp"]) {
  test(`nested interpreter: ${name}`, () => {
    const code = fs.readFileSync(new URL(`../../web/samples/${name}.js`, import.meta.url), "utf8");
    const r = devirtualizeDeep(code);
    assert.ok(r.stats.ok, r.notes.join());
    assert.ok(output(code, true));
    assert.equal(output(r.code, true), output(code, true));
    assert.ok(r.code.length < code.length / 3, `${r.code.length} characters`);
  });
}

test("ordinary code is no nested interpreter", () => {
  const r = devirtualizeDeep(source);
  assert.equal(output(r.stats.ok ? r.code : source), output(source));
  for (const program of Object.values(PROGRAMS)) assert.ok(!devirtualizeDeep(program).stats.ok);
});
