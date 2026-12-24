import fs from "node:fs";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
const manifest = JSON.parse(fs.readFileSync("manifest.json"));
const engine = process.argv[2], filter = process.argv[3] ? new RegExp(process.argv[3]) : null;
fs.mkdirSync("out/" + engine, { recursive: true });
const sh = (args, timeout) => new Promise((done) => {
  const p = spawn(process.execPath, args, { stdio: ["ignore", "pipe", "pipe"] });
  let out = "", err = "", killed = false;
  p.stdout.on("data", (d) => (out.length < 1e6 ? (out += d) : 0));
  p.stderr.on("data", (d) => (err.length < 1e5 ? (err += d) : 0));
  const to = setTimeout(() => { killed = true; p.kill("SIGKILL"); }, timeout);
  p.on("close", (status) => { clearTimeout(to); done({ status, out, err, killed }); });
});
const { parse } = createRequire(import.meta.url)("@babel/parser");
const strings = (s) => {
  try {
    const { tokens } = parse(s, { tokens: true, sourceType: "unambiguous" });
    return [...new Set(tokens.filter((t) => (t.type.label === "string" || t.type.label === "template") && String(t.value).length >= 4).map((t) => t.value))];
  } catch {
    return [];
  }
};
const one = fileURLToPath(new URL("one.mjs", import.meta.url));
const results = [];
const queue = manifest.filter((m) => !m.genError && (!filter || filter.test(m.id)));
async function worker() {
  for (let m; (m = queue.shift()); ) {
    const out = `out/${engine}/${m.id}.js`;
    fs.rmSync(out, { force: true });
    const t = Date.now();
    const r = await sh([one, m.file, engine, out], 150000);
    const line = r.out.split("\n").find((l) => l.startsWith("@@"));
    const info = line ? JSON.parse(line.slice(2)) : { crash: r.killed ? "TIMEOUT >150s" : r.err.slice(-300), ms: Date.now() - t };
    const rec = { id: m.id, tool: m.tool, sample: m.sample, inBytes: m.bytes, obfuscatorBroke: !m.inputOk, ...info };
    if (fs.existsSync(out)) {
      const text = fs.readFileSync(out, "utf8"), src = fs.readFileSync(`samples/${m.sample}.js`, "utf8");
      const [a, b] = [await sh([m.file], 6000), await sh([out], 6000)];
      rec.preserved = a.out === b.out && (b.status === 0 || b.status === a.status);
      if (!rec.preserved) rec.diff = { expected: a.out.slice(0, 300), got: b.out.slice(0, 300), err: b.err.split("\n").filter((l) => /Error|at /.test(l)).slice(0, 4).join(" / ") };
      const want = strings(src);
      rec.strings = want.filter((s) => strings(text).join("\x01").includes(s)).length / want.length;
      rec.hex = (text.match(/_0x[0-9a-f]{3}/g) || []).length;
      rec.ratio = +(text.length / src.length).toFixed(1);
    }
    results.push(rec);
  }
}
await Promise.all([worker(), worker(), worker()]);
results.sort((a, b) => a.id.localeCompare(b.id));
fs.writeFileSync(`results-${engine}.json`, JSON.stringify(results, null, 1));
const byTool = Map.groupBy(results, (r) => r.tool);
console.log("tool | n | preserved | readable | strings | hex | size x | ms med/max | crashes");
for (const [tool, rs] of byTool) {
  const ok = rs.filter((r) => r.preserved).length, ms = rs.filter((r) => !r.crash).map((r) => r.ms).sort((a, b) => a - b);
  const readable = rs.filter((r) => r.strings >= 0.8 && r.hex < 3 && r.ratio < 2.5).length;
  const avg = (k) => (rs.reduce((s, r) => s + (r[k] || 0), 0) / rs.length).toFixed(1);
  console.log([tool, rs.length, ok, readable, avg("strings"), avg("hex"), avg("ratio"), ms.length ? ms[ms.length >> 1] + "/" + ms.at(-1) : "-", rs.filter((r) => r.crash).length].join(" | "));
}
