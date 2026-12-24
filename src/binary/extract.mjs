/**
 * Write archive entries to disk. Node only: the web app never imports this.
 *
 * Entry names come from the archive, so they are untrusted. A name is refused,
 * never repaired, when it could resolve outside the output folder on any OS.
 * Links are never created, and existing files are never overwritten.
 */
import fs from "node:fs";
import path from "node:path";
import { readAsar } from "./asar.mjs";
import { analyzeBinary } from "./index.mjs";

const RESERVED = /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$)(?:\.|$)/i;

/** Why an entry name must not be written, or null when it is safe. */
export function unsafePathReason(name) {
  if (typeof name !== "string" || name === "") return "empty name";
  if (/[\x00-\x1f\x7f]/.test(name)) return "control character in name";
  if (name.includes("\\")) return "backslash in name";
  if (name.includes(":")) return "colon in name";
  if (name.startsWith("/")) return "absolute path";
  for (const part of name.split("/")) {
    if (part === "") return "empty path segment";
    if (part === "." || part === "..") return "relative path segment";
    // Windows drops these, so "x. " and "x" would be the same file
    if (/[. ]$/.test(part)) return "path segment ends in a dot or space";
    if (RESERVED.test(part)) return "reserved device name";
  }
  return null;
}

/**
 * Write `entries` ([{ path, data: Uint8Array | string | null, note? }]) under `outDir`,
 * which must be missing or empty, so nothing already there can redirect a write.
 * -> { written: string[], skipped: [{ path, reason }] }
 */
export function writeEntries(entries, outDir) {
  fs.mkdirSync(outDir, { recursive: true });
  const root = fs.realpathSync(outDir);
  if (fs.readdirSync(root).length) throw new Error(`output folder is not empty: ${outDir}`);

  const written = [];
  const skipped = [];
  for (const { path: name, data, note } of entries) {
    const reason = unsafePathReason(name) ?? (data == null ? note ?? "no data" : null);
    if (reason) {
      skipped.push({ path: String(name), reason });
      continue;
    }
    const target = path.join(root, ...name.split("/"));
    try {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, data, { flag: "wx" });
      written.push(name);
    } catch (err) {
      // the archive is at odds with itself: a repeated name, or a file used as a folder
      if (!["EEXIST", "ENOTDIR", "EISDIR", "ENAMETOOLONG"].includes(err.code)) throw err;
      skipped.push({ path: name, reason: `could not be written (${err.code})` });
    }
  }
  return { written, skipped };
}

/**
 * Extract an .asar archive to `outDir`. Each bytecode file also gets its
 * decompiled source next to it, as `<name>.js`.
 * -> { written, skipped, decompiled: string[], failed: [{ path, error }] }
 */
export function extractAsar(bytes, outDir) {
  const bytecode = analyzeBinary(bytes).files.filter((f) => f.kind === "jsc");
  const sources = bytecode.filter((f) => f.code !== undefined).map((f) => ({ path: `${f.path}.js`, data: f.code }));
  const { written, skipped } = writeEntries([...readAsar(bytes), ...sources], outDir);
  const done = new Set(written);
  return {
    written,
    skipped,
    decompiled: sources.map((s) => s.path).filter((p) => done.has(p)),
    failed: bytecode.filter((f) => f.error).map(({ path, error }) => ({ path, error })),
  };
}
