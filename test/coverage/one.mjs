import fs from "node:fs";
const [file, engine, out] = process.argv.slice(2);
const code = fs.readFileSync(file, "utf8");
const R = new URL("../../src/", import.meta.url).href;
const res = {};
try {
  const fn = engine === "deobf" ? (await import(R + "deobf.mjs")).deobfuscate : (await import(R + "unspool/engine.mjs")).unspool;
  const t = performance.now();
  const r = await fn(code, {});
  res.ms = Math.round(performance.now() - t);
  fs.writeFileSync(out, r.code);
  res.errors = (r.errors || []).map((e) => String(e).slice(0, 200));
  res.notes = r.notes; res.steps = r.steps?.map((s) => s.technique);
  res.residual = r.trace?.reason;
} catch (e) { res.crash = String(e.message || e).slice(0, 300); }
console.log("@@" + JSON.stringify(res));
