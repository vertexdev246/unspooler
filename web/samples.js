/**
 * The Examples menu. The code of each one is in web/samples/<id>.js and is only
 * fetched when it is opened. Where they come from: web/samples/README.md.
 */
export const SAMPLES = {
  "js-confuser-low": { tool: "JS-Confuser", tier: "Low" },
  "javascript-obfuscator": { tool: "javascript-obfuscator", tier: "Medium" },
  "afterpack-light": { tool: "AfterPack", tier: "Light" },
  "afterpack-hard": { tool: "AfterPack", tier: "Hard" },
  egodeath: { tool: "egodeath" },
  jsarmor: { tool: "JSArmor" },
  obscura: { tool: "Obscura.js", tier: "High" },
  webfuscator: { tool: "webfuscator", tier: "All on" },
  estrogen: { tool: "estrogen", tier: "No VM" },
  "jsjiami-v6": { tool: "Sojson / jsjiami", tier: "V6" },
  jfogs: { tool: "jfogs" },
  gnirts: { tool: "gnirts" },
  "ruam-low": { tool: "Ruam", tier: "Low" },
  "ruam-max": { tool: "Ruam", tier: "Max" },
  "estrogen-vm": { tool: "estrogen", tier: "VM" },
  jscvm: { tool: "jscvm" },
  "obfuscate-vm": { tool: "obfuscate-vm" },
  "toildefender-medium": { tool: "ToilDefender", tier: "Medium" },
  "toildefender-max": { tool: "ToilDefender", tier: "VM" },
  "js-confuser-vm": { tool: "js-confuser-vm" },
  jsfuck: { tool: "JSFuck" },
  packer: { tool: "Dean Edwards’ packer" },
  jjencode: { tool: "jjencode" },
  aaencode: { tool: "aaencode" },
};

export const sampleLabel = ({ tool, tier }) => (tier ? `${tool} · ${tier}` : tool);
