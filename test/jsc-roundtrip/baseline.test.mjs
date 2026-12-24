// Proves the corpus is a fair yardstick before any decompiler is involved: the
// .jsc of every program, run by V8 without its source, prints what the original does.
import test from "node:test";
import assert from "node:assert/strict";
import { compile, names, run, runBytecode, source } from "./harness.mjs";

for (const name of names) {
  test(`bytecode of ${name} runs like its source`, () => {
    const want = run(source(name));
    assert.equal(want.error, "");
    assert.notEqual(want.stdout, "");
    assert.deepEqual(runBytecode(compile(source(name))), want);
  });
}
