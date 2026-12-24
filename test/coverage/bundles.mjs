// src/extra/bundles.mjs against real webpack 4 / 5, browserify and esbuild
// output (test/coverage/fixtures). The recovered modules are linked again by a
// tiny loader and must print what the bundle printed.
import assert from "node:assert";
import fs from "node:fs";
import vm from "node:vm";
import { unpackBundle } from "../../src/extra/bundles.mjs";

const dir = new URL("fixtures/", import.meta.url);
const output = (code, globals = {}) => {
  const lines = [];
  const sandbox = { console: { log: (...a) => lines.push(a.join(" ")) }, ...globals };
  sandbox.self = sandbox.window = sandbox;
  vm.runInNewContext(code, sandbox, { timeout: 5000 });
  return lines.join("\n");
};

/** link the unpacked modules again and run the entry */
function relink({ type, modules, entry }) {
  const fn = (m, params) => `function(${params}){\n${m.code}\n}`;
  if (type === "browserify") {
    const table = modules.map((m) => `${JSON.stringify(m.id)}:[${fn(m, "require,module,exports")},${JSON.stringify(m.deps)}]`);
    return `var t={${table}},c={};function load(id){if(c[id])return c[id].exports;var m=c[id]={exports:{}};t[id][0](function(n){return load(t[id][1][n])},m,m.exports);return m.exports}load(${JSON.stringify(entry)});`;
  }
  if (type === "webpack") {
    const table = modules.map((m) => `${JSON.stringify(m.id)}:${fn(m, "module,exports,__webpack_require__")}`);
    return `var t={${table}},c={};function __webpack_require__(id){if(c[id])return c[id].exports;var m=c[id]={exports:{}};t[id].call(m.exports,m,m.exports,__webpack_require__);return m.exports}
__webpack_require__.r=function(){};__webpack_require__(${JSON.stringify(entry)});`;
  }
  // esbuild: each wrapped module is reached through its lazy binding
  const lazy = modules.filter((m) => m.id !== entry).map((m) => `var ${m.binding},c_${m.binding};${m.binding}=function(){if(!c_${m.binding}){c_${m.binding}={exports:{}};(function(exports,module){\n${m.code}\n})(c_${m.binding}.exports,c_${m.binding})}return c_${m.binding}.exports};`);
  return `${lazy.join("\n")}\n${modules.find((m) => m.id === entry).code}`;
}

const expected = {
  "browserify.js": ["browserify", 4],
  "browserify-min.js": ["browserify", 4],
  "webpack4-p.js": ["webpack", 4],
  "webpack4-d.js": ["webpack", 4],
  "webpack4-n.js": ["webpack", 4],
  "webpack5-production.js": ["webpack", 4],
  "webpack5-development.js": ["webpack", 4],
  "webpack5-none.js": ["webpack", 4],
  "webpack5-web.js": ["webpack", 4],
  "esbuild-cjs.js": ["esbuild", 4],
  "esbuild-min.js": ["esbuild", 4],
  "esbuild-mixed.js": ["esbuild", 2],
};
for (const [name, [type, count]] of Object.entries(expected)) {
  const code = fs.readFileSync(new URL(name, dir), "utf8");
  const started = performance.now();
  const r = unpackBundle(code);
  const ms = performance.now() - started;
  assert.ok(r, `${name}: not recognised`);
  assert.equal(r.type, type, name);
  assert.equal(r.modules.length, count, name);
  assert.ok(r.modules.some((m) => m.id === r.entry), `${name}: entry ${r.entry} is not a module`);
  assert.equal(output(relink(r)), output(code), `${name}: the unpacked modules behave differently`);
  console.log(`ok ${name}: ${count} modules, entry ${r.entry}, ${ms.toFixed(0)} ms`);
}

// chunks have modules but no entry
for (const chunk of [
  `(self.webpackChunkapp = self.webpackChunkapp || []).push([[7], { 12: (e, t, n) => { t.x = n(13) }, 13: (e) => { e.exports = 1 } }]);`,
  `(window["webpackJsonp"] = window["webpackJsonp"] || []).push([[1], [function (e, t) { t.x = 1 }, function (e) { e.exports = 2 }]]);`,
  `"use strict";exports.id=5;exports.ids=[5];exports.modules={9:(e,t)=>{t.y=2},10:(e,t)=>{t.y=3}};`,
]) {
  const r = unpackBundle(chunk);
  assert.equal(r?.type, "webpack-chunk", chunk);
  assert.equal(r.modules.length, 2);
  assert.equal(r.entry, null);
}
console.log("ok webpack chunks");

// renaming a parameter must not capture a name the module already uses
{
  const r = unpackBundle(`webpackJsonp([0], [function (e, t, n) { var module = 1; t.v = module + e.id; }]);`);
  assert.match(r.modules[0].code, /e\.id/);
}

// ordinary programs are left alone
for (const code of [
  "var a = 1; console.log(a)",
  "!function(x){ x() }({ 1: function () {} });",
  "var handlers = { a: function () {} }; function run(k) { return handlers[k]() }",
  "module.exports = { a: () => 1 };",
  "const f = (a) => () => a; var g = f(1); console.log(g())",
  "(function(){})({}, {}, [1])",
  "this is not javascript {",
]) assert.equal(unpackBundle(code), null, code);
console.log("ok non-bundles return null");

// nothing in the input runs
globalThis.__ran = false;
unpackBundle(`globalThis.__ran = true; (function(){function r(){}return r})()({1:[function(){globalThis.__ran=true},{}]},{},[1]);`);
assert.equal(globalThis.__ran, false);
console.log("ok input is never executed");

// object literals that an obfuscator moved into variables
{
  const b = unpackBundle(`var d={"./a":2};(function(){return function r(){}})()({1:[function(require){require("./a")},d],2:[function(){},{}]},{},[1]);`);
  assert.deepEqual(b?.modules[0].deps, { "./a": "2" });
  const e = unpackBundle(`var w=(cb,mod)=>()=>(mod||cb((mod={exports:{}}).exports,mod),mod.exports);var t={"src/a.js"(x,m){m.exports=1}};var a=w(t);console.log(a())`);
  assert.equal(e?.modules.length, 2);
  assert.equal(e.modules[0].id, "src/a.js");
  assert.doesNotMatch(e.modules[1].code, /src\/a\.js/);
}
console.log("ok hoisted tables");
