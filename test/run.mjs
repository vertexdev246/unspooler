// `npm test`: every test/*.mjs and test/vm/*.mjs, each in its own process.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(fileURLToPath(import.meta.url));
const files = [root, path.join(root, "vm")]
  .filter((dir) => fs.existsSync(dir))
  .flatMap((dir) => fs.readdirSync(dir).filter((f) => f.endsWith(".mjs") && f !== "run.mjs" && !f.endsWith(".test.mjs")).map((f) => path.join(dir, f)))
  .concat(path.join(root, "coverage", "bundles.mjs"))
  .sort();

let failed = 0;
for (const file of files) {
  const name = path.relative(root, file);
  const started = Date.now();
  const r = spawnSync(process.execPath, [file], { stdio: "inherit" });
  if (r.status !== 0) failed++;
  console.log(`${r.status === 0 ? "PASS" : "FAIL"} ${name} (${((Date.now() - started) / 1000).toFixed(1)} s)`);
}
console.log(failed ? `${failed} of ${files.length} test files failed` : `all ${files.length} test files passed`);
process.exit(failed ? 1 : 0);
