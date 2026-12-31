/** What the site says Unspooler undoes. Every line here is backed by a test or by results in README.md. */
const npm = (name) => `https://www.npmjs.com/package/${name}`;
const gh = (name) => `https://github.com/${name}`;

export const GROUPS = [
  {
    id: "vm",
    title: "Virtual machines",
    lead: "The program was turned into bytecode with its own interpreter. Unspooler works out what the interpreter does with each instruction and writes the JavaScript back.",
    tools: [
      { name: "Ruam", url: npm("ruamvm"), tiers: ["Low", "Medium", "Max"], samples: ["ruam-low", "ruam-max"], limit: "Spread and destructuring stay as bytecode, and so does optional chaining at Max." },
      { name: "ToilDefender", url: npm("@dacely/toildefender"), tiers: ["Low", "Medium", "High", "Max"], samples: ["toildefender-medium", "toildefender-max"] },
      { name: "estrogen", url: npm("@sysce/estrogen"), tiers: ["No VM", "VM"], samples: ["estrogen", "estrogen-vm"], limit: "In VM mode, functions with classes, generators, async, spread or destructuring stay as bytecode." },
      { name: "jscvm", url: npm("@al007ex/jscvm"), tiers: ["Plain", "Minified"], samples: ["jscvm"] },
      { name: "obfuscate-vm", url: npm("obfuscate-vm"), tiers: ["All levels"], samples: ["obfuscate-vm"] },
      { name: "VMX", url: gh("Nickyangtpe/VMX-JavaScript"), tiers: ["Standard", "Hardened", "Paranoid"], samples: ["vmx"] },
      { name: "Cy JSVMP", url: gh("2833844911/cy_jsvmp"), samples: ["cy-jsvmp"] },
      { name: "Twisted", url: gh("0xfffb/twisted"), samples: ["twisted"] },
      { name: "facelessJsvmp", url: gh("Alanhays/facelessJsvmp"), samples: ["faceless-jsvmp"], limit: "Some scripts stay as bytecode." },
      { name: "js-vm-obfuscator", also: "Obscura VM", url: gh("kusoidev/js-vm-obfuscator") },
      { name: "obfuscatejs.com", url: "https://obfuscatejs.com/", tiers: ["None", "Low", "Medium", "High", "Paranoid"], samples: ["obfuscatejs-low", "obfuscatejs-paranoid"], limit: "Scripts with classes or for...of loops stay as bytecode." },
      { name: "tsvmp.com", url: "https://tsvmp.com/en/", tiers: ["Difficulty 0, 1 and 2"], samples: ["tsvmp"], limit: "Difficulty 3 stays as bytecode." },
      { name: "js-confuser-vm", url: "https://github.com/MichaelXF/js-confuser-vm", samples: ["js-confuser-vm"] },
      { name: "js-virtualizer", limit: "Needs the VM file that was generated with the script." },
    ],
  },
  {
    id: "obfuscators",
    title: "Obfuscators",
    lead: "Hidden strings, flattened control flow, fake branches, wrapper functions, debugger traps and scrambled names.",
    tools: [
      { name: "JS-Confuser", url: "https://github.com/MichaelXF/js-confuser", tiers: ["Low", "Medium", "High"], samples: ["js-confuser-low"] },
      { name: "javascript-obfuscator", also: "obfuscator.io", url: "https://github.com/javascript-obfuscator/javascript-obfuscator", tiers: ["Default", "Low", "Medium", "High"], samples: ["javascript-obfuscator"] },
      { name: "AfterPack", url: npm("@afterpack/core"), tiers: ["Light", "Medium", "Hard", "Extreme"], samples: ["afterpack-light", "afterpack-hard"] },
      { name: "egodeath", url: npm("egodeath"), tiers: ["3k", "20k", "200k tokens"], samples: ["egodeath"] },
      { name: "Obscura.js", url: npm("obscura-js"), tiers: ["Low", "Medium", "High"], samples: ["obscura"] },
      { name: "Husk", url: gh("LLCForge/Husk-JS"), tiers: ["Min", "Balanced", "Max", "Fortress", "Paranoid"], samples: ["husk-balanced", "husk-fortress"] },
      { name: "CloakJS", url: gh("Infinitode/CloakJS"), tiers: ["Low", "Medium", "High", "Extreme"], samples: ["cloakjs-high", "cloakjs-extreme"] },
      { name: "ShroudJS", url: gh("chrisch88dev/shroudjs"), tiers: ["1, 2 and 4 rounds"], samples: ["shroudjs"] },
      { name: "Javascript-Cool", also: "JScool", url: gh("ktn1703/Javascript-Cool"), tiers: ["All settings"] },
      { name: "js-Z", url: gh("Kimbatt/js-Z"), samples: ["js-z"] },
      { name: "webfuscator", url: npm("webfuscator"), tiers: ["All settings"], samples: ["webfuscator"] },
      { name: "JSArmor", url: npm("jsarmor"), samples: ["jsarmor"] },
      { name: "Sojson / jsjiami", tiers: ["V4", "V5", "V6", "V7"], samples: ["jsjiami-v6"], limit: "V1 to V3, and V8 and later, are not supported." },
      { name: "JSDefender" },
      { name: "obscura-rs", url: npm("obscura-rs") },
      { name: "javascript-obfuscator-lite", url: npm("javascript-obfuscator-lite") },
      { name: "kaadon-encrypt", url: npm("@kaadon.com/kaadon-encrypt") },
      { name: "jfogs", url: npm("jfogs"), samples: ["jfogs"] },
      { name: "gnirts", url: npm("gnirts"), samples: ["gnirts"] },
    ],
  },
  {
    id: "encoders",
    title: "Packers and encoders",
    lead: "The program is stored as text or symbols and unpacked when it runs. Unspooler catches it as it comes out, inside a sandbox.",
    tools: [
      { name: "JSFuck", samples: ["jsfuck"] },
      { name: "Dean Edwards’ packer", samples: ["packer"] },
      { name: "jjencode", samples: ["jjencode"] },
      { name: "aaencode", samples: ["aaencode"] },
      { name: "eval, Function and timer strings" },
      { name: "javascript: and data: URLs" },
      { name: "HTML <script> carriers" },
      { name: "Invisible characters and binary digits" },
    ],
  },
  {
    id: "files",
    title: "Files",
    lead: "Open or drop a file anywhere on the page. Archives and bundles are listed so you can pick a script.",
    tools: [
      { name: ".js .mjs .cjs .html .txt" },
      { name: ".jsc", also: "V8 bytecode from bytenode or Electron", limit: "Only the V8 builds Unspooler knows; others are reported, not guessed." },
      { name: ".asar", also: "Electron archives" },
      { name: "webpack, browserify and esbuild bundles" },
    ],
  },
];

