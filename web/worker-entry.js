// Web Worker: runs the unspooler off the main thread. Input is parsed and
// transformed; where it has to be executed, that happens only inside the
// QuickJS sandbox (src/unspool/sandbox.mjs), never in this worker's own JS.
import { unspool } from "../src/unspool/engine.mjs";
import { detectObfuscator } from "../src/detect.mjs";
import { analyzeBinary } from "../src/binary/index.mjs";
import { unpackBundle } from "../src/extra/bundles.mjs";

// kept here and sent on demand, so a long run does not copy megabytes around
let steps = [];
let files = [];

const message = (err) => (err && err.message ? err.message : String(err));
const summary = (s, index) => ({ index, title: s.title, technique: s.technique, why: s.why, beforeSize: s.beforeSize, afterSize: s.afterSize });

self.onmessage = async (e) => {
  const msg = e.data || {};
  const { type, id } = msg;
  try {
    if (type === "stepCode") {
      self.postMessage({ type, id, index: msg.index, code: steps[msg.index]?.code ?? "" });
    } else if (type === "fileCode") {
      self.postMessage({ type, id, index: msg.index, code: files[msg.index]?.code ?? "" });
    } else if (type === "binary") {
      const r = analyzeBinary(new Uint8Array(msg.buffer), msg.name);
      files = r.files;
      self.postMessage({
        type,
        id,
        kind: r.kind,
        notes: r.notes,
        files: files.map((f) => ({ path: f.path, kind: f.kind, v8: f.v8, error: f.error, size: f.code?.length })),
      });
    } else {
      steps = [];
      const started = performance.now();
      const detection = detectObfuscator(msg.code);
      const r = await unspool(msg.code, {
        ...msg.options,
        onStep: (step, index) => {
          steps[index] = step;
          self.postMessage({ type: "step", id, step: summary(step, index) });
        },
      });
      let bundle = null;
      try {
        bundle = unpackBundle(r.code);
      } catch (err) {
        r.notes.push("bundle unpacking failed: " + message(err));
      }
      // keep an open archive's file list; otherwise offer the bundle's modules
      let modules;
      if (bundle && !msg.keepFiles) {
        files = bundle.modules.map((m) => ({ path: String(m.id), kind: m.id === bundle.entry ? "entry module" : "module", code: m.code }));
        modules = files.map((f) => ({ path: f.path, kind: f.kind, size: f.code.length }));
        r.notes.push(`${bundle.type} bundle: ${files.length} modules listed under Files`);
      }
      self.postMessage({
        type: "done",
        modules,
        id,
        code: r.code,
        virtualized: r.virtualized,
        steps: r.steps.map(summary),
        trace: r.trace,
        disassembly: r.disassembly,
        notes: r.notes,
        errors: r.errors,
        virtualized: r.virtualized ?? null,
        detection,
        timeMs: Math.round(performance.now() - started),
      });
    }
  } catch (err) {
    const prefix = type === "binary" ? "Could not read file: " : "Could not process input: ";
    self.postMessage({ type: "error", id, error: prefix + message(err) });
  }
};
