// Every program in the Examples menu (web/samples.js) must come out as
// test/samples/<key>.expected.js. The samples and the output
// are only ever compared as text, never run.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { siteSamples } from "./samples/load.mjs";
import { GROUPS } from "../web/supported.js";
import { unspool } from "../src/unspool/engine.mjs";
import { detectObfuscator } from "../src/detect.mjs";
import { deobfuscate } from "../src/deobf.mjs";

// these are recognised by their marks and undone without the sandbox
const DETECTED = {
  "js-confuser-low": { id: "js-confuser", confidence: "high", preset: "Low" },
  "javascript-obfuscator": { id: "javascript-obfuscator", confidence: "high", preset: "Medium" },
  jsfuck: { id: "jsfuck", confidence: "high", preset: undefined },
  packer: { id: "packer", confidence: "high", preset: undefined },
  jjencode: { id: "jjencode", confidence: "high", preset: undefined },
};

const expectedOutput = (key) =>
  fs.readFileSync(new URL(`./samples/${key}.expected.js`, import.meta.url), "utf8").replaceAll("\r\n", "\n").trimEnd();

/** Run fn with eval and Function replaced, and return how often it reached for them. */
function countCodeExecution(fn) {
  const real = { eval: globalThis.eval, Function: globalThis.Function };
  const proto = real.Function.prototype;
  let calls = 0;
  const trap = function () {
    calls++;
    throw new Error("tried to execute code from a string");
  };
  globalThis.eval = trap;
  globalThis.Function = trap;
  proto.constructor = trap; // what [].flat.constructor(...) reaches
  try {
    fn();
  } finally {
    globalThis.eval = real.eval;
    globalThis.Function = real.Function;
    proto.constructor = real.Function;
  }
  return calls;
}

test("the examples and the list of supported tools match", () => {
  const listed = GROUPS.flatMap((g) => g.tools.flatMap((x) => x.samples ?? []));
  assert.deepEqual([...listed].sort(), Object.keys(siteSamples).sort());
});

for (const [key, { code }] of Object.entries(siteSamples)) {
  test(`${key}: unspooled to the expected source`, async () => {
    const result = await unspool(code, { rename: true });
    assert.deepEqual(result.errors, []);
    assert.equal(result.code.trimEnd(), expectedOutput(key));
  });
}

for (const key of Object.keys(DETECTED)) {
  const { code } = siteSamples[key];
  test(`${key}: the obfuscator is detected`, () => {
    const { best } = detectObfuscator(code);
    assert.ok(best, "nothing detected");
    const { id, confidence, preset } = best;
    assert.deepEqual({ id, confidence, preset }, DETECTED[key]);
  });

  test(`${key}: the output is the expected source`, () => {
    const result = deobfuscate(code);
    assert.deepEqual(result.errors, []);
    assert.equal(result.code.trimEnd(), expectedOutput(key));
  });

  test(`${key}: the input is never executed`, () => {
    assert.equal(countCodeExecution(() => deobfuscate(code)), 0);
  });
}

test("plain source is not detected as obfuscated and is left alone", () => {
  const plain = 'function greet(name) {\n  return "Hello, " + name + "!";\n}\nconsole.log(greet("world"));';
  assert.equal(detectObfuscator(plain).best, null);
  assert.equal(deobfuscate(plain, { rename: false }).code.trimEnd(), plain);
});