/** what is done to code no matter which tool wrote it */
export const TECHNIQUES = [
  ["Run the decoder", "Functions that only turn numbers or text into other text are run in a sandbox, and their answers are put in place."],
  ["Follow the state", "A loop around a switch is stepped through one state at a time to get the ifs and loops back."],
  ["Test the helpers", "A helper is called with stand-ins. If it only passes a call along, the call goes back to being direct."],
  ["Work out the range", "If a comparison can never be true for any value, the branch behind it goes."],
  ["Lift the bytecode", "An interpreter is combined with its own bytecode until only the program is left."],
  ["Check the result", "When a script can finish in the sandbox, each rewrite is compared with the original and dropped if anything changed."],
];

export const LIMITS = [
  "Names the obfuscator threw away cannot be recovered. They get short readable ones.",
  "Code that needs a real server, browser or secret key can come out incomplete.",
  "Virtual machines that are not listed may stay as bytecode. Byteveil, KrakVM and jsvmp.top are three that do.",
  "Scripts around 1 MB can take half a minute.",
];

/* ---- markup, filled into index.html by build.mjs ---- */
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

function toolHtml(tool, samples) {
  const name = tool.url ? `<a href="${esc(tool.url)}" target="_blank" rel="noopener">${esc(tool.name)}</a>` : esc(tool.name);
  const ids = tool.samples ?? [];
  const buttons = ids.map((id) => `<button class="try" data-sample="${id}">Try ${ids.length > 1 ? esc(samples[id].tier) : "it"}</button>`).join("");
  return `<li data-name="${esc(`${tool.name} ${tool.also ?? ""}`.toLowerCase())}"><div class="tool"><h4>${name}</h4>` +
    (tool.also ? `<p>${esc(tool.also)}</p>` : "") +
    (tool.tiers ? `<p class="tiers">${tool.tiers.map((x) => `<span>${esc(x)}</span>`).join("")}</p>` : "") +
    (tool.limit ? `<p class="limit">${esc(tool.limit)}</p>` : "") +
    `</div>${buttons ? `<div class="tries">${buttons}</div>` : ""}</li>`;
}

export const supportedHtml = (samples) =>
  GROUPS.map((g) => `<div class="group"><div class="group-head"><h3>${esc(g.title)}</h3><p>${esc(g.lead)}</p></div><ul class="tools">${g.tools.map((x) => toolHtml(x, samples)).join("")}</ul></div>`).join("\n");
export const techniquesHtml = () => `<dl>${TECHNIQUES.map(([a, b]) => `<div><dt>${esc(a)}</dt><dd>${esc(b)}</dd></div>`).join("")}</dl>`;
export const limitsHtml = () => `<ul>${LIMITS.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>`;
