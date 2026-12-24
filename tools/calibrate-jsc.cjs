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
// common names no global object leads to (iterator results, generator methods, ...)
for (const n of ("next return throw done value raw get set then catch finally resolve reject status reason message name length " +
  "constructor prototype default key index input groups indices code errors cause source flags lastIndex toString valueOf toJSON " +
  "exports require module __filename __dirname arguments callee caller this args data id type result error callback options").split(" ")) names.add(n);
const probes = [(function* () {})(), (async function* () {})(), [][Symbol.iterator](), "".matchAll(/a/g), new Map().keys(), new Set().keys()];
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
for (const p of probes) for (let o = p; o; o = Object.getPrototypeOf(o)) for (const k of Object.getOwnPropertyNames(o)) names.add(k);
names.delete("__proto__"); // compiles to a different operation
for (const n of names) if (/^(0|[1-9]\d*)$/.test(n)) names.delete(n); // these compile to numbers, not strings

const list = [...names];
const src = "(function (o) {" + list.map((n) => "o[" + JSON.stringify(n) + "];").join("") + "})";
const prog = new Program(new vm.Script(src).createCachedData(), {});
let fn = prog.sfi(prog.h.objs[0]);
const first = prog.poolVal(fn.bc, 0);
if (first.kind === "sfi") fn = prog.sfi(first.obj);

// constant-pool order follows source order, one entry per distinct name
if (((fn.bc.pool.words.length - 2) | 0) !== list.length) throw new Error(`calibration misaligned: ${fn.bc.pool.words.length - 2} constants for ${list.length} names`);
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

// Runtime function / intrinsic ids and private root symbols differ per V8 release.
// Read them from this build's own disassembly of a script written here.
const PROBE = `
var f1 = function (a) { const c = 1; try { c = 2 } catch {} var {x, ...r} = a; var [p,, q = 1, ...s] = []; var {} = a }; f1({});
var f2 = function () { class A { #p; #m() {} get #g() { return 1 } set #g(v) {} static t() { A.#m() } t(o) { o.#m(); this.#m = 1 } w() { this.#g = this.#g } u(k) { super.x = 1; super[k] = 2; return super[k] } } return new A() }; f2();
var f3 = function (o) { return {a: 1, get d() { return 1 }, set d(v) {}, get [o]() {}, set [o](v) {}, ...o, get b() { return 1 }, set b(v) {}, c: class {}} }; f3("k");
var f4 = async function (a) { for await (const x of a) { await x } return 1 }; f4([]);
var f5 = async function* (a) { yield 1; yield* a; return 2 }; (async () => { for await (const v of f5([])); })();
var f7 = async function (a) { try { await a } catch {} }; f7();
var f8 = async function* (a) { try { await a } catch {} }; f8().next();
var f9 = function (p, k) { try { return [{__proto__: p, a: k}, class { static [k]() {} }] } catch {} }; f9({}, "k");
var f10 = function (o, a) { try { o.m(1, ...a, 2) } catch {} }; f10({m(){}}, []);
var f6 = function* (a) { yield a; yield* a; const [z] = a; f(...a); new f(...a, 1) }; try { [...f6([1])] } catch {}
`;
const tmp = fs.mkdtempSync(path.join(require("os").tmpdir(), "jsc-cal-"));
fs.writeFileSync(path.join(tmp, "probe.js"), PROBE);
const dis = require("child_process").execFileSync(process.execPath,
  ["--print-bytecode", "--no-lazy", "--no-flush-bytecode", path.join(tmp, "probe.js")],
  { encoding: "utf8", maxBuffer: 1 << 28 });
fs.rmSync(tmp, { recursive: true, force: true });
const rt = { runtime: {}, intrinsic: {}, js: {}, syms: {} };
for (const m of dis.matchAll(/: ((?:[0-9a-f]{2} )+)\s*(InvokeIntrinsic|CallRuntime|CallJSRuntime) \[_?(\w+)\]/g)) {
  const b = m[1].trim().split(" ").map((x) => parseInt(x, 16));
  if (b[0] <= 1) continue; // wide prefix
  if (m[2] === "InvokeIntrinsic") rt.intrinsic[b[1]] = m[3];
  else if (m[2] === "CallRuntime") rt.runtime[b[1] | (b[2] << 8)] = m[3];
  else rt.js[b[1]] = m[3];
}
const rootsOf = (code) => {
  const p = new Program(new vm.Script(code).createCachedData(), {});
  const out = [];
  for (const o of p.h.objs) {
    if (o.words[0]?.idx !== p.sfiMap) continue;
    for (const w of p.sfi(o).bc?.pool?.words.slice(2) ?? []) if (w?.t === "root") out.push(`root:${w.idx}`);
  }
  return out;
};
const [cf] = rootsOf("(class { x = 1 })");
if (cf) rt.syms[cf] = "class_fields";
const [ai, it] = rootsOf("(async function (a) { for await (const x of a); })");
if (ai) rt.syms[ai] = "Symbol.asyncIterator";
if (it) rt.syms[it] = "Symbol.iterator";
// `{ [k]: v }` starts from the shared empty boilerplate, a bare root
const [eo] = rootsOf("(function (k) { return { [k]: 1 }; })");
if (eo) rt.syms[eo] = "empty_object";
// a plain script (no module wrapper) declares its functions through one more runtime call
{
  const p = new Program(new vm.Script("function zz() {}").createCachedData(), {});
  const { disasm } = require(path.join(root, "src/disasm.js"));
  const call = disasm(p.sfi(p.h.objs[0]).bc.bytes).find((i) => i.name === "CallRuntime");
  if (call) rt.runtime[call.ops[0]] = "DeclareGlobals";
}
// which roots are null and the array hole
const elements = (code) => {
  const p = new Program(new vm.Script(code).createCachedData(), {});
  for (const o of p.h.objs) if (o.words[0]?.t === "root" && (o.words[0].idx === 12 || o.words[0].idx === 13) && o.words[1]?.t === "raw" && o.words.length === 4) return o.words.slice(2);
  return [];
};
const nul = elements("x([null, 1])")[0];
const hole = (() => { for (const o of new Program(new vm.Script("x([1, , 2])").createCachedData(), {}).h.objs) if (o.words[0]?.t === "root" && (o.words[0].idx === 12 || o.words[0].idx === 13) && o.words.length === 5) return o.words[3]; })();
if (nul?.t === "root") rt.syms[`root:${nul.idx}`] = "null";
if (hole?.t === "root") rt.syms[`root:${hole.idx}`] = "hole";
(db.runtime ??= {})[prog.vhash] = rt;
fs.writeFileSync(file, JSON.stringify(db));
console.log(`V8 ${process.versions.v8}: version hash ${prog.vhash}, ${added} built-in strings`);
