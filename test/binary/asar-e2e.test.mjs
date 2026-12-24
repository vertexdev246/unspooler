// Self-made .asar packages, from detection to decompiled source on disk.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isAsar, readAsar } from "../../src/binary/asar.mjs";
import { analyzeBinary } from "../../src/binary/index.mjs";
import { extractAsar } from "../../src/binary/extract.mjs";
import { frameAsar, makeAsar } from "./make-asar.mjs";

const fixture = (name) => fs.readFileSync(new URL(`./fixtures/${name}`, import.meta.url));
const jsc = fixture("greet.jsc");
const original = fixture("greet.js").toString();
const cli = fileURLToPath(new URL("../../tools/extract-asar.mjs", import.meta.url));

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "unspooler-asar-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
/** What one of our own programs prints. */
function output(code) {
  const lines = [];
  new Function("console", code)({ log: (...args) => lines.push(args.join(" ")) });
  return lines.join("\n");
}

test("a package of plain scripts is detected and read", () => {
  const bytes = makeAsar({ "package.json": "{}", "main.js": "start()", "lib/a.mjs": "export {}", "node_modules/d/i.js": "0" });
  assert.ok(isAsar(bytes));
  const r = analyzeBinary(bytes, "app.asar");
  assert.equal(r.kind, "asar");
  assert.deepEqual(r.files.map((f) => [f.path, f.code]), [["lib/a.mjs", "export {}"], ["main.js", "start()"]]);
});

test("other inputs are not taken for a package", () => {
  for (const bytes of [new Uint8Array(0), new Uint8Array(64), new Uint8Array(jsc), new TextEncoder().encode("const a = { b: 1 };")])
    assert.equal(isAsar(bytes), false);
  assert.equal(isAsar(makeAsar({ "main.js": "1" }).slice(0, 30)), false, "cut off inside the header");
});

test("bytecode in a package is decompiled to source that behaves the same", () => {
  const [file] = analyzeBinary(makeAsar({ "lib/greet.jsc": jsc })).files;
  assert.equal(file.error, undefined);
  assert.equal(output(original), "hello Ada! | hello Grace! hello Grace!");
  assert.equal(output(file.code), output(original));
});

test("bytecode is found under any name and inside node_modules", () => {
  const { files } = analyzeBinary(makeAsar({ "assets/logo.png": jsc, "node_modules/p/x.jsc": jsc, "icon.png": "not bytecode" }));
  assert.deepEqual(files.map((f) => [f.path, f.kind]), [["assets/logo.png", "jsc"], ["node_modules/p/x.jsc", "jsc"]]);
  for (const f of files) assert.equal(output(f.code), output(original));
});

test("damaged bytecode is reported and does not stop the rest", (t) => {
  const out = path.join(tempDir(t), "out");
  const r = extractAsar(makeAsar({ "bad.jsc": jsc.subarray(0, 200), "good.jsc": jsc }), out);
  assert.deepEqual(r.decompiled, ["good.jsc.js"]);
  assert.deepEqual(r.failed.map((f) => f.path), ["bad.jsc"]);
  assert.deepEqual(fs.readdirSync(out).sort(), ["bad.jsc", "good.jsc", "good.jsc.js"]);
});

test("extraction writes the files and the decompiled source", (t) => {
  const out = path.join(tempDir(t), "out");
  const r = extractAsar(makeAsar({ "main.js": "start()", "lib/greet.jsc": jsc }), out);
  assert.deepEqual(r.skipped, []);
  assert.equal(fs.readFileSync(path.join(out, "main.js"), "utf8"), "start()");
  assert.deepEqual(fs.readFileSync(path.join(out, "lib/greet.jsc")), jsc);
  assert.equal(output(fs.readFileSync(path.join(out, "lib/greet.jsc.js"), "utf8")), output(original));
});

test("a hostile package cannot write outside its folder", (t) => {
  const dir = tempDir(t);
  const file = { size: 1, offset: "0" };
  const up = { files: { "escaped.js": file } };
  const bytes = frameAsar({
    files: {
      "../escaped.js": file, "..": up, ".": up, "a\\..\\..\\escaped.js": file, [`${dir}/escaped.js`]: file, "C:escaped.js": file,
      // a link followed by a file "inside" it
      lib: { link: ".." }, "lib/escaped.js": file,
      outside: { size: 10, offset: "-20" }, gone: { unpacked: true, size: 1 }, none: null,
      "ok.js": file,
    },
  }, Buffer.from("x"));
  const r = extractAsar(bytes, path.join(dir, "out"));
  assert.deepEqual(r.written, ["ok.js"]);
  assert.equal(r.skipped.length, readAsar(bytes).length - 1);
  assert.deepEqual(fs.readdirSync(dir), ["out"]);
  assert.deepEqual(fs.readdirSync(path.join(dir, "out")), ["ok.js"]);
});

test("a hostile .jsc name does not carry its decompiled source out", (t) => {
  const dir = tempDir(t);
  const r = extractAsar(makeAsar({ "../greet.jsc": jsc, "C:greet.jsc": jsc }, { raw: true }), path.join(dir, "out"));
  assert.deepEqual([r.written, r.decompiled], [[], []]);
  assert.deepEqual(fs.readdirSync(dir), ["out"]);
});

test("the command line tool extracts, decompiles and refuses other files", (t) => {
  const dir = tempDir(t);
  const archive = path.join(dir, "app.asar");
  const out = path.join(dir, "out");
  const run = (...args) => spawnSync(process.execPath, [cli, ...args], { encoding: "utf8" });
  fs.writeFileSync(archive, makeAsar({ "lib/greet.jsc": jsc }));
  const ok = run(archive, out);
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /2 files written, 1 decompiled, 0 skipped, 0 failed/);
  assert.equal(output(fs.readFileSync(path.join(out, "lib/greet.jsc.js"), "utf8")), output(original));
  assert.match(run(archive, out).stderr, /not empty/);
  assert.match(run(cli, path.join(dir, "other")).stderr, /not an asar archive/);
  assert.equal(run().status, 2);
});
