import assert from "node:assert/strict";
import { isAsar, readAsar } from "../src/binary/asar.mjs";
import { analyzeBinary } from "../src/binary/index.mjs";

function makeAsar(files) {
  const tree = { files: {} };
  const blobs = [];
  let offset = 0;
  for (const [path, text] of Object.entries(files)) {
    const parts = path.split("/");
    let node = tree;
    for (const dir of parts.slice(0, -1)) node = node.files[dir] ??= { files: {} };
    const data = Buffer.from(text);
    node.files[parts.at(-1)] = { size: data.length, offset: String(offset) };
    offset += data.length;
    blobs.push(data);
  }
  const json = Buffer.from(JSON.stringify(tree));
  const padded = Math.ceil(json.length / 4) * 4;
  const head = Buffer.alloc(16 + padded);
  head.writeUInt32LE(4, 0);
  head.writeUInt32LE(padded + 8, 4);
  head.writeUInt32LE(padded + 4, 8);
  head.writeUInt32LE(json.length, 12);
  json.copy(head, 16);
  return new Uint8Array(Buffer.concat([head, ...blobs]));
}

const archive = makeAsar({ "main.js": "console.log(1)", "lib/a.js": "module.exports = 2", "node_modules/x/i.js": "0", "logo.png": "png" });
assert.ok(isAsar(archive));
assert.equal(readAsar(archive).length, 4);
const r = analyzeBinary(archive, "app.asar");
assert.equal(r.kind, "asar");
assert.deepEqual(r.files.map((f) => [f.path, f.code]), [["lib/a.js", "module.exports = 2"], ["main.js", "console.log(1)"]]);
assert.ok(!isAsar(new TextEncoder().encode("const a = 1; // plain source")));
assert.equal(analyzeBinary(new TextEncoder().encode("let a"), "a.js").kind, "text");
console.log("asar: ok");

// hostile headers: traversal names and non-object entries are reported, never read or thrown on
function raw(tree) {
  const json = Buffer.from(JSON.stringify(tree));
  const padded = Math.ceil(json.length / 4) * 4;
  const head = Buffer.alloc(16 + padded);
  head.writeUInt32LE(4, 0);
  head.writeUInt32LE(padded + 8, 4);
  head.writeUInt32LE(padded + 4, 8);
  head.writeUInt32LE(json.length, 12);
  json.copy(head, 16);
  return new Uint8Array(head);
}
const file = { size: 0, offset: "0" };
const hostile = readAsar(raw({ files: { "../../x": file, "..": { files: { y: file } }, "a\\b": file, n: null, s: "text" } }));
assert.equal(hostile.length, 5);
assert.ok(hostile.every((e) => e.data === null && e.note));
console.log("asar hostile: ok");
