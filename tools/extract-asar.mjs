#!/usr/bin/env node
/**
 * Extract an Electron .asar archive and decompile the .jsc files inside it.
 *   node tools/extract-asar.mjs app.asar out-folder
 * The output folder must be missing or empty. Nothing in the archive is run.
 */
import fs from "node:fs";
import { isAsar } from "../src/binary/asar.mjs";
import { extractAsar } from "../src/binary/extract.mjs";

const [input, outDir] = process.argv.slice(2);
if (!input || !outDir) {
  console.error("usage: node tools/extract-asar.mjs <app.asar> <out-folder>");
  process.exit(2);
}

try {
  const bytes = new Uint8Array(fs.readFileSync(input));
  if (!isAsar(bytes)) throw new Error(`${input} is not an asar archive`);
  const r = extractAsar(bytes, outDir);
  // names are untrusted, so quote them: a raw one could send terminal escapes
  for (const p of r.decompiled) console.log(`decompiled ${JSON.stringify(p)}`);
  for (const s of r.skipped) console.log(`skipped ${JSON.stringify(s.path)}: ${JSON.stringify(s.reason)}`);
  for (const f of r.failed) console.log(`failed ${JSON.stringify(f.path)}: ${JSON.stringify(f.error)}`);
  console.log(`${r.written.length} files written, ${r.decompiled.length} decompiled, ${r.skipped.length} skipped, ${r.failed.length} failed`);
  if (r.failed.length) process.exitCode = 1;
} catch (err) {
  console.error(err.message);
  process.exit(1);
}
