// Decompiles the .jsc of every program and runs the result: it must print what
// the original prints. Parsing alone would not show a wrong operand or lost call.
import test from "node:test";
import assert from "node:assert/strict";
import { decompileJsc } from "../../src/binary/jsc.mjs";
import { compile, names, run, source } from "./harness.mjs";

// Runtime ids and built-in strings differ per V8 build, and only this one is calibrated
// (see tools/calibrate-jsc.cjs).
const skip = process.versions.v8.startsWith("12.4.254.21-node") ? false : `no table shipped for V8 ${process.versions.v8}`;

for (const name of names) {
  test(`decompiled ${name} behaves like its source`, { skip }, () => {
    const want = run(source(name));
    assert.equal(want.error, "");
    assert.notEqual(want.stdout, "");
    const { code } = decompileJsc(new Uint8Array(compile(source(name))));
    const got = run(code);
    assert.deepEqual(got, want, code);
  });
}
