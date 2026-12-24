import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { unsafePathReason, writeEntries } from "../../src/binary/extract.mjs";

/** A sandbox holding an `out` folder, so an escape would land somewhere we can see. */
function sandbox(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "unspooler-extract-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return { dir, out: path.join(dir, "out") };
}
const entry = (name, data = "x") => ({ path: name, data });

const UNSAFE = [
  "", "/etc/x", "../x", "a/../../x", "a/..", "./x", "a//x", "a/", "..\\x", "a\\..\\..\\x",
  "C:/x", "C:x", "x.js:stream", "\\\\host\\share\\x", "a\0b", "a\nb", "x.", "x ", ".. /x", "CON", "nul.js", "a/COM1.txt",
];
const SAFE = ["main.js", "lib/deep/er/a.jsc", ".hidden", "..x", "a..b", "...x", "__proto__", "constructor", "consol.js", "café/日本.js", "with space.js"];

test("unsafe names are refused and ordinary names are not", () => {
  for (const name of UNSAFE) assert.notEqual(unsafePathReason(name), null, JSON.stringify(name));
  for (const name of SAFE) assert.equal(unsafePathReason(name), null, JSON.stringify(name));
  assert.notEqual(unsafePathReason(undefined), null);
});

test("hostile names write nothing outside or inside the output folder", (t) => {
  const { dir, out } = sandbox(t);
  const r = writeEntries(UNSAFE.map((n) => entry(n)), out);
  assert.deepEqual(r.written, []);
  assert.equal(r.skipped.length, UNSAFE.length);
  assert.deepEqual(fs.readdirSync(dir), ["out"]);
  assert.deepEqual(fs.readdirSync(out), []);
});

test("safe names are written with their exact bytes", (t) => {
  const { out } = sandbox(t);
  const bytes = Uint8Array.from([0, 255, 10, 13]);
  const r = writeEntries([...SAFE.map((n) => entry(n, n)), entry("bin/raw", bytes)], out);
  assert.deepEqual(r.skipped, []);
  for (const n of SAFE) assert.equal(fs.readFileSync(path.join(out, n), "utf8"), n);
  assert.deepEqual(new Uint8Array(fs.readFileSync(path.join(out, "bin/raw"))), bytes);
});

test("entries without data are reported with their note, not created", (t) => {
  const { out } = sandbox(t);
  const r = writeEntries([{ path: "link", data: null, note: "symlink to /etc" }, entry("empty", "")], out);
  assert.deepEqual(r, { written: ["empty"], skipped: [{ path: "link", reason: "symlink to /etc" }] });
});

test("repeated names and file/folder clashes keep the first entry", (t) => {
  const { out } = sandbox(t);
  const r = writeEntries([entry("a", "first"), entry("a", "second"), entry("a/b", "inside"), entry("d/e"), entry("d")], out);
  assert.deepEqual(r.written, ["a", "d/e"]);
  assert.equal(r.skipped.length, 3);
  assert.equal(fs.readFileSync(path.join(out, "a"), "utf8"), "first");
});

test("a folder that already holds something, such as a link, is refused", (t) => {
  const { dir, out } = sandbox(t);
  fs.mkdirSync(out);
  fs.symlinkSync(dir, path.join(out, "lib"), "junction");
  assert.throws(() => writeEntries([entry("lib/escaped.js")], out), /not empty/);
  assert.equal(fs.existsSync(path.join(dir, "escaped.js")), false);
});
