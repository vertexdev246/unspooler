"use strict";
// Child process of harness.mjs: compile <in.js> <out.jsc> | run <in.js> | run-jsc <in.jsc>
const fs = require("node:fs");
const v8 = require("node:v8");
const vm = require("node:vm");
const Module = require("node:module");

// Same flags as bytenode: compile every function eagerly and keep its bytecode.
v8.setFlagsFromString("--no-lazy");
v8.setFlagsFromString("--no-flush-bytecode");

const [mode, input, output] = process.argv.slice(2);
const start = (script) => {
  const m = { exports: {} };
  script.runInThisContext().call(m.exports, m.exports, require, m, "program.js", ".");
};

if (mode === "compile") {
  const script = new vm.Script(Module.wrap(fs.readFileSync(input, "utf8")), { filename: "program.js" });
  fs.writeFileSync(output, script.createCachedData());
} else if (mode === "run") {
  start(new vm.Script(Module.wrap(fs.readFileSync(input, "utf8")), { filename: "program.js" }));
} else if (mode === "run-jsc") {
  const cachedData = fs.readFileSync(input);
  // V8 checks the source length stored at byte 8, so stand in blanks for it.
  const script = new vm.Script(" ".repeat(cachedData.readUInt32LE(8)), { cachedData, filename: "program.js" });
  if (script.cachedDataRejected) throw new Error("V8 rejected the bytecode");
  start(script);
}
