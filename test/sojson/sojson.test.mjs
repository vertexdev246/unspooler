import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { deobfuscate } from "../../src/deobf.mjs";
import { detectObfuscator } from "../../src/detect.mjs";
import { samples, readSample } from "./samples.mjs";
import { encodeV4, encodeV5, encodeV6, encodeV7, PLAIN, PROGRAM } from "./encode.mjs";

/** only for programs from encode.mjs — never for a public sample */
function run(code) {
  const lines = [];
  vm.runInNewContext(code, { window: {}, log: (x) => lines.push(x) }, { timeout: 5000 });
  return lines;
}

const EXPECTED = ["Hello, wörld / 2 / 三"];
for (const [edition, code] of [
  ["V4", encodeV4(PLAIN)],
  ["V5", encodeV5(PROGRAM)],
  ["V6", encodeV6(PROGRAM)],
  ["V7", encodeV7(PROGRAM)],
]) {
  test(`${edition}: same behaviour, readable source, no machinery left`, () => {
    assert.deepEqual(run(code), EXPECTED, "the generated input itself works");
    const best = detectObfuscator(code).best;
    assert.deepEqual([best.id, best.edition, best.supported], ["sojson", edition, true]);
    const r = deobfuscate(code, { rename: false });
    assert.deepEqual(r.errors, []);
    assert.deepEqual(r.stats.sojson.schemes, [edition]);
    assert.deepEqual(run(r.code), EXPECTED);
    assert.match(r.code, /Hello, /);
    assert.doesNotMatch(r.code, /_0xdec|_0xarr|_0xtab|fromCharCode|jsjiami|删除|PLbQk|never|switch/);
  });
}

test("V4: a payload with a top-level return keeps its function", () => {
  const code = encodeV4("log(1); if (true) return; log(2);");
  assert.deepEqual(run(deobfuscate(code).code), [1]);
});

test("V6 and V7: a rotation that cannot be proven leaves the strings alone and says so", () => {
  for (const code of [encodeV6(PROGRAM, { junk: "jHsWjiMami.SQcom.Wv5D==" }), encodeV7(PROGRAM, { targetOffset: 1 })]) {
    const r = deobfuscate(code, { rename: false });
    assert.match(r.errors.join("\n"), /strings left encoded/);
    assert.match(r.code, /_0xdec/);
    assert.doesNotMatch(r.code, /Hello, /);
  }
});

test("other editions are recognised but reported as unsupported", () => {
  for (const marker of ["jsjiami.com.v3", "jsjiami.com.v8", "sojson.v9"]) {
    const best = detectObfuscator(`var version_='${marker}';log(1);`).best;
    assert.deepEqual([best.id, best.supported], ["sojson", false], marker);
    assert.match(deobfuscate(`var version_='${marker}';log(1);`).errors.join(), /no V4 \/ V5 \/ V6 \/ V7/);
  }
});

test("ordinary lookups in a marked file are not mistaken for the decoder", () => {
  const src = `var version_='jsjiami.com.v7';var days=['mon','tue'];function day(i){i=i-1;return days[i].toUpperCase();}log(day(1));`;
  const r = deobfuscate(src, { rename: false });
  assert.match(r.code, /toUpperCase/);
  assert.deepEqual(run(r.code), ["MON"]);
});

// Public samples: parsed, never run. Provenance is in samples.json; the ones
// that are not vendored are skipped until `npm run samples:sojson`.
for (const s of samples) {
  const code = readSample(s);
  test(`${s.edition} sample ${s.repo} ${s.path}`, { skip: code === null && "not fetched" }, () => {
    const best = detectObfuscator(code).best;
    assert.deepEqual([best.id, best.edition, best.supported], ["sojson", s.edition, true]);
    const r = deobfuscate(code);
    assert.deepEqual(r.errors, []);
    assert.ok(r.stats.sojson.strings + r.stats.sojson.payloads > 0);
    // no call shaped like a decoder call: ('0x1f', 'ab#1') / (0x1f, 'ab#1')
    assert.doesNotMatch(r.code, /\((?:"(?:0x|[\u202a-\u202e])[0-9a-f]+"|\d+), "[^"\\]{4}"\)/);
    assert.doesNotMatch(r.code, /[\0-\x08\x0e-\x1f\x7f-\x9f\ufffd]/, "garbled text");
    assert.doesNotMatch(r.code, /\b_0x[0-9a-f]{4,6}\[?"?(?:rc4|initialized)/);
  });
}

test("V6 vendored sample reads as the browser extension it is", () => {
  const { code } = deobfuscate(readSample(samples.find((s) => s.vendored?.startsWith("v6"))));
  for (const text of ["chrome.webRequest.onBeforeSendHeaders.addListener(", "chrome.tabs.executeScript(", '"requestHeaders"']) assert.ok(code.includes(text), text);
});
test("V7 vendored sample reads as the response filter it is", () => {
  const { code } = deobfuscate(readSample(samples.find((s) => s.vendored?.startsWith("v7"))));
  for (const text of ["$request.url", "JSON.parse(", "$done({"]) assert.ok(code.includes(text), text);
});
