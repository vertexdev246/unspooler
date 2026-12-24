// Builds the obfuscated corpus from ./samples with real obfuscators. Not part of
// `npm test`: the tools are not repo dependencies. From an empty directory:
//   npm i --ignore-scripts javascript-obfuscator@5 js-confuser@2 js-confuser-vm \
//     terser uglify-js esbuild jsfuck packer jsdom@24 grunt-jjencode aaencode-cli
//   node node_modules/esbuild/install.js
//   cp -r <repo>/test/coverage/samples .
//   NODE_PATH=$PWD/node_modules node <repo>/test/coverage/gen.cjs
//   node <repo>/test/coverage/run.mjs unspool      # or: deobf
const fs = require("fs"), path = require("path"), vm = require("vm"), cp = require("child_process");
const samples = Object.fromEntries(fs.readdirSync("samples").filter(f => f.endsWith(".js")).map(f => [f.slice(0, -3), fs.readFileSync("samples/" + f, "utf8")]));
const JSO = require("javascript-obfuscator"), JSC = require("js-confuser");
const terser = require("terser"), uglify = require("uglify-js"), esbuild = require("esbuild");
const tools = {};
const { JSDOM } = require("jsdom");
const win = new JSDOM("<p></p>", { runScripts: "outside-only" }).window;
win.eval('var exports = {}; var require = function () { return { jsdom: function () { return document; } }; };');
win.eval(fs.readFileSync("node_modules/packer/packer.js", "utf8"));
const Packer = { pack: (...a) => win.exports.pack(...a) };
for (const preset of ["default", "low-obfuscation", "medium-obfuscation", "high-obfuscation"])
  tools["jso-" + preset] = (c) => JSO.obfuscate(c, { optionsPreset: preset, disableConsoleOutput: false, seed: 7, target: "node" }).getObfuscatedCode();
const extra = {
  rc4: { stringArrayEncoding: ["rc4"], stringArrayThreshold: 1, rotateStringArray: true },
  "unicode-split": { unicodeEscapeSequence: true, splitStrings: true, splitStringsChunkLength: 3, stringArrayThreshold: 1 },
  "numbers-keys": { numbersToExpressions: true, transformObjectKeys: true },
  selfdefending: { selfDefending: true },
  debugprot: { debugProtection: true },
  "cff-dead": { controlFlowFlattening: true, controlFlowFlatteningThreshold: 1, deadCodeInjection: true, deadCodeInjectionThreshold: 1 },
  "no-strarray-simplify": { stringArray: false, simplify: true, renameGlobals: true, renameProperties: false },
  "calls-transform": { stringArrayCallsTransform: true, stringArrayCallsTransformThreshold: 1, stringArrayWrappersCount: 4, stringArrayWrappersType: "function", stringArrayThreshold: 1, identifierNamesGenerator: "mangled" },
};
for (const [n, o] of Object.entries(extra)) tools["jso-" + n] = (c) => JSO.obfuscate(c, { seed: 7, target: "node", ...o }).getObfuscatedCode();
for (const preset of ["low", "medium", "high"]) tools["jsconfuser-" + preset] = async (c) => (await JSC.obfuscate(c, { target: "node", preset })).code;
for (const o of ["stringConcealing", "controlFlowFlattening", "dispatcher", "flatten", "globalConcealing", "rgf", "opaquePredicates", "variableMasking", "astScrambler", "duplicateLiteralsRemoval", "movedDeclarations", "calculator", "stringSplitting", "objectExtraction", "deadCode", "renameVariables"])
  tools["jsconfuser:" + o] = async (c) => (await JSC.obfuscate(c, { target: "node", [o]: true })).code;
tools["jsconfuser-pack"] = async (c) => (await JSC.obfuscate(c, { target: "node", pack: true, preset: "low" })).code;
try { const V = require("js-confuser-vm").default || require("js-confuser-vm").JsConfuserVM; tools["js-confuser-vm"] = async (c) => (await V.obfuscate(c, { target: "node" })).code; } catch (e) { console.log("vm load", e.message); }
tools["terser-mangle"] = async (c) => (await terser.minify(c, { mangle: { toplevel: true }, compress: { passes: 3 } })).code;
tools["uglify"] = (c) => uglify.minify(c, { toplevel: true }).code;
tools["esbuild-min"] = (c) => esbuild.transformSync(c, { minify: true }).code;
tools["packer-base62"] = (c) => Packer.pack(c, true, false);
tools["packer-base62-shrink"] = (c) => Packer.pack(c, true, true);
tools["jsfuck"] = (c) => require("jsfuck").JSFuck.encode(c, true);
tools["obfuscator-pkg-jjencode"] = null;
{
  const src = fs.readFileSync("node_modules/grunt-jjencode/tasks/jjencode.js", "utf8");
  const body = src.slice(src.indexOf("function jjencode"), src.indexOf("// Please see the Grunt"));
  const jj = new Function("return " + body.trim())();
  tools["jjencode"] = (c) => jj("$", c);
  const aa = fs.readFileSync("node_modules/aaencode-cli/index.js", "utf8");
  const fn = new Function("return " + aa.slice(aa.indexOf("function (text)"), aa.indexOf("program\n  .version")).trim().replace(/;$/, ""))();
  tools["aaencode"] = fn;
}
delete tools["obfuscator-pkg-jjencode"];
// chains
tools["chain:jso+terser"] = async (c) => (await terser.minify(tools["jso-default"](c))).code;
tools["chain:packer(jso)"] = (c) => Packer.pack(tools["jso-default"](c), true, false);
tools["chain:jsfuck(min)"] = (c) => require("jsfuck").JSFuck.encode(tools["esbuild-min"](c), true);

const behaviour = (file) => { const r = cp.spawnSync(process.execPath, [path.resolve(file)], { timeout: 20000, encoding: "utf8" }); return { out: r.stdout, ok: r.status === 0, err: (r.stderr || "").slice(0, 300) }; };
(async () => {
  fs.mkdirSync("cases", { recursive: true });
  const manifest = [];
  for (const [tool, fn] of Object.entries(tools)) for (const [s, code] of Object.entries(samples)) {
    const id = tool.replace(/[^\w+-]/g, "_") + "__" + s, file = `cases/${id}.js`;
    try {
      const out = await fn(code);
      fs.writeFileSync(file, out);
      const a = behaviour("samples/" + s + ".js"), b = behaviour(file);
      manifest.push({ id, tool, sample: s, file, bytes: out.length, inputOk: b.ok && a.out === b.out, inputErr: b.ok && a.out === b.out ? undefined : b.err || b.out.slice(0, 200) });
    } catch (e) { manifest.push({ id, tool, sample: s, genError: String(e.message).slice(0, 200) }); }
  }
  fs.writeFileSync("manifest.json", JSON.stringify(manifest, null, 1));
  console.log(manifest.length, "cases; broken/failed inputs:");
  for (const m of manifest) if (!m.inputOk) console.log(" ", m.id, (m.genError || m.inputErr || "").split("\n").filter(Boolean).slice(-4).join(" / ").slice(0, 150));
})();
