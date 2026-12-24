import assert from "node:assert/strict";
import { unwrapEncoding } from "../src/extra/encodings.mjs";

const src = 'console.log("héllo", 1 + 2);';
const bytes = [...Buffer.from(src, "utf8")];
const bits = bytes.map((b) => b.toString(2).padStart(8, "0")).join("");

const cases = {
  url: "javascript:" + encodeURIComponent(src),
  data: "data:text/javascript;base64," + Buffer.from(src, "utf8").toString("base64"),
  html: `<html><script type="application/json">{}</script><script>${src}</script></html>`,
  hangul: "x[`" + [...bits].map((b) => (b === "0" ? "\uffa0" : "\u3164")).join("") + "`]",
  binary: bits.replace(/.{8}/g, "$& "),
};
for (const [name, input] of Object.entries(cases)) assert.equal(unwrapEncoding(input)?.code, src, name);

for (const plain of [src, "const a = 1;", "0 1 0 1", "<div>not a script</div>"]) assert.equal(unwrapEncoding(plain), null, plain);
console.log("encodings: ok");
