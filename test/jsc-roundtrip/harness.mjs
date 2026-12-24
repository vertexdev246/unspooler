/**
 * Round trip check for .jsc decompilation.
 *
 * Each program in programs/ is compiled to V8 bytecode the way bytenode does
 * it, decompiled, and run; what it prints must equal what the original prints.
 * Only the self-written programs in programs/ are ever executed.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const child = path.join(here, "child.cjs");
const programs = path.join(here, "programs");

export const names = fs.readdirSync(programs).filter((f) => f.endsWith(".js")).map((f) => f.slice(0, -3)).sort();
export const source = (name) => fs.readFileSync(path.join(programs, name + ".js"), "utf8");

function node(...args) {
  const r = spawnSync(process.execPath, [child, ...args], { timeout: 10_000, encoding: "utf8" });
  if (r.error) return { ok: false, stdout: r.stdout ?? "", error: String(r.error.code ?? r.error) };
  const error = /^\w*Error\b.*$/m.exec(r.stderr)?.[0] ?? r.stderr.trim();
  return { ok: r.status === 0, stdout: r.stdout, error: r.status === 0 ? "" : error || `exit ${r.status}` };
}

function withTemp(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jsc-roundtrip-"));
  try { return fn(dir); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

/** Compile a CommonJS module body to .jsc bytes. */
export const compile = (code) => withTemp((dir) => {
  const src = path.join(dir, "in.js"), out = path.join(dir, "out.jsc");
  fs.writeFileSync(src, code);
  const r = node("compile", src, out);
  if (!r.ok) throw new Error("compile failed: " + r.error);
  return fs.readFileSync(out);
});

/** Run a CommonJS module body in a fresh process. */
export const run = (code) => withTemp((dir) => {
  const src = path.join(dir, "in.js");
  fs.writeFileSync(src, code);
  return node("run", src);
});

/** Run .jsc bytes in V8 itself, without the source text. */
export const runBytecode = (jsc) => withTemp((dir) => {
  const file = path.join(dir, "in.jsc");
  fs.writeFileSync(file, jsc);
  return node("run-jsc", file);
});
