#!/usr/bin/env node
/**
 * Learn the read-only-heap string addresses of one V8 build, so .jsc files made
 * by that build decompile with real names. Run it WITH that build:
 *   node tools/calibrate-jsc.cjs
 *   ELECTRON_RUN_AS_NODE=1 path/to/electron tools/calibrate-jsc.cjs
 * It only compiles a script this file generates; it never reads a target file.
 */
const v8 = require("v8");
const vm = require("vm");
const fs = require("fs");
const path = require("path");
v8.setFlagsFromString("--no-lazy");
v8.setFlagsFromString("--no-flush-bytecode");

const root = path.join(__dirname, "../src/binary/jscdec");
const file = path.join(root, "templates/ro-multi.json");
const db = JSON.parse(fs.readFileSync(file, "utf8"));
const { Program } = require(path.join(root, "src/program.js"));

// candidate names: everything already known plus every property this runtime exposes
const names = new Set(db.strs);
const seen = new Set();
(function walk(o, depth) {
  if (!o || (typeof o !== "object" && typeof o !== "function") || seen.has(o) || depth > 3) return;
  seen.add(o);
  for (const k of Object.getOwnPropertyNames(o)) {
    names.add(k);
    let v;
    try { v = Object.getOwnPropertyDescriptor(o, k).value; } catch {}
    walk(v, depth + 1);
  }
  walk(Object.getPrototypeOf(o), depth);
})(globalThis, 0);
names.delete("__proto__"); // compiles to a different operation

const list = [...names];
const src = "(function (o) {" + list.map((n) => "o[" + JSON.stringify(n) + "];").join("") + "})";
const prog = new Program(new vm.Script(src).createCachedData(), {});
let fn = prog.sfi(prog.h.objs[0]);
const first = prog.poolVal(fn.bc, 0);
if (first.kind === "sfi") fn = prog.sfi(first.obj);

// constant-pool order follows source order, one entry per distinct name
const table = {};
const index = new Map(db.strs.map((s, i) => [s, i]));
let added = 0;
for (let i = 0; i < list.length; i++) {
  // read the raw pool word: an already-"resolved" name may come from another build's table
  const w = fn.bc.pool.words[2 + i];
  const key = w?.t === "ro" ? `ro:${w.chunk}:${w.off}` : w?.t === "root" ? `root:${w.idx}` : null;
  if (!key) continue;
  if (!index.has(list[i])) { index.set(list[i], db.strs.push(list[i]) - 1); }
  table[key] = index.get(list[i]);
  added++;
}
db.tables[prog.vhash] = table;
fs.writeFileSync(file, JSON.stringify(db));
console.log(`V8 ${process.versions.v8}: version hash ${prog.vhash}, ${added} built-in strings`);
