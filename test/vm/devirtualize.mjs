// Behavioural test of the VM devirtualizer on committed js-confuser-vm builds
// (fixtures/*.obf.js.gz, comments stripped). The lifted program must print
// exactly what the original prints. Needs no js-confuser-vm checkout.
import assert from "node:assert/strict";
import fs from "node:fs";
import zlib from "node:zlib";
import vm from "node:vm";
import { createRequire } from "node:module";
import { devirtualize, isJsConfuserVm, classifyHandlers } from "../../src/vm/index.mjs";

const at = (name) => new URL(`./fixtures/${name}`, import.meta.url);
const output = (code) => {
  const lines = [];
  const log = (...a) => lines.push(a.map((x) => (typeof x === "object" ? JSON.stringify(x) : String(x))).join(" "));
  vm.runInNewContext(code, { console: { log }, atob }, { timeout: 10000 });
  return lines.join("\n");
};

const builds = {
  default: "program.js",
  encodings: "program.js",
  handlers: "program.js",
  flattening: "program.js",
  dispatcher: "program.js",
  "self-modifying": "program.js",
  everything: "simple.js",
  "everything-macro": "simple.js",
};

let failed = 0;
for (const [name, source] of Object.entries(builds)) {
  try {
    const obfuscated = zlib.gunzipSync(fs.readFileSync(at(`${name}.obf.js.gz`))).toString();
    assert.ok(isJsConfuserVm(obfuscated), "not detected");
    const r = devirtualize(obfuscated);
    assert.ok(r.stats.ok, r.notes.join("\n"));
    assert.equal(output(r.code), output(fs.readFileSync(at(source), "utf8")));
    assert.ok(r.disassembly.length > 100, "no disassembly");
    assert.ok(r.code.length < 6000, "output still looks like the VM");
    console.log(`  ok   ${name} (${r.stats.instructions} instructions, ${r.stats.timings.total} ms)`);
  } catch (e) {
    failed++;
    console.log(`  FAIL ${name}: ${e.message}`);
  }
}

// inputs that are not such a VM are refused, untouched
for (const input of ["", "var x = 1;", "function f() { try { g(); } catch (e) {} }", "((("]) {
  assert.equal(isJsConfuserVm(input), false);
  const r = devirtualize(input);
  assert.equal(r.stats.ok, false);
  assert.equal(r.code, input);
  assert.ok(r.notes.length);
}

// running out of budget is reported, never turned into partial output
{
  const obfuscated = zlib.gunzipSync(fs.readFileSync(at("default.obf.js.gz"))).toString();
  const r = devirtualize(obfuscated, { maxSteps: 2000 });
  assert.equal(r.stats.ok, false);
  assert.equal(r.code, obfuscated);

  // the generic handler classification is usable on its own
  const parser = createRequire(import.meta.url)("@babel/parser");
  const vmInfo = classifyHandlers(parser.parse(obfuscated, { allowReturnOutsideFunction: true }));
  const first = vmInfo.decode(vmInfo.entry);
  assert.ok(Array.isArray(first.effects) && typeof first.next === "number");
}
console.log("  ok   rejection and classification checks");
process.exit(failed ? 1 : 0);
