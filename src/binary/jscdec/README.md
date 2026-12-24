Static V8 bytecode (.jsc) to JavaScript. Nothing here executes the input or any other program.

The snapshot parser (heap.js, model.js, program.js, disasm.js, opcodes.json,
templates/) is vendored from https://github.com/8zav3/jscdec (commit f86834a),
MIT-licensed per its package.json, author 8zav3. The decompiler itself
(decompile.js, dataflow.js, structure.js, expr.js, helpers.js) replaces the
upstream pattern-matching one:

- every instruction is lowered to the statement with the same effect,
- dataflow.js folds registers back into expressions without reordering effects,
- structure.js rebuilds blocks, loops and try/catch from the control flow graph,
- anything without a faithful translation becomes `$unsupported("...")`, which throws.

Behaviour is tested (test/jsc.mjs) only for x64 Node 22, V8 12.4. Runtime function
ids, private symbols and built-in strings differ per V8 build;
`node tools/calibrate-jsc.cjs` (or the same under Electron with
ELECTRON_RUN_AS_NODE=1) records them in templates/ro-multi.json. Output for a
build without that record starts with a warning comment.

Known limits: eval, `with` and ES module bindings are not translated; exact source
spelling (for-of, destructuring, `super.x`, optional chaining) is not restored.
