/**
 * Binary inputs: detect what the bytes are and turn them into JavaScript.
 *   analyzeBinary(bytes, name) -> { kind: "jsc"|"asar"|"text", files: [...], notes }
 * Each file is { path, kind: "jsc"|"js"|"other", code?, v8?, error? }.
 */
import { isAsar, readAsar } from "./asar.mjs";
import { isJsc, decompileJsc } from "./jsc.mjs";

const text = (b) => new TextDecoder().decode(b);

function readEntry(path, data) {
  if (isJsc(data)) {
    try {
      return { path, kind: "jsc", ...decompileJsc(data) };
    } catch (err) {
      return { path, kind: "jsc", error: `could not decompile: ${err?.message ?? err}` };
    }
  }
  if (/\.[cm]?js$/i.test(path)) return { path, kind: "js", code: text(data) };
  return { path, kind: "other" };
}

export function analyzeBinary(bytes, name = "input") {
  if (isAsar(bytes)) {
    const entries = readAsar(bytes);
    const files = entries
      // bytecode counts wherever it is and whatever it is called: loaders rename it
      .filter((e) => (e.data && isJsc(e.data)) || (/\.(jsc|[cm]?js)$/i.test(e.path) && !/(^|\/)node_modules\//.test(e.path)))
      .map((e) => (e.data ? readEntry(e.path, e.data) : { path: e.path, kind: "other", error: e.note }));
    const notes = [`Electron asar archive: ${entries.length} files, ${files.length} read as code (scripts outside node_modules, and all V8 bytecode)`];
    return { kind: "asar", files, listing: entries.map((e) => e.path), notes };
  }
  if (isJsc(bytes)) return { kind: "jsc", files: [readEntry(name, bytes)], notes: ["V8 cached bytecode (bytenode / Electron .jsc)"] };
  return { kind: "text", files: [{ path: name, kind: "js", code: text(bytes) }], notes: [] };
}
