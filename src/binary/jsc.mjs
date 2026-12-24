/** V8 cached bytecode (.jsc: bytenode, Electron). Static decompilation only. */
import program from "./jscdec/src/program.js";
import decompiler from "./jscdec/src/decompile.js";
import post from "./jscdec/src/post.js";
import ast from "./jscdec/src/ast.js";

export const isJsc = (bytes) => bytes.length >= 0x20 && bytes[2] === 0xde && bytes[3] === 0xc0;

/** -> { code, v8 } ; throws when the V8 layout is not one the decompiler knows. */
export function decompileJsc(bytes) {
  const prog = new program.Program(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), {});
  let target = prog.sfi(prog.h.objs[0]);
  if (target.bc?.pool) {
    const first = prog.poolVal(target.bc, 0);
    if (first.kind === "sfi") target = prog.sfi(first.obj);
  }
  const info = new decompiler.FnDec(prog, target, [], { moduleWrapper: true }).run();
  post.process(info, {});
  post.rename(info);
  const code = (info.strict ? '"use strict";\n' : "") + info.body.map((s) => ast.stmt(s, "")).filter((x) => x !== null).join("\n") + "\n";
  return { code, v8: prog.detectVersion() };
}
